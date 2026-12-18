import { test, expect } from '@playwright/test';
import {
  CoreKgClient,
  HttpError,
  createEphemeralAdmin,
  extractJwtToken,
  parseSseData,
} from '../../src/api/corekg.ts';

interface Recorded {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

function fakeFetch(
  recorder: Recorded[],
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key] = value;
    });
    recorder.push({
      url,
      method: init?.method ?? 'GET',
      headers,
      ...(typeof init?.body === 'string' ? { body: init.body } : {}),
    });
    return handler(url, init);
  }) as typeof fetch;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

test('CoreKgClient 拼接 baseURL、Bearer Token 与 JSON body，并解析 204', async () => {
  const calls: Recorded[] = [];
  const client = new CoreKgClient({
    baseURL: 'http://kg.example.test/',
    token: 'jwt-token',
    fetchImpl: fakeFetch(calls, (url) =>
      url.endsWith('/v3/namespaces') ? json({ id: 'ns-1', name: 'demo' }) : new Response(null, { status: 204 }),
    ),
  });

  await expect(client.post('/v3/namespaces', { name: 'demo' })).resolves.toMatchObject({ id: 'ns-1' });
  await expect(client.delete('/v3/namespaces/ns-1')).resolves.toBeUndefined();

  expect(calls[0]!.url).toBe('http://kg.example.test/v3/namespaces');
  expect(calls[0]!.method).toBe('POST');
  expect(calls[0]!.headers.authorization).toBe('Bearer jwt-token');
  expect(calls[0]!.headers['content-type']).toBe('application/json');
  expect(JSON.parse(calls[0]!.body!)).toEqual({ name: 'demo' });
  expect(calls[1]!.method).toBe('DELETE');
});

test('CoreKgClient 对 HTTP 错误抛出带状态与 code 的 HttpError', async () => {
  const calls: Recorded[] = [];
  const client = new CoreKgClient({
    baseURL: 'http://kg.example.test',
    fetchImpl: fakeFetch(calls, () => json({ code: 'permission_denied', message: '没有权限' }, 403)),
  });

  await expect(client.get('/v3/namespaces')).rejects.toMatchObject({
    status: 403,
    code: 'permission_denied',
  });
  await expect(client.get('/v3/namespaces')).rejects.toBeInstanceOf(HttpError);
});

test('extractJwtToken 接受 success 登录响应并拒绝 choose_uin', () => {
  expect(extractJwtToken({ login_status: 'success', jwt_token: 'jwt-1' })).toBe('jwt-1');
  expect(() => extractJwtToken({ login_status: 'choose_uin', refresh_token: 'r' })).toThrow(/choose_uin/);
  expect(() => extractJwtToken({ login_status: 'success' })).toThrow(/jwt_token/);
});

test('parseSseData 解析 OpenAI 风格 data 事件并忽略空行与注释', () => {
  const chunks = parseSseData(
    [
      ': keep-alive',
      '',
      'event: message',
      'data: {"type":"content","delta":"你好"}',
      '',
      'data: {"type":"done"}',
      '',
      'data: [DONE]',
      '',
    ].join('\n'),
  );
  expect(chunks.map((item) => item.raw)).toEqual([
    '{"type":"content","delta":"你好"}',
    '{"type":"done"}',
    '[DONE]',
  ]);
  expect(chunks[0]!.json).toEqual({ type: 'content', delta: '你好' });
  expect(chunks[2]!.json).toBe('DONE');
});

test('createEphemeralAdmin 创建 sys_admin 成员、登录返回客户端、清理时禁用成员', async () => {
  const calls: Recorded[] = [];
  let step = 0;
  const fetchImpl = fakeFetch(calls, (url) => {
    step += 1;
    if (url.endsWith('/v3/members') && step === 1) {
      return json({ id: 'member-9', email: 'temp@example.test', sysRole: 'sys_admin' }, 201);
    }
    if (url.endsWith('/v3/auth/login/password')) {
      return json({ login_status: 'success', jwt_token: 'jwt-temp' });
    }
    if (url.endsWith('/v3/members/member-9/disable')) {
      return new Response(null, { status: 204 });
    }
    return json({ message: 'unexpected' }, 500);
  });

  const admin = await createEphemeralAdmin({
    baseURL: 'http://kg.example.test',
    apiKey: 'bootstrap-key',
    domainName: 'kg.example.test',
    fetchImpl,
    unique: () => 'abc123',
  });

  expect(admin.memberId).toBe('member-9');
  expect(admin.email).toBe('corekg-ai-test-abc123@example.test');
  expect(admin.password.length).toBeGreaterThanOrEqual(8);
  expect(admin.client.token).toBe('jwt-temp');
  expect(JSON.parse(calls[0]!.body!)).toMatchObject({
    email: admin.email,
    name: 'CoreKG AI Test',
    password: admin.password,
    sys_role: 'sys_admin',
  });
  expect(calls[0]!.headers.authorization).toBe('Bearer bootstrap-key');
  expect(JSON.parse(calls[1]!.body!)).toEqual({
    username: admin.email,
    password: admin.password,
    domain_name: 'kg.example.test',
  });

  await admin.cleanup();
  expect(calls.at(-1)!.url).toBe('http://kg.example.test/v3/members/member-9/disable');
  expect(calls.at(-1)!.method).toBe('POST');
  expect(calls.at(-1)!.headers.authorization).toBe('Bearer bootstrap-key');
});
