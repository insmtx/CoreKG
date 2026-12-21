import type { Page } from '@playwright/test';
import { test, expect } from '../../src/browser/fixtures.ts';
import { loginWithCredentials } from '../../src/browser/login.ts';
import { aiCheckpoint, type CheckpointResult } from '../../src/capture/checkpoint.ts';
import { uniqueSuffix } from '../../src/api/corekg.ts';
import {
  cleanupLiveAdmin,
  createTestNamespace,
  markdownDoc,
  provisionLiveAdmin,
  type LiveContext,
} from './support.ts';

let live: LiveContext;

test.beforeAll(async () => {
  live = await provisionLiveAdmin();
});

test.afterAll(async () => {
  await cleanupLiveAdmin(live);
});

async function loginUi(page: Page): Promise<void> {
  await loginWithCredentials(page, {
    email: live.admin.email,
    password: live.admin.password,
    domainName: live.config.api.domainName,
    url: '/login',
  });
}

async function gotoSettled(page: Page, path: string): Promise<void> {
  await page.goto(path, { waitUntil: 'networkidle' });
  for (let i = 0; i < 2; i += 1) {
    await page.waitForTimeout(400);
    await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => undefined);
  }
}

function expectCleanCheckpoint(result: CheckpointResult): void {
  expect(result.screenshotPath).toBeTruthy();
  expect(result.deterministicDefects).toEqual([]);
}

function expectNoUnexpectedDefects(result: CheckpointResult, allowedTitle: RegExp): void {
  expect(result.screenshotPath).toBeTruthy();
  expect(
    result.deterministicDefects.filter((defect) => !allowedTitle.test(defect.title)),
  ).toEqual([]);
}

