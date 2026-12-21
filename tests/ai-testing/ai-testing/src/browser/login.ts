import { expect, type Locator, type Page } from '@playwright/test';
import type { LoginConfig } from '../config.ts';

export interface LoginCredentials {
  email: string;
  password: string;
  domainName?: string;
  url?: string;
}

async function firstVisible(candidates: Locator[]): Promise<Locator | null> {
  for (const candidate of candidates) {
    if (await candidate.first().isVisible().catch(() => false)) return candidate.first();
  }
  return null;
}

/** 在 CoreKG 登录页用邮箱/密码登录，处理首次密码提示与登录身份选择，并等待会话 token 落盘。 */
export async function loginWithCredentials(page: Page, credentials: LoginCredentials): Promise<void> {
  await page.goto(credentials.url ?? '/login', { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('networkidle').catch(() => undefined);

  const username =
    (await firstVisible([
      page.locator('input[autocomplete="username"]'),
      page.locator('input[placeholder*="手机号或邮箱"]'),
      page.locator('input#password-login_username'),
      page.getByLabel('邮箱或手机'),
      page.getByLabel('手机号或邮箱'),
    ])) ??
    page.locator('input#password-login_username').or(page.locator('input[placeholder*="手机号或邮箱"]')).first();
  await expect(username, '登录账号输入框应可见').toBeVisible({ timeout: 15_000 });
  await username.fill(credentials.email);

  const password =
    (await firstVisible([
      page.locator('input[autocomplete="current-password"]'),
      page.locator('input[type="password"]'),
      page.getByLabel('密码'),
    ])) ??
    page.locator('input[type="password"]').first();
  await expect(password, '密码输入框应可见').toBeVisible({ timeout: 15_000 });
  await password.fill(credentials.password);

  const submit = page
    .getByRole('button', { name: /登\s*录/ })
    .filter({ hasNotText: '注册' })
    .last();
  await expect(submit, '登录按钮应可用').toBeEnabled();

  const responsePromise = page
    .waitForResponse(
      (response) =>
        response.url().includes('/v3/auth/login/password') &&
        response.request().method() === 'POST',
      { timeout: 20_000 },
    )
    .catch(() => null);
  await submit.click();
  const response = await responsePromise;
  if (!response) throw new Error('登录请求未发出 /v3/auth/login/password');
  if (!response.ok()) {
    const body = await response.text().catch(() => '');
    throw new Error(`登录失败 HTTP ${response.status()}: ${body.slice(0, 300)}`);
  }
  const body = (await response.json().catch(() => null)) as {
    login_status?: string;
    jwt_token?: string;
  } | null;
  if (body?.login_status !== 'success' && body?.login_status !== 'choose_uin') {
    throw new Error(`登录响应异常：${JSON.stringify(body)}`);
  }

  // 临时成员首次登录会提示修改初始密码，跳过即可继续。
  const skip = page.getByRole('button', { name: /跳\s*过/ });
  if (await skip.isVisible({ timeout: 1500 }).catch(() => false)) {
    await skip.click();
  }

  // 多组织或首次登录进入身份选择页，点击当前临时成员身份。
  const chooser = page.getByText('请选择登录身份');
  if (await chooser.isVisible({ timeout: 1500 }).catch(() => false)) {
    const identity = page
      .locator('button')
      .filter({ hasText: /CoreKG AI Test|管理员/ })
      .or(page.locator('button').filter({ hasNotText: '创建新组织/企业' }))
      .first();
    await expect(identity, '登录身份按钮应可见').toBeVisible({ timeout: 15_000 });
    const chooseResponse = page
      .waitForResponse(
        (r) => r.url().includes('/v3/auth/choose-uin') && r.request().method() === 'POST',
        { timeout: 15_000 },
      )
      .catch(() => null);
    await identity.click();
    await chooseResponse;
  }

  await expect(page).not.toHaveURL(/\/login(?:\?|$)/, { timeout: 15_000 });
  // SPA 落地页会在登录后异步拉取模型/会话数据，等这些请求收尾，避免下一次跳转误报 abort。
  for (let i = 0; i < 2; i += 1) {
    await page.waitForTimeout(400);
    await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => undefined);
  }
}

export async function login(page: Page, config: LoginConfig): Promise<void> {
  if (!config.enabled) return;
  if (!config.email || !config.password) {
    throw new Error('login.enabled 为 true 时必须配置 login.email 与 login.password');
  }
  await loginWithCredentials(page, {
    email: config.email,
    password: config.password,
    domainName: config.domainName,
    url: config.url,
  });
}
