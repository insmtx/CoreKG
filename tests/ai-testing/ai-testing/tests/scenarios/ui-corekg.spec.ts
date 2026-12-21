import type { Page } from '@playwright/test';
import { test, expect } from '../../src/browser/fixtures.ts';
import { loginWithCredentials } from '../../src/browser/login.ts';
import { aiCheckpoint, type CheckpointResult } from '../../src/capture/checkpoint.ts';
import {
  cleanupLiveAdmin,
  createTestGraph,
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

function expectCleanCheckpoint(result: CheckpointResult): void {
  expect(result.screenshotPath).toBeTruthy();
  expect(result.deterministicDefects).toEqual([]);
}

test('登录页展示品牌与密码登录，临时成员登录后可进入首页且刷新保持登录', async ({ page }) => {
  await page.goto('/login', { waitUntil: 'networkidle' });
  await expect(page.getByText('CoreKG').first()).toBeVisible();
  await expect(page.getByRole('heading', { name: '欢迎登录' })).toBeVisible();
  await expect(page.getByText('账号密码登录')).toBeVisible();
  await expect(page.locator('input[placeholder*="手机号或邮箱"]')).toBeVisible();
  await expect(page.locator('input[type="password"]')).toBeVisible();

  const loginCheckpoint = await aiCheckpoint(page, {
    name: '登录页初始状态',
    module: '登录页',
    steps: ['打开 /login'],
    expected: ['页面展示 CoreKG 品牌与账号密码登录表单', '手机号或邮箱、密码输入框与登录按钮清晰可见且不溢出视口'],
    analyze: false,
  });
  expectCleanCheckpoint(loginCheckpoint);

  await loginUi(page);
  await expect(page).not.toHaveURL(/\/login(?:\?|$)/);
  await expect(page).toHaveURL(/\/namespaces(?:\?|$)/);
  await expect(page.getByRole('heading', { name: '命名空间' })).toBeVisible();
  await expect(page.getByRole('button', { name: '新建命名空间' }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: '账号菜单' })).toBeVisible();
  await page.reload({ waitUntil: 'networkidle' });
  await expect(page).not.toHaveURL(/\/login(?:\?|$)/);
  await expect(page.getByRole('heading', { name: '命名空间' })).toBeVisible();
  await expect(page.getByRole('button', { name: '新建命名空间' }).first()).toBeVisible();

  const afterLoginCheckpoint = await aiCheckpoint(page, {
    name: '登录后命名空间入口',
    module: '命名空间列表',
    steps: ['使用临时 sys_admin 成员邮箱密码登录', '跳过初始密码提示并选择登录身份', '等待跳转进入命名空间优先外壳'],
    expected: ['登录后进入命名空间列表或当前命名空间，不再落到旧全局首页', '顶栏账号菜单与命名空间列表动作可见', '刷新后保持登录状态'],
    analyze: false,
  });
  expectCleanCheckpoint(afterLoginCheckpoint);
});

