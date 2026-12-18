import { test, expect } from '@playwright/test';
import { CoreKgClient } from '../../src/api/corekg.ts';
import {
  cleanupLiveAdmin,
  createTestMember,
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

test('匿名访问受保护 API 统一返回 401', async () => {
  const anonymous = new CoreKgClient({ baseURL: live.config.target.baseURL });
  const protectedRequests: Array<() => Promise<unknown>> = [
    () => anonymous.get('/v3/namespaces'),
    () => anonymous.post('/v3/retrieval/query', { namespace_ids: [], query: 'x' }),
    () => anonymous.get('/v3/chat/sessions'),
    () => anonymous.get('/v3/graphs'),
    () => anonymous.get('/v3/documents?namespace_id=missing'),
    () => anonymous.get('/v3/api-keys'),
    () => anonymous.post('/v3/nodes', { namespace_id: 'missing', name: 'x' }),
  ];
  for (const request of protectedRequests) {
    await expect(request()).rejects.toMatchObject({ status: 401 });
  }
});

test('命名空间 ACL 控制受限成员可见性与写权限，撤销后不可再读', async () => {
  const { client, admin } = live;
  const namespace = await createTestNamespace(client, 'acl');
  const member = await createTestMember(live, 'viewer');
  try {
    const listedBefore = await member.client.get<{ items: Array<{ id: string }> }>('/v3/namespaces');
    expect(listedBefore.items.some((item) => item.id === namespace.id)).toBe(false);
    await expect(
      member.client.get(`/v3/namespaces/${encodeURIComponent(namespace.id)}`),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      member.client.get(`/v3/documents?namespace_id=${encodeURIComponent(namespace.id)}`),
    ).rejects.toMatchObject({ status: 403 });

    const acl = await client.get<{ manager_ids: string[]; scope_ids: string[] }>(
      `/v3/namespaces/${encodeURIComponent(namespace.id)}/acl`,
    );
    expect(acl.manager_ids).toContain(admin.memberId);
    const granted = await client.put<{ public_scope: string; manager_ids: string[]; scope_ids: string[] }>(
      `/v3/namespaces/${encodeURIComponent(namespace.id)}/acl`,
      {
        public_scope: 'custom',
        manager_ids: acl.manager_ids,
        scope_ids: [member.id],
      },
    );
    expect(granted.public_scope).toBe('custom');
    expect(granted.scope_ids).toContain(member.id);

    const listedAfter = await member.client.get<{ items: Array<{ id: string; is_admin?: boolean }> }>(
      '/v3/namespaces',
    );
    const visible = listedAfter.items.find((item) => item.id === namespace.id);
    expect(visible).toBeTruthy();
    expect(visible?.is_admin).toBe(false);
    const detail = await member.client.get<{ id: string }>(
      `/v3/namespaces/${encodeURIComponent(namespace.id)}`,
    );
    expect(detail.id).toBe(namespace.id);
    const docs = await member.client.get<{ items: unknown[] }>(
      `/v3/documents?namespace_id=${encodeURIComponent(namespace.id)}`,
    );
    expect(Array.isArray(docs.items)).toBe(true);
    await expect(
      member.client.patch(`/v3/namespaces/${encodeURIComponent(namespace.id)}`, { name: 'denied' }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      member.client.post('/v3/nodes', {
        namespace_id: namespace.id,
        name: 'denied-node',
        is_dir: true,
      }),
    ).rejects.toMatchObject({ status: 403 });

    const revoked = await client.put<{ scope_ids: string[] }>(
      `/v3/namespaces/${encodeURIComponent(namespace.id)}/acl`,
      {
        public_scope: 'custom',
        manager_ids: acl.manager_ids,
        scope_ids: [],
      },
    );
    expect(revoked.scope_ids).toEqual([]);
    await expect(
      member.client.get(`/v3/namespaces/${encodeURIComponent(namespace.id)}`),
    ).rejects.toMatchObject({ status: 404 });
  } finally {
    await member.cleanup();
    await namespace.archive();
  }
});

test('文档 ACL 禁止指定成员读取但不影响管理员', async () => {
  const { client, admin } = live;
  const namespace = await createTestNamespace(client, 'doc-acl');
  const member = await createTestMember(live, 'doc-banned');
  let docId: string | undefined;
  try {
    const acl = await client.get<{ manager_ids: string[] }>(
      `/v3/namespaces/${encodeURIComponent(namespace.id)}/acl`,
    );
    await client.put(`/v3/namespaces/${encodeURIComponent(namespace.id)}/acl`, {
      public_scope: 'custom',
      manager_ids: acl.manager_ids,
      scope_ids: [member.id],
    });
    const token = `DOCACL-${Math.random().toString(36).slice(2, 10)}`;
    const uploaded = await client.uploadDocument(
      namespace.id,
      markdownDoc('acl-doc.md', `# Secret\n\n${token} restricted content.\n`),
    );
    docId = (uploaded.document as { id: string }).id;
    await client.waitForDocument(docId);

    const memberRead = await member.client.get<{ items: Array<{ content: string }> }>(
      `/v3/documents?namespace_id=${encodeURIComponent(namespace.id)}`,
    );
    expect(memberRead.items.length).toBeGreaterThan(0);

    const updatedAcl = await client.put<{ scope: string; bans: string[]; allows: string[] }>(
      `/v3/documents/${encodeURIComponent(docId)}/acl`,
      { bans: [member.id] },
    );
    expect(updatedAcl.bans).toContain(member.id);

    await expect(
      member.client.get(`/v3/documents/${encodeURIComponent(docId)}`),
    ).rejects.toMatchObject({ status: 403 });
    const memberRetrieval = await member.client.post<{ items: Array<{ content: string }> }>(
      '/v3/retrieval/query',
      { namespace_ids: [namespace.id], query: token, top_k: 5 },
    );
    expect(memberRetrieval.items.some((item) => item.content.includes(token))).toBe(false);

    const adminDetail = await client.get<{ document: { id: string } }>(
      `/v3/documents/${encodeURIComponent(docId)}`,
    );
    expect(adminDetail.document.id).toBe(docId);
    const adminRetrieval = await client.post<{ items: Array<{ content: string }> }>(
      '/v3/retrieval/query',
      { namespace_ids: [namespace.id], query: token, top_k: 5 },
    );
    expect(adminRetrieval.items.length).toBeGreaterThan(0);
    void admin;
  } finally {
    if (docId) {
      await client
        .put(`/v3/documents/${encodeURIComponent(docId)}/acl`, { bans: [] })
        .catch(() => undefined);
      await client.delete(`/v3/documents/${encodeURIComponent(docId)}`).catch(() => undefined);
      await client
        .post(`/v3/documents/${encodeURIComponent(docId)}/purge`, {
          force: true,
          reason: 'ai-testing cleanup',
        })
        .catch(() => undefined);
    }
    await member.cleanup();
    await namespace.archive();
  }
});
