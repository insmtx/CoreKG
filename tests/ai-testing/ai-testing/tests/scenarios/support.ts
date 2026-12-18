import { loadConfig } from '../../src/config.ts';
import {
  CoreKgClient,
  createEphemeralAdmin,
  loginPassword,
  uniqueSuffix,
  type EphemeralAdmin,
} from '../../src/api/corekg.ts';

export interface LiveContext {
  config: ReturnType<typeof loadConfig>;
  admin: EphemeralAdmin;
  client: CoreKgClient;
}

export async function provisionLiveAdmin(): Promise<LiveContext> {
  const config = loadConfig();
  if (!config.api.apiKey) {
    throw new Error(
      '缺少 API Key：请在 tests/ai-testing/ai-testing.config.local.yml 或环境变量 AI_TEST_API_KEY 配置 bootstrap API Key',
    );
  }
  const admin = await createEphemeralAdmin({
    baseURL: config.target.baseURL,
    apiKey: config.api.apiKey,
    domainName: config.api.domainName,
  });
  return { config, admin, client: admin.client };
}

export async function cleanupLiveAdmin(context: LiveContext | undefined): Promise<void> {
  if (!context) return;
  try {
    await context.admin.cleanup();
  } catch (error) {
    console.warn(
      `[ai-testing] 禁用临时成员失败 ${context.admin.memberId}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export interface TestMember {
  id: string;
  client: CoreKgClient;
  email: string;
  password: string;
  cleanup: () => Promise<void>;
}

export async function createTestMember(live: LiveContext, label = 'member'): Promise<TestMember> {
  const suffix = uniqueSuffix(label);
  const email = `corekg-ai-${suffix}@example.test`;
  // 登录页限制密码不超过 36 位，临时成员密码保持短随机串。
  const password = `Mem-${Math.random().toString(36).slice(2, 8)}-Pass1`;
  const created = await live.admin.admin.post<{ id: string }>('/v3/members', {
    email,
    name: 'CoreKG AI Member',
    password,
    sys_role: 'sys_employee',
  });
  if (!created?.id) throw new Error(`创建测试成员失败：${JSON.stringify(created)}`);
  const token = await loginPassword({
    baseURL: live.config.target.baseURL,
    username: email,
    password,
    domainName: live.config.api.domainName,
  });
  return {
    id: created.id,
    client: new CoreKgClient({ baseURL: live.config.target.baseURL, token }),
    email,
    password,
    cleanup: async () => {
      try {
        await live.admin.admin.post(`/v3/members/${encodeURIComponent(created.id)}/disable`);
      } catch (error) {
        console.warn(
          `[ai-testing] 禁用临时成员失败 ${created.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
  };
}

export async function createTestNamespace(
  client: CoreKgClient,
  label: string,
): Promise<{ id: string; name: string; archive: () => Promise<void> }> {
  const name = `${label}-${uniqueSuffix('t')}`;
  const created = await client.post<{ id: string; name: string }>('/v3/namespaces', {
    name,
    description: 'ai-testing ephemeral namespace',
  });
  if (!created?.id) throw new Error(`创建测试命名空间失败：${JSON.stringify(created)}`);
  return {
    id: created.id,
    name: created.name ?? name,
    archive: async () => {
      try {
        await client.delete(`/v3/namespaces/${encodeURIComponent(created.id)}`);
      } catch (error) {
        console.warn(
          `[ai-testing] 归档命名空间失败 ${created.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
  };
}

export async function createTestGraph(
  client: CoreKgClient,
  namespaceId: string,
  label = 'graph',
): Promise<{ id: string; name: string; archive: () => Promise<void> }> {
  const name = `${label}-${uniqueSuffix('g')}`;
  const created = await client.post<{ public_id: string; name: string; namespace_id: string }>(
    '/v3/graphs',
    {
      namespace_id: namespaceId,
      name,
      description: 'ai-testing ephemeral graph',
      template: {
        tags: [{ name: 'Person' }, { name: 'Organization' }],
        edges: [{ name: 'WORKS_AT', source: 'Person', target: 'Organization' }],
      },
    },
  );
  if (!created?.public_id) throw new Error(`创建测试图谱失败：${JSON.stringify(created)}`);
  return {
    id: created.public_id,
    name,
    archive: async () => {
      try {
        await client.delete(`/v3/graphs/${encodeURIComponent(created.public_id)}`);
      } catch (error) {
        console.warn(
          `[ai-testing] 归档图谱失败 ${created.public_id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
  };
}

export function markdownDoc(name: string, content: string): {
  name: string;
  mimeType: string;
  body: string;
  title: string;
} {
  return { name, mimeType: 'text/markdown', body: content, title: name };
}
