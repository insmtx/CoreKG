import { test, expect } from '@playwright/test';
import { CoreKgClient, HttpError, uniqueSuffix } from '../../src/api/corekg.ts';
import { cleanupLiveAdmin, provisionLiveAdmin, type LiveContext } from './support.ts';

let live: LiveContext;

test.beforeAll(async () => {
  live = await provisionLiveAdmin();
});

test.afterAll(async () => {
  await cleanupLiveAdmin(live);
});

test('健康检查与公开登录配置可访问，未认证访问受保护接口返回 401', async () => {
  const baseURL = live.config.target.baseURL;
  const anonymous = new CoreKgClient({ baseURL });
  const health = await anonymous.health();
  expect(health.status).toBe('ok');
  expect(health.service).toBe('corekg');
  expect(health.chat).toMatchObject({ streaming: true });

  const settings = await anonymous.get<Record<string, unknown>>(
    `/v3/auth/settings?domain_name=${encodeURIComponent(live.config.api.domainName)}`,
  );
  expect(settings.isEnablePassword).toBe(true);

  await expect(anonymous.get('/v3/auth/me')).rejects.toMatchObject({ status: 401 });
});

test('临时 sys_admin 登录态可读取身份并管理成员生命周期', async () => {
  const { client } = live;
  const me = await client.me();
  expect((me.user as { email?: string }).email).toBe(live.admin.email);
  expect(me.roles).toContain('sys_admin');

  const suffix = uniqueSuffix('member');
  const email = `corekg-ai-member-${suffix}@example.test`;
  const password = `Member-${suffix}-Pass1`;
  const created = await client.post<{ id: string; email: string; sysRole: string; status: string }>(
    '/v3/members',
    { email, name: 'AI Member', password, sys_role: 'sys_employee' },
  );
  expect(created.id).toBeTruthy();
  expect(created.email).toBe(email);
  expect(created.status).toBe('active');

  try {
    const updated = await client.patch<{ name: string }>(
      `/v3/members/${encodeURIComponent(created.id)}`,
      { name: 'AI Member Updated' },
    );
    expect(updated.name).toBe('AI Member Updated');

    const newPassword = `Member-${suffix}-Pass2`;
    await client.post(`/v3/members/${encodeURIComponent(created.id)}/password`, {
      new_password: newPassword,
    });
    const login = await new CoreKgClient({ baseURL: live.config.target.baseURL }).post<{
      login_status: string;
      jwt_token: string;
    }>('/v3/auth/login/password', {
      username: email,
      password: newPassword,
      domain_name: live.config.api.domainName,
    });
    expect(login.login_status).toBe('success');
    expect(typeof login.jwt_token).toBe('string');

    let found = false;
    let cursor: string | undefined;
    for (let page = 0; page < 50 && !found; page += 1) {
      const query = cursor
        ? `limit=100&cursor=${encodeURIComponent(cursor)}`
        : 'limit=100';
      const list = await client.get<{
        items: Array<{ id: string; email: string }>;
        nextCursor?: string | null;
      }>(`/v3/members?${query}`);
      found = list.items.some((item) => item.id === created.id && item.email === email);
      cursor = list.nextCursor ?? undefined;
      if (!cursor) break;
    }
    expect(found).toBe(true);
    const detail = await client.get<{ id: string }>(`/v3/members/${encodeURIComponent(created.id)}`);
    expect(detail.id).toBe(created.id);

    await client.post(`/v3/members/${encodeURIComponent(created.id)}/disable`);
    const disabled = await client.get<{ status: string }>(
      `/v3/members/${encodeURIComponent(created.id)}`,
    );
    expect(disabled.status).toBe('disabled');
    const afterDisable = await new CoreKgClient({ baseURL: live.config.target.baseURL }).post<{
      login_status?: string;
      jwt_token?: string;
    }>('/v3/auth/login/password', {
      username: email,
      password: newPassword,
      domain_name: live.config.api.domainName,
    });
    expect(afterDisable.login_status).not.toBe('success');
    expect(afterDisable.jwt_token).toBeUndefined();
    void HttpError;
  } finally {
    await client.post(`/v3/members/${encodeURIComponent(created.id)}/disable`).catch(() => undefined);
  }
});