test('管理后台概览、登录配置、JWT、集成与模型管理页面可加载', async ({ page }) => {
  await loginUi(page);

  await page.goto('/admin', { waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { name: '系统已就绪' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: '后台导航' })).toBeVisible();
  for (const label of ['系统概览', '登录配置', 'JWT 配置', '集成配置', '模型管理']) {
    await expect(page.getByRole('link', { name: label, exact: true })).toBeVisible();
  }
  expectCleanCheckpoint(
    await aiCheckpoint(page, {
      name: '管理后台概览',
      module: '管理后台',
      steps: ['打开 /admin'],
      expected: ['管理后台概览显示「系统已就绪」', '左侧后台导航包含系统概览、登录配置、JWT 配置、集成配置与模型管理'],
      analyze: false,
    }),
  );

  await page.goto('/admin/login-settings', { waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { name: '登录配置' })).toBeVisible();
  await expect(page.getByText(live.config.api.domainName).first()).toBeVisible();
  await expect(page.getByRole('button', { name: /编\s*辑/ }).first()).toBeVisible();
  await expect(page.getByText('新增配置', { exact: true })).toBeVisible();
  expectCleanCheckpoint(
    await aiCheckpoint(page, {
      name: '登录配置页面',
      module: '登录配置',
      steps: ['打开 /admin/login-settings'],
      expected: ['登录配置页面列出当前域名配置', '已配置域名表格与编辑/新增表单可见'],
      analyze: false,
    }),
  );

  await page.goto('/admin/jwt-settings', { waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { name: 'JWT 配置' })).toBeVisible();
  await expect(page.getByText('已配置 issuer')).toBeVisible();
  await expect(page.getByRole('button', { name: /保\s*存/ }).first()).toBeVisible();
  expectCleanCheckpoint(
    await aiCheckpoint(page, {
      name: 'JWT 配置页面',
      module: 'JWT 配置',
      steps: ['打开 /admin/jwt-settings'],
      expected: ['JWT 配置页面展示已配置 issuer 列表与新建/更新表单', '没有明显的文字截断或元素遮挡'],
      analyze: false,
    }),
  );

  await page.goto('/admin/integrations', { waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { name: '集成配置' })).toBeVisible();
  await expect(page.getByText('已接入服务')).toBeVisible();
  await expect(page.getByText('SMTP 邮件')).toBeVisible();
  expectCleanCheckpoint(
    await aiCheckpoint(page, {
      name: '集成配置页面',
      module: '集成配置',
      steps: ['打开 /admin/integrations'],
      expected: ['集成配置页面展示已接入服务、SMTP 邮件与短信配置表单', '布局完整且无溢出'],
      analyze: false,
    }),
  );

  await page.goto('/admin/models', { waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { name: '模型管理' })).toBeVisible();
  await expect(page.getByText('供应商', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('模型档案', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('combobox', { name: '供应商' })).toBeVisible();
  await expect(page.getByRole('button', { name: '新增供应商' })).toBeVisible();
  await expect(page.getByRole('button', { name: '新增档案' })).toBeVisible();
  expectCleanCheckpoint(
    await aiCheckpoint(page, {
      name: '模型管理页面',
      module: '模型管理',
      steps: ['打开 /admin/models'],
      expected: ['模型管理页面展示供应商与模型档案表格', '新增供应商和模型档案表单可见且未溢出视口'],
      analyze: false,
    }),
  );
});

test('命名空间、文档与知识图谱页面可加载并展示测试数据', async ({ page }) => {
  const namespace = await createTestNamespace(live.client, 'ui');
  const graph = await createTestGraph(live.client, namespace.id, 'ui');
  try {
    const uploaded = await live.client.uploadDocument(
      namespace.id,
      markdownDoc('ui-handbook.md', '# UI Handbook\n\nAlice works at Acme in Shanghai.\n'),
    );
    const docId = (uploaded.document as { id: string }).id;
    await live.client.waitForDocument(docId);

    await loginUi(page);

    await page.goto('/namespaces', { waitUntil: 'networkidle' });
    await expect(page.getByRole('heading', { name: '命名空间' })).toBeVisible();
    await expect(page.getByText(namespace.name).first()).toBeVisible();
    expectCleanCheckpoint(
      await aiCheckpoint(page, {
        name: '命名空间列表',
        module: '命名空间',
        steps: ['打开 /namespaces'],
        expected: ['命名空间列表展示测试命名空间卡片', '新建命名空间按钮可见且布局正常'],
        analyze: false,
      }),
    );

    await page.goto(`/namespaces/${encodeURIComponent(namespace.id)}/overview`, {
      waitUntil: 'networkidle',
    });
    await expect(page.getByText(namespace.name).first()).toBeVisible();
    const namespaceNav = page.getByRole('navigation', { name: '命名空间导航' });
    await expect(namespaceNav).toBeVisible();
    for (const label of [
      '概览',
      '来源',
      '文档',
      '检索问答',
      '处理工作流',
      '数据库连接',
      '标签与分类',
      '词表',
      'Excel 表格',
      '问答对',
      '能力与插件',
      '设置',
    ]) {
      await expect(namespaceNav.getByRole('link', { name: label, exact: true })).toBeVisible();
    }
    await expect(page.getByText('管理员（可管理）')).toBeVisible();
    await expect(page.getByRole('link', { name: '管理能力与插件' })).toBeVisible();
    expectCleanCheckpoint(
      await aiCheckpoint(page, {
        name: '命名空间概览',
        module: '命名空间-概览',
        steps: ['打开命名空间概览页'],
        expected: [
          'Namespace 优先单侧栏包含工作台、能力、管理分组与固定导航入口',
          '概览展示命名空间名称、管理员标记、已启用能力与管理入口',
        ],
        analyze: false,
      }),
    );

    await page.goto(`/namespaces/${encodeURIComponent(namespace.id)}/docs`, {
      waitUntil: 'networkidle',
    });
    await expect(page.getByRole('heading', { name: '文档' })).toBeVisible();
    await expect(page.getByRole('button', { name: '上传文档' })).toBeVisible();
    await expect(page.getByText('ui-handbook.md').first()).toBeVisible();
    expectCleanCheckpoint(
      await aiCheckpoint(page, {
        name: '命名空间文档列表',
        module: '命名空间-文档',
        steps: ['打开命名空间文档页'],
        expected: ['文档页展示已上传并解析的 ui-handbook.md 与上传入口', '表格列与内容没有被截断'],
        analyze: false,
      }),
    );

    await page.goto(`/namespaces/${encodeURIComponent(namespace.id)}/graph`, {
      waitUntil: 'networkidle',
    });
    await expect(page.getByRole('heading', { name: '知识图谱' })).toBeVisible();
    await expect(page.getByRole('link', { name: graph.name })).toBeVisible();
    expectCleanCheckpoint(
      await aiCheckpoint(page, {
        name: '知识图谱列表',
        module: '语义图谱-列表',
        steps: ['打开当前命名空间的语义图谱页'],
        expected: ['知识图谱列表展示当前命名空间的测试图谱卡片', '新建知识图谱按钮与卡片操作可见'],
        analyze: false,
      }),
    );

    await page.goto(
      `/namespaces/${encodeURIComponent(namespace.id)}/graph/detail?id=${encodeURIComponent(graph.id)}`,
      { waitUntil: 'networkidle' },
    );
    await expect(page.getByRole('heading', { name: graph.name })).toBeVisible();
    await expect(page.getByRole('button', { name: '快速添加' })).toBeVisible();
    expectCleanCheckpoint(
      await aiCheckpoint(page, {
        name: '知识图谱详情',
        module: '语义图谱-详情',
        steps: ['打开测试图谱详情页'],
        expected: ['图谱详情展示图谱名称与画布/工具栏', '页面无错误提示或空白区域'],
        analyze: false,
      }),
    );
  } finally {
    await graph.archive();
    await namespace.archive();
  }
});