test('命名空间检索问答、历史会话与文档详情页面可加载', async ({ page }) => {
  const namespace = await createTestNamespace(live.client, 'ui-core');
  const token = `UITOKEN-${uniqueSuffix('q')}`;
  let docId: string | undefined;
  let sessionId: string | undefined;
  const namespacePath = `/namespaces/${encodeURIComponent(namespace.id)}`;
  try {
    const uploaded = await live.client.uploadDocument(
      namespace.id,
      markdownDoc('ui-core-handbook.md', `# UI Core Handbook\n\nAlice works at Acme. ${token}.\n`),
    );
    docId = (uploaded.document as { id: string }).id;
    await live.client.waitForDocument(docId);

    const session = await live.client.post<{ public_id: string }>('/v3/chat/sessions', {
      namespace_ids: [namespace.id],
      title: 'UI 边界测试会话',
    });
    sessionId = session.public_id;
    const question = `Where does Alice work (${token})?`;
    await live.client.post(`/v3/chat/sessions/${encodeURIComponent(sessionId)}/messages`, {
      question,
    });

    await loginUi(page);

    await gotoSettled(page, '/global');
    await expect(page).toHaveURL(new RegExp(`${namespacePath}/overview`));
    await expect(page.getByText(namespace.name).first()).toBeVisible();
    await expect(page.getByRole('navigation', { name: '命名空间导航' })).toBeVisible();
    await expect(
      page.getByRole('navigation', { name: '命名空间导航' }).getByRole('link', {
        name: '检索问答',
        exact: true,
      }),
    ).toBeVisible();
    expectCleanCheckpoint(
      await aiCheckpoint(page, {
        name: 'Namespace 优先落地页',
        module: '命名空间-概览',
        steps: ['登录后打开旧 /global'],
        expected: ['旧全局首页重定向到当前命名空间概览', '显示命名空间优先侧栏与命名空间名称'],
        analyze: false,
      }),
    );

    const searchQuery = encodeURIComponent(JSON.stringify({ text: token, type: 'all' }));
    const searchResponse = page.waitForResponse(
      (response) =>
        response.url().includes('/v3/retrieval/query') &&
        response.request().method() === 'POST',
      { timeout: 20_000 },
    );
    await page.goto(`/search?search=${searchQuery}`, { waitUntil: 'domcontentloaded' });
    await searchResponse;
    await settled(page);
    await expect(page).toHaveURL(
      new RegExp(`${namespacePath}/search\\?tab=search&q=${encodeURIComponent(token)}`),
    );
    await expect(page.getByRole('textbox', { name: '检索关键词' })).toHaveValue(token);
    const docLink = page.getByRole('link', { name: 'ui-core-handbook.md' }).first();
    await expect(docLink).toBeVisible();
    await expect(docLink).toHaveAttribute(
      'href',
      `${namespacePath}/docs?doc=${encodeURIComponent(docId!)}`,
    );
    expectCleanCheckpoint(
      await aiCheckpoint(page, {
        name: '命名空间检索结果页',
        module: '检索问答-检索',
        steps: ['打开带旧 search 参数的 /search'],
        expected: ['旧搜索入口重定向到当前命名空间检索问答页并保留检索词', '结果区展示命中的 ui-core-handbook.md 文档链接'],
        analyze: false,
      }),
    );

    await gotoSettled(page, `${namespacePath}/search?tab=ask`);
    await expect(page.getByRole('tab', { name: '问答' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByText('历史会话')).toBeVisible();
    const sessionButton = page.getByRole('button', { name: 'UI 边界测试会话' });
    await expect(sessionButton).toBeVisible();
    const historyResponse = page.waitForResponse(
      (response) =>
        response.url().includes(`/v3/chat/sessions/${encodeURIComponent(sessionId!)}/messages`) &&
        response.request().method() === 'GET',
      { timeout: 20_000 },
    );
    await sessionButton.click();
    await historyResponse;
    await settled(page);
    await expect(page.getByText(question).first()).toBeVisible();
    await expect(page.getByRole('textbox', { name: '输入问题' })).toBeVisible();
    expectCleanCheckpoint(
      await aiCheckpoint(page, {
        name: '命名空间历史会话',
        module: '检索问答-问答',
        steps: ['打开当前命名空间检索问答页的问答 Tab', '在历史会话列表点击测试会话'],
        expected: ['历史会话只归集当前命名空间的会话', '选中会话后展示测试问题与回答记录且输入框可见'],
        analyze: false,
      }),
    );

    await gotoSettled(page, '/docs');
    await expect(page).toHaveURL(new RegExp(`${namespacePath}/docs`));
    await expect(page.getByRole('heading', { name: '文档' })).toBeVisible();
    await expect(page.getByText('ui-core-handbook.md').first()).toBeVisible();
    const docRow = page.getByRole('row').filter({ hasText: 'ui-core-handbook.md' }).first();
    await expect(docRow.getByRole('button', { name: '查看' })).toBeVisible();
    expectCleanCheckpoint(
      await aiCheckpoint(page, {
        name: '命名空间文档页',
        module: '命名空间-文档',
        steps: ['打开旧 /docs'],
        expected: ['旧全局文档入口重定向到当前命名空间文档页', '列表展示已上传的 ui-core-handbook.md 与查看操作'],
        analyze: false,
      }),
    );

    await docRow.getByRole('button', { name: '查看' }).click();
    await expect(page).toHaveURL(
      new RegExp(`${namespacePath}/docs\\?doc=${encodeURIComponent(docId!)}`),
    );
    const detailDialog = page.getByRole('dialog', { name: '文档详情' });
    await expect(detailDialog).toBeVisible();
    await expect(detailDialog.getByRole('heading', { name: 'ui-core-handbook.md' })).toBeVisible();
    await expect(detailDialog.getByRole('heading', { name: '版本记录' })).toBeVisible();
    await expect(detailDialog.getByRole('heading', { name: '标签' })).toBeVisible();
    await expect(detailDialog.getByRole('button', { name: '删除文档' })).toBeVisible();
    expectCleanCheckpoint(
      await aiCheckpoint(page, {
        name: '文档详情抽屉',
        module: '命名空间-文档',
        steps: ['在文档列表点击查看'],
        expected: ['文档详情抽屉由 URL ?doc=<id> 驱动并展示文档标题', '版本记录、标签与删除文档操作可见'],
        analyze: false,
      }),
    );
  } finally {
    if (sessionId) {
      await live.client
        .delete(`/v3/chat/sessions/${encodeURIComponent(sessionId)}`)
        .catch(() => undefined);
    }
    if (docId) {
      await live.client.delete(`/v3/documents/${encodeURIComponent(docId)}`).catch(() => undefined);
      await live.client
        .post(`/v3/documents/${encodeURIComponent(docId)}/purge`, {
          force: true,
          reason: 'ai-testing cleanup',
        })
        .catch(() => undefined);
    }
    await namespace.archive();
  }
});

async function settled(page: Page): Promise<void> {
  for (let i = 0; i < 2; i += 1) {
    await page.waitForTimeout(400);
    await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => undefined);
  }
}

test('命名空间设置与个人中心、组织、通讯录页面可加载', async ({ page }) => {
  const namespace = await createTestNamespace(live.client, 'ui-settings');
  try {
    await loginUi(page);

    await gotoSettled(page, `/namespaces/${encodeURIComponent(namespace.id)}/settings`);
    await expect(page.getByRole('heading', { name: '命名空间设置' })).toBeVisible();
    await expect(page.getByLabel('名称')).toHaveValue(namespace.name);
    await expect(page.getByRole('button', { name: /保\s*存/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /归\s*档/ })).toBeVisible();
    expectCleanCheckpoint(
      await aiCheckpoint(page, {
        name: '命名空间设置页',
        module: '命名空间-设置',
        steps: ['打开测试命名空间设置页'],
        expected: ['显示命名空间设置标题、名称输入框与保存/归档按钮', '表单内容与测试命名空间一致且无溢出'],
        analyze: false,
      }),
    );

    await gotoSettled(page, '/settings/profile/my-info');
    await expect(page.getByText('基本信息')).toBeVisible();
    await expect(page.getByPlaceholder('请输入邮箱')).toBeVisible();
    await expect(page.getByRole('button', { name: /保\s*存/ })).toBeVisible();
    // 已知线上缺陷：个人资料页挂载 UpgradeDrawer 时会调用 V3 不支持的 forest.ListPackage。
    expectNoUnexpectedDefects(
      await aiCheckpoint(page, {
        name: '个人资料页',
        module: '设置-个人资料',
        steps: ['打开 /settings/profile/my-info'],
        expected: ['显示基本信息、邮箱输入框与保存按钮', '个人资料表单布局完整无错误提示'],
        analyze: false,
      }),
      /forest\.ListPackage/,
    );

    await gotoSettled(page, '/settings/profile/api-key');
    await expect(page.getByText('API Key 是您请求服务的重要凭证')).toBeVisible();
    await expect(page.getByRole('button', { name: /创建.*API\s*key/i })).toBeVisible();
    await expect(page.getByText('到期时间').first()).toBeVisible();
    expectCleanCheckpoint(
      await aiCheckpoint(page, {
        name: 'API Key 管理页',
        module: '设置-API Key',
        steps: ['打开 /settings/profile/api-key'],
        expected: ['显示 API Key 安全提示与创建按钮', 'API Key 列表表头包含名称、创建时间、到期时间与操作'],
        analyze: false,
      }),
    );

    await gotoSettled(page, '/settings/organization');
    await expect(page.getByRole('heading', { name: '基本信息' })).toBeVisible();
    await expect(page.locator('#organization-name')).toBeVisible();
    await expect(page.getByText('组织名称')).toBeVisible();
    expectCleanCheckpoint(
      await aiCheckpoint(page, {
        name: '组织管理页',
        module: '设置-组织管理',
        steps: ['打开 /settings/organization'],
        expected: ['显示组织基本信息标题、组织名称输入框与保存按钮', '页面无加载失败提示'],
        analyze: false,
      }),
    );

    await gotoSettled(page, '/settings/personnel');
    await expect(page.getByText('通讯录').first()).toBeVisible();
    await expect(page.getByText('角色').first()).toBeVisible();
    await expect(page.getByText(/当前.*有\s*\d+\s*人/)).toBeVisible();
    expectCleanCheckpoint(
      await aiCheckpoint(page, {
        name: '通讯录页',
        module: '设置-通讯录',
        steps: ['打开 /settings/personnel'],
        expected: ['显示通讯录标题、部门树与成员表格', '角色筛选和当前组织人数统计可见'],
        analyze: false,
      }),
    );
  } finally {
    await namespace.archive();
  }
});