test('API Key 可创建、列出、禁用并立即失效', async () => {
  const { client } = live;
  const name = `ai-testing-key-${uniqueSuffix('k')}`;
  const created = await client.post<{ id: string; api_key: string; name: string; status: string }>(
    '/v3/api-keys',
    { name },
  );
  expect(created.id).toBeTruthy();
  expect(created.api_key.startsWith('yg-')).toBe(true);
  try {
    const list = await client.get<{ items: Array<{ id: string; name: string }> }>('/v3/api-keys');
    expect(list.items.some((item) => item.id === created.id && item.name === name)).toBe(true);
  } finally {
    await client.delete(`/v3/api-keys/${encodeURIComponent(created.id)}`);
  }
  const keyClient = new CoreKgClient({
    baseURL: live.config.target.baseURL,
    token: created.api_key,
  });
  await expect(keyClient.me()).rejects.toMatchObject({ status: 401 });
});

test('管理后台只读接口与模型供应商/档案/配额/用量接口可用', async () => {
  const { client } = live;
  const loginSettings = await client.get<{ items: Array<{ domainName: string }> }>(
    '/v3/admin/login-settings',
  );
  expect(loginSettings.items.some((row) => row.domainName === live.config.api.domainName)).toBe(true);
  const jwtSettings = await client.get<{ items: Array<{ issuer: string; status: string }> }>(
    '/v3/admin/jwt-settings',
  );
  expect(jwtSettings.items.length).toBeGreaterThan(0);
  const integrations = await client.get<{ items: unknown[] }>('/v3/admin/integrations');
  expect(Array.isArray(integrations.items)).toBe(true);

  const providers = await client.get<{ items: Array<{ id: string; name: string }> }>(
    '/v3/models/providers',
  );
  expect(providers.items.length).toBeGreaterThan(0);
  const profiles = await client.get<{
    items: Array<{ id: string; scene: string; provider_id: string }>;
  }>('/v3/models/profiles');
  expect(profiles.items.length).toBeGreaterThan(0);
  const providerId = providers.items[0]!.id;
  expect(profiles.items.some((profile) => profile.provider_id === providerId)).toBe(true);

  const quotas = await client.get<{ items: unknown[] }>('/v3/models/quotas');
  expect(Array.isArray(quotas.items)).toBe(true);
  const usage = await client.get<{ items: Array<{ profile_id: string }> }>('/v3/models/usage');
  expect(Array.isArray(usage.items)).toBe(true);

  const qaProfile = profiles.items.find((profile) => profile.scene === 'qa');
  if (qaProfile) {
    const probe = await client.post<{ ok: boolean; latency_ms: number }>(
      `/v3/models/profiles/${encodeURIComponent(qaProfile.id)}/test`,
    );
    expect(typeof probe.ok).toBe('boolean');
    expect(typeof probe.latency_ms).toBe('number');
  }

  const tempProvider = await client.post<{ id: string; name: string }>('/v3/models/providers', {
    name: `ai-provider-${uniqueSuffix('p')}`,
    base_url: 'https://example.com/v1',
    api_key: 'test-key',
  });
  expect(tempProvider.id).toBeTruthy();
  try {
    const list = await client.get<{ items: Array<{ id: string }> }>('/v3/models/providers');
    expect(list.items.some((item) => item.id === tempProvider.id)).toBe(true);
  } finally {
    await client.delete(`/v3/models/providers/${encodeURIComponent(tempProvider.id)}`);
  }
});

test('MCP 端点列出工具并可调用 list_forest', async () => {
  const { client } = live;
  const listed = await client.mcp<{
    result?: { tools?: Array<{ name: string; inputSchema: unknown }> };
    error?: unknown;
  }>('tools/list');
  expect(listed.error).toBeUndefined();
  const tools = listed.result?.tools ?? [];
  expect(tools.length).toBeGreaterThan(3);
  expect(tools.map((tool) => tool.name)).toContain('list_forest');
  expect(tools.map((tool) => tool.name)).toContain('create_forest');
  for (const tool of tools) {
    expect(typeof tool.inputSchema).toBe('object');
  }
  const called = await client.mcp<{
    result?: { content?: Array<{ type: string; text?: string }>; isError?: boolean };
    error?: unknown;
  }>('tools/call', { name: 'list_forest', arguments: {} });
  expect(called.error).toBeUndefined();
  expect(Array.isArray(called.result?.content)).toBe(true);
  expect(called.result?.isError).not.toBe(true);
});
