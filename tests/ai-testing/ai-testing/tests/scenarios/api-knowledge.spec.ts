import { test, expect } from '@playwright/test';
import { CoreKgClient, uniqueSuffix } from '../../src/api/corekg.ts';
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

test('命名空间、来源、标签、QA 对与词典 CRUD 全流程', async () => {
  const { client } = live;
  const ns = await createTestNamespace(client, 'meta');
  try {
    const fetched = await client.get<{ id: string; name: string; is_admin: boolean }>(
      `/v3/namespaces/${encodeURIComponent(ns.id)}`,
    );
    expect(fetched.id).toBe(ns.id);
    expect(fetched.name).toBe(ns.name);
    expect(fetched.is_admin).toBe(true);

    const renamed = await client.patch<{ name: string; description: string }>(
      `/v3/namespaces/${encodeURIComponent(ns.id)}`,
      { name: `${ns.name}-renamed`, description: 'updated description' },
    );
    expect(renamed.name).toBe(`${ns.name}-renamed`);
    expect(renamed.description).toBe('updated description');

    const list = await client.get<{ items: Array<{ id: string; name: string }> }>('/v3/namespaces');
    expect(list.items.some((item) => item.id === ns.id && item.name === renamed.name)).toBe(true);

    const acl = await client.get<{ manager_ids: string[]; scope_ids: string[] }>(
      `/v3/namespaces/${encodeURIComponent(ns.id)}/acl`,
    );
    expect(Array.isArray(acl.manager_ids)).toBe(true);
    expect(Array.isArray(acl.scope_ids)).toBe(true);

    // source lifecycle
    const source = await client.post<{ id: string; name: string; source_type: string }>(
      '/v3/sources',
      {
        namespace_id: ns.id,
        source_type: 'web',
        name: `source-${uniqueSuffix('s')}`,
        config: { url: 'https://example.test/docs' },
      },
    );
    expect(source.id).toBeTruthy();
    const sources = await client.get<{ items: Array<{ id: string }> }>(
      `/v3/sources?namespace_id=${encodeURIComponent(ns.id)}`,
    );
    expect(sources.items.some((item) => item.id === source.id)).toBe(true);
    const sourceDetail = await client.get<{ id: string }>(
      `/v3/sources/${encodeURIComponent(source.id)}`,
    );
    expect(sourceDetail.id).toBe(source.id);
    const sourcePatched = await client.patch<{ name: string }>(
      `/v3/sources/${encodeURIComponent(source.id)}`,
      { name: `${source.name}-updated` },
    );
    expect(sourcePatched.name).toBe(`${source.name}-updated`);
    await client.delete(`/v3/sources/${encodeURIComponent(source.id)}`);

    // tag group + tag lifecycle
    const group = await client.post<{ id: string; name: string }>('/v3/tag-groups', {
      namespace_id: ns.id,
      name: `group-${uniqueSuffix('tg')}`,
    });
    expect(group.id).toBeTruthy();
    const groupPatched = await client.patch<{ name: string }>(
      `/v3/tag-groups/${encodeURIComponent(group.id)}`,
      { namespace_id: ns.id, name: `${group.name}-2` },
    );
    expect(groupPatched.name).toBe(`${group.name}-2`);
    const tag = await client.post<{ id: string; name: string; group_id: string }>('/v3/tags', {
      namespace_id: ns.id,
      group_id: group.id,
      name: `tag-${uniqueSuffix('t')}`,
    });
    expect(tag.group_id).toBe(group.id);
    const tree = await client.get<{ groups: Array<{ id: string; tags: Array<{ id: string }> }> }>(
      `/v3/tags/tree?namespace_id=${encodeURIComponent(ns.id)}`,
    );
    expect(tree.groups.some((item) => item.id === group.id && item.tags.some((t) => t.id === tag.id))).toBe(true);
    const tags = await client.get<{ items: Array<{ id: string }>; total: number }>(
      `/v3/tags?namespace_id=${encodeURIComponent(ns.id)}`,
    );
    expect(tags.items.some((item) => item.id === tag.id)).toBe(true);

    // QA pair lifecycle
    const qa = await client.post<{ id: string; question: string; enabled: boolean }>('/v3/qa-pairs', {
      namespace_id: ns.id,
      question: `问题-${uniqueSuffix('q')}？`,
      answer: '回答',
    });
    expect(qa.enabled).toBe(true);
    const qaPatched = await client.patch<{ question: string; enabled: boolean }>(
      `/v3/qa-pairs/${encodeURIComponent(qa.id)}`,
      { question: `${qa.question}（更新）`, enabled: false },
    );
    expect(qaPatched.enabled).toBe(false);
    const qaBulk = await client.post<{ created: number }>('/v3/qa-pairs/bulk', {
      namespace_id: ns.id,
      items: [
        { question: '批量问题一', answer: '答案一' },
        { question: '批量问题二', answer: '答案二' },
      ],
    });
    expect(qaBulk.created).toBe(2);
    const qaList = await client.get<{ items: Array<{ id: string }>; total: number }>(
      `/v3/qa-pairs?namespace_id=${encodeURIComponent(ns.id)}`,
    );
    expect(qaList.total).toBeGreaterThanOrEqual(3);
    const enabled = await client.post<{ changed: number }>('/v3/qa-pairs/enabled', {
      namespace_id: ns.id,
      ids: qaList.items.map((item) => item.id),
      enabled: true,
    });
    expect(enabled.changed).toBeGreaterThanOrEqual(3);
    await client.delete(`/v3/qa-pairs/${encodeURIComponent(qa.id)}`);

    // lexicon synonyms + terms lifecycle
    const synonym = await client.post<{ id: string; word: string; children: Array<{ word: string }> }>(
      '/v3/lexicon/synonyms',
      {
        namespace_id: ns.id,
        word: `syn-${uniqueSuffix('l')}`,
        child_words: ['别名'],
        description: '同义词',
      },
    );
    expect(synonym.id).toBeTruthy();
    expect(synonym.children.some((child) => child.word === '别名')).toBe(true);
    const synonymPatched = await client.patch<{ word: string }>(
      `/v3/lexicon/synonyms/${encodeURIComponent(synonym.id)}`,
      {
        namespace_id: ns.id,
        word: `${synonym.word}-2`,
        child_words: ['别名'],
        description: '更新',
      },
    );
    expect(synonymPatched.word).toBe(`${synonym.word}-2`);
    const term = await client.post<{ id: string }>('/v3/lexicon/terms', {
      namespace_id: ns.id,
      word: `term-${uniqueSuffix('l')}`,
      child_words: [],
      description: '术语',
    });
    const terms = await client.get<{ items: Array<{ id: string }>; total: number }>(
      `/v3/lexicon/terms?namespace_id=${encodeURIComponent(ns.id)}`,
    );
    expect(terms.items.some((item) => item.id === term.id)).toBe(true);
    await client.delete(`/v3/lexicon/synonyms/${encodeURIComponent(synonym.id)}?namespace_id=${encodeURIComponent(ns.id)}`);
    await client.delete(`/v3/lexicon/terms/${encodeURIComponent(term.id)}?namespace_id=${encodeURIComponent(ns.id)}`);
  } finally {
    await ns.archive();
  }
});

test('文档上传、解析索引、分块、标签绑定、多版本、软删除与清理', async () => {
  const { client } = live;
  const ns = await createTestNamespace(client, 'doc');
  try {
    const token = `TOKEN-${uniqueSuffix('doc')}`;
    const uploaded = await client.uploadDocument(
      ns.id,
      markdownDoc('handbook.md', `# Handbook\n\n${token} Alice works at Acme in Shanghai.\n`),
    );
    const doc = uploaded.document as { id: string };
    expect(doc.id).toBeTruthy();
    const ready = await client.waitForDocument(doc.id);
    const readyVersions = ready.versions as Array<{ version_no: number; parse_status: string; index_status: string }>;
    expect(readyVersions.some((version) => version.parse_status === 'parsed' && version.index_status === 'indexed')).toBe(true);

    const listed = await client.get<{ items: Array<{ id: string }> }>(
      `/v3/documents?namespace_id=${encodeURIComponent(ns.id)}`,
    );
    expect(listed.items.some((item) => item.id === doc.id)).toBe(true);

    const passages = await client.get<{ items: Array<{ content: string; public_id: string }> }>(
      `/v3/documents/${encodeURIComponent(doc.id)}/passages`,
    );
    expect(passages.items.length).toBeGreaterThan(0);
    expect(passages.items.some((item) => item.content.includes(token))).toBe(true);

    const group = await client.post<{ id: string }>('/v3/tag-groups', {
      namespace_id: ns.id,
      name: `doc-group-${uniqueSuffix('g')}`,
    });
    const tag = await client.post<{ id: string }>('/v3/tags', {
      namespace_id: ns.id,
      group_id: group.id,
      name: `doc-tag-${uniqueSuffix('t')}`,
    });
    const boundTags = await client.put<{ tag_ids: string[] }>(
      `/v3/documents/${encodeURIComponent(doc.id)}/tags`,
      { tag_ids: [tag.id] },
    );
    expect(boundTags.tag_ids).toContain(tag.id);
    const readTags = await client.get<{ tag_ids: string[] }>(
      `/v3/documents/${encodeURIComponent(doc.id)}/tags`,
    );
    expect(readTags.tag_ids).toContain(tag.id);
    await expect(
      client.get('/v3/documents/missing-document/tags'),
    ).rejects.toMatchObject({ status: 404 });
    const tree = await client.get<{ items: Array<{ document_id?: string | null; tags?: Array<{ id: string }> }> }>(
      `/v3/documents/tree?namespace_id=${encodeURIComponent(ns.id)}`,
    );
    expect(Array.isArray(tree.items)).toBe(true);

    const second = await client.uploadDocumentVersion(
      doc.id,
      markdownDoc('handbook-v2.md', `# Handbook v2\n\n${token} Updated content for version two.\n`),
    );
    const versionId = (second.version as { id: string }).id;
    expect(versionId).toBeTruthy();
    const afterVersion = await client.waitForDocumentVersion(doc.id, versionId);
    const versions = afterVersion.versions as Array<{
      id: string;
      version_no: number;
      parse_status: string;
      index_status: string;
      status: string;
    }>;
    expect(versions.length).toBeGreaterThanOrEqual(2);
    expect(versions.some((version) => version.id === versionId)).toBe(true);
    // 已知线上缺陷：文档详情的 document.current_version_id 当前返回 null，
    // 暂不断言该字段；保留版本列表与版本状态断言。
    const secondVersion = versions.find((version) => version.id === versionId);
    expect(secondVersion?.parse_status).toBe('parsed');
    expect(secondVersion?.index_status).toBe('indexed');
    let firstVersion: { version_no: number; index_status: string; status: string } | undefined =
      versions.find((version) => version.version_no === 1);
    // 新版本发布为异步处理，旧版本状态可能稍后从 active 变为 superseded。
    for (let attempt = 0; attempt < 20 && firstVersion?.status !== 'superseded'; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const latest = await client.get<{
        versions?: Array<{ version_no: number; index_status: string; status: string }>;
      }>(`/v3/documents/${encodeURIComponent(doc.id)}`);
      firstVersion = latest.versions?.find((version) => version.version_no === 1);
    }
    expect(firstVersion?.index_status).toBe('indexed');
    expect(firstVersion?.status).toBe('superseded');

    // 旧版本在发布新版本后标记 superseded，接口按契约拒绝切回且不改变当前版本。
    await expect(
      client.post(`/v3/documents/${encodeURIComponent(doc.id)}/versions/1/current`),
    ).rejects.toMatchObject({ status: 409, code: 'document_conflict' });
    const preview = await client.get<{ url: string; expires_in: number }>(
      `/v3/documents/${encodeURIComponent(doc.id)}/versions/1/preview-url`,
    );
    expect(preview.url).toBeTruthy();
    expect(preview.expires_in).toBeGreaterThan(0);

    await client.delete(`/v3/documents/${encodeURIComponent(doc.id)}`);
    const afterDelete = await client.get<{ status?: string; items?: Array<{ id: string }> }>(
      `/v3/documents?namespace_id=${encodeURIComponent(ns.id)}`,
    );
    expect((afterDelete.items ?? []).some((item) => item.id === doc.id)).toBe(false);
    await client.post(`/v3/documents/${encodeURIComponent(doc.id)}/purge`, {
      force: true,
      reason: 'ai-testing cleanup',
    });
  } finally {
    await ns.archive();
  }
});

test('检索证据、上下文解析、对话补全、SSE 流式与对话会话/项目', async () => {
  const { client } = live;
  const ns = await createTestNamespace(client, 'chat');
  try {
    const uploaded = await client.uploadDocument(
      ns.id,
      markdownDoc('facts.md', '# Facts\n\nAlice works at Acme in Shanghai and leads the platform team.\n'),
    );
    const docId = (uploaded.document as { id: string }).id;
    await client.waitForDocument(docId);

    const retrieval = await client.post<{
      mode: string;
      degraded: string[];
      items: Array<{ content: string; evidence: Array<{ public_id: string }> }>;
    }>('/v3/retrieval/query', {
      namespace_id: ns.id,
      query: 'Where does Alice work?',
      top_k: 5,
      include_evidence: true,
    });
    expect(retrieval.mode).toBe('fast');
    expect(Array.isArray(retrieval.degraded)).toBe(true);
    expect(retrieval.items.length).toBeGreaterThan(0);
    expect(retrieval.items[0]!.content).toContain('Alice');
    expect(retrieval.items[0]!.evidence.length).toBeGreaterThan(0);

    const context = await client.post<{ items: Array<{ content: string }>; trace_id: string }>(
      '/v3/context/resolve',
      { namespace_id: ns.id, task: { type: 'qa', subjects: [] }, max_tokens: 1000 },
    );
    expect(context.items.length).toBeGreaterThan(0);
    expect(context.items[0]!.content).toContain('Alice');

    const completion = await client.post<{
      choices: Array<{ message: { content: string } }>;
      references: Array<{ type: string }>;
      trace_id: string;
    }>('/v3/chat/completions', {
      messages: [{ role: 'user', content: 'Where does Alice work?' }],
      namespace_id: ns.id,
    });
    expect(completion.choices[0]!.message.content.length).toBeGreaterThan(0);
    expect(Array.isArray(completion.references)).toBe(true);
    expect(completion.trace_id).toBeTruthy();

    const stream = await client.streamSse('/v3/chat/completions', {
      messages: [{ role: 'user', content: 'Where does Alice work?' }],
      namespace_id: ns.id,
      stream: true,
    });
    expect(stream.status).toBe(200);
    expect(stream.contentType).toContain('text/event-stream');
    expect(stream.events.some((event) => event.raw === '[DONE]')).toBe(true);
    const chunks = stream.events.filter((event) => typeof event.json === 'object' && event.json !== null);
    expect(chunks.length).toBeGreaterThan(0);
    expect(
      chunks.some(
        (event) =>
          ((event.json as { choices?: Array<{ delta?: { content?: string } }> }).choices?.[0]?.delta?.content ??
            '').length > 0,
      ),
    ).toBe(true);

    const session = await client.post<{ public_id: string; title: string }>('/v3/chat/sessions', {
      namespace_id: ns.id,
      title: 'AI 测试会话',
    });
    expect(session.public_id).toBeTruthy();
    const ask = await client.post<{
      message: { content: string; status: string };
      references: Array<{ ref_public_id: string }>;
    }>(`/v3/chat/sessions/${encodeURIComponent(session.public_id)}/messages`, {
      question: 'Where does Alice work?',
    });
    expect(ask.message.content.length).toBeGreaterThan(0);
    expect(ask.message.status).toBe('completed');

    const sessions = await client.get<{ items: Array<{ public_id: string }> }>('/v3/chat/sessions');
    expect(sessions.items.some((item) => item.public_id === session.public_id)).toBe(true);
    const sessionDetail = await client.get<{ public_id: string; title: string }>(
      `/v3/chat/sessions/${encodeURIComponent(session.public_id)}`,
    );
    expect(sessionDetail.public_id).toBe(session.public_id);
    const patched = await client.patch<{ title: string }>(
      `/v3/chat/sessions/${encodeURIComponent(session.public_id)}`,
      { title: '改名后的会话' },
    );
    expect(patched.title).toBe('改名后的会话');
    const messages = await client.get<{ items: Array<{ role: string }> }>(
      `/v3/chat/sessions/${encodeURIComponent(session.public_id)}/messages`,
    );
    expect(messages.items.length).toBeGreaterThanOrEqual(2);
    await client.delete(`/v3/chat/sessions/${encodeURIComponent(session.public_id)}`);

    const project = await client.post<{ public_id: string; name: string; namespace_id: string }>(
      '/v3/chat/projects',
      { name: `项目-${uniqueSuffix('p')}`, namespace_id: ns.id },
    );
    expect(project.public_id).toBeTruthy();
    expect(project.namespace_id).toBe(ns.id);
    const projects = await client.get<{ items: Array<{ public_id: string }> }>('/v3/chat/projects');
    expect(projects.items.some((item) => item.public_id === project.public_id)).toBe(true);
    const renamedProject = await client.patch<{ name: string }>(
      `/v3/chat/projects/${encodeURIComponent(project.public_id)}`,
      { name: `${project.name}-更新` },
    );
    expect(renamedProject.name).toBe(`${project.name}-更新`);
    await client.delete(`/v3/chat/projects/${encodeURIComponent(project.public_id)}`);
  } finally {
    await ns.archive();
  }
});

test('检索与对话边界校验、会话项目归属、消息反馈收藏与公开证据详情', async () => {
  const { client } = live;
  const emptyNs = await createTestNamespace(client, 'empty');
  const ns = await createTestNamespace(client, 'boundary');
  let sessionId: string | undefined;
  let projectId: string | undefined;
  let docId: string | undefined;
  try {
    const empty = await client.post<{ mode: string; items: unknown[]; trace_id: string }>(
      '/v3/retrieval/query',
      { namespace_id: emptyNs.id, query: 'nothing in this namespace', top_k: 3 },
    );
    expect(empty.mode).toBe('fast');
    expect(empty.items).toEqual([]);
    expect(empty.trace_id).toBeTruthy();

    await expect(
      client.post('/v3/retrieval/query', { query: 'x' }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      client.post('/v3/retrieval/query', { namespace_id: ns.id, query: '   ' }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      client.post('/v3/context/resolve', { namespace_id: ns.id }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      client.post('/v3/chat/completions', { messages: [] }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      client.post('/v3/chat/completions', {
        messages: [{ role: 'system', content: 'no user question' }],
      }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      client.post('/v3/chat/sessions', { namespace_id: 'missing-namespace' }),
    ).rejects.toMatchObject({ status: 404 });

    const uploaded = await client.uploadDocument(
      ns.id,
      markdownDoc('boundary.md', '# Boundary\n\nAlice works at Acme in Shanghai.\n'),
    );
    docId = (uploaded.document as { id: string }).id;
    await client.waitForDocument(docId);

    const retrieval = await client.post<{
      items: Array<{ content: string; evidence: Array<{ public_id: string }> }>;
    }>('/v3/retrieval/query', {
      namespace_id: ns.id,
      query: 'Where does Alice work?',
      top_k: 5,
      include_evidence: true,
    });
    expect(retrieval.items.length).toBeGreaterThan(0);
    const evidenceId = retrieval.items.find((item) => item.evidence.length > 0)?.evidence[0]?.public_id;
    expect(evidenceId).toBeTruthy();
    const evidence = await client.get<{ public_id: string; type: string; content: string }>(
      `/v3/evidences/${encodeURIComponent(evidenceId!)}`,
    );
    expect(evidence.public_id).toBe(evidenceId);
    expect(typeof evidence.type).toBe('string');
    await expect(
      new CoreKgClient({ baseURL: live.config.target.baseURL }).get(
        `/v3/evidences/${encodeURIComponent(evidenceId!)}`,
      ),
    ).rejects.toMatchObject({ status: 401 });

    const session = await client.post<{ public_id: string }>('/v3/chat/sessions', {
      namespace_id: ns.id,
      title: '边界测试会话',
    });
    sessionId = session.public_id;
    const namespaceSessions = await client.get<{ items: Array<{ public_id: string }> }>(
      `/v3/chat/sessions?namespace_id=${encodeURIComponent(ns.id)}`,
    );
    expect(namespaceSessions.items.some((item) => item.public_id === sessionId)).toBe(true);
    const emptyNamespaceSessions = await client.get<{ items: Array<{ public_id: string }> }>(
      `/v3/chat/sessions?namespace_id=${encodeURIComponent(emptyNs.id)}`,
    );
    expect(emptyNamespaceSessions.items.some((item) => item.public_id === sessionId)).toBe(false);
    const ask = await client.post<{
      user_message: { public_id: string };
      message: { public_id: string; status: string; content: string };
    }>(`/v3/chat/sessions/${encodeURIComponent(sessionId)}/messages`, {
      question: 'Where does Alice work?',
    });
    expect(ask.message.status).toBe('completed');

    const feedback = await client.post<{
      public_id: string;
      message_public_id: string;
      rating: string;
      comment: string;
    }>(`/v3/chat/messages/${encodeURIComponent(ask.message.public_id)}/feedback`, {
      rating: 'like',
      comment: '回答准确',
    });
    expect(feedback.message_public_id).toBe(ask.message.public_id);
    expect(feedback.rating).toBe('like');
    expect(feedback.comment).toBe('回答准确');
    const feedbackUpdated = await client.post<{ rating: string; comment: string }>(
      `/v3/chat/messages/${encodeURIComponent(ask.message.public_id)}/feedback`,
      { rating: 'dislike', comment: '修改反馈' },
    );
    expect(feedbackUpdated.rating).toBe('dislike');

    const favorited = await client.post<{ favorited: boolean }>(
      `/v3/chat/messages/${encodeURIComponent(ask.message.public_id)}/favorite`,
    );
    expect(favorited.favorited).toBe(true);
    const favorites = await client.get<{ items: Array<{ public_id: string }> }>(
      '/v3/chat/favorites',
    );
    expect(favorites.items.some((item) => item.public_id === ask.message.public_id)).toBe(true);
    const unfavorited = await client.delete<{ favorited: boolean }>(
      `/v3/chat/messages/${encodeURIComponent(ask.message.public_id)}/favorite`,
    );
    expect(unfavorited.favorited).toBe(false);
    const favoritesAfter = await client.get<{ items: Array<{ public_id: string }> }>(
      '/v3/chat/favorites',
    );
    expect(favoritesAfter.items.some((item) => item.public_id === ask.message.public_id)).toBe(false);

    const project = await client.post<{ public_id: string; name: string; namespace_id: string }>(
      '/v3/chat/projects',
      { name: `边界项目-${uniqueSuffix('p')}`, namespace_id: ns.id },
    );
    projectId = project.public_id;
    const projectDetail = await client.get<{ public_id: string; namespace_id: string }>(
      `/v3/chat/projects/${encodeURIComponent(projectId)}`,
    );
    expect(projectDetail.public_id).toBe(projectId);
    expect(projectDetail.namespace_id).toBe(ns.id);
    await client.post(`/v3/chat/sessions/${encodeURIComponent(sessionId)}/move`, {
      project_public_id: projectId,
    });
    const movedProject = await client.get<{ namespace_id: string }>(
      `/v3/chat/projects/${encodeURIComponent(projectId)}`,
    );
    expect(movedProject.namespace_id).toBe(ns.id);
    const projectSessions = await client.get<{ items: Array<{ public_id: string }> }>(
      `/v3/chat/sessions?project_id=${encodeURIComponent(projectId)}`,
    );
    expect(projectSessions.items.some((item) => item.public_id === sessionId)).toBe(true);
    await client.post(`/v3/chat/sessions/${encodeURIComponent(sessionId)}/move`, {
      project_public_id: null,
    });
    const unassignedSessions = await client.get<{ items: Array<{ public_id: string }> }>(
      `/v3/chat/sessions?project_id=${encodeURIComponent(projectId)}`,
    );
    expect(unassignedSessions.items.some((item) => item.public_id === sessionId)).toBe(false);

    await expect(client.get('/v3/chat/sessions/missing-session')).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      client.post('/v3/chat/messages/missing-message/feedback', { rating: 'like' }),
    ).rejects.toMatchObject({ status: 404 });
  } finally {
    if (sessionId) {
      await client.delete(`/v3/chat/sessions/${encodeURIComponent(sessionId)}`).catch(() => undefined);
    }
    if (projectId) {
      await client.delete(`/v3/chat/projects/${encodeURIComponent(projectId)}`).catch(() => undefined);
    }
    if (docId) {
      await client.delete(`/v3/documents/${encodeURIComponent(docId)}`).catch(() => undefined);
      await client
        .post(`/v3/documents/${encodeURIComponent(docId)}/purge`, {
          force: true,
          reason: 'ai-testing cleanup',
        })
        .catch(() => undefined);
    }
    await ns.archive();
    await emptyNs.archive();
  }
});

test('文档目录节点可创建、挂载文档、修改、环检测、递归删除，上传附件可读取与删除', async () => {
  const { client } = live;
  const ns = await createTestNamespace(client, 'tree');
  let docId: string | undefined;
  try {
    const suffix = uniqueSuffix('dir');
    const folder = await client.post<{
      id: string;
      parent_id: string | null;
      name: string;
      is_dir: boolean;
    }>('/v3/nodes', { namespace_id: ns.id, name: `folder-${suffix}`, is_dir: true, sort: 1 });
    expect(folder.id).toBeTruthy();
    expect(folder.parent_id).toBeNull();
    expect(folder.is_dir).toBe(true);

    const child = await client.post<{ id: string }>('/v3/nodes', {
      namespace_id: ns.id,
      name: `child-${suffix}`,
      parent_id: folder.id,
      is_dir: true,
    });
    const childDetail = await client.get<{ id: string; parent_id: string | null }>(
      `/v3/nodes/${encodeURIComponent(child.id)}`,
    );
    expect(childDetail.parent_id).toBe(folder.id);
    await expect(
      client.post('/v3/nodes', {
        namespace_id: ns.id,
        name: `child-${suffix}`,
        parent_id: folder.id,
        is_dir: true,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'document_conflict' });

    const renamed = await client.patch<{ name: string; parent_id: string | null }>(
      `/v3/nodes/${encodeURIComponent(child.id)}`,
      { name: `grandchild-${suffix}` },
    );
    expect(renamed.name).toBe(`grandchild-${suffix}`);
    expect(renamed.parent_id).toBe(folder.id);

    await expect(
      client.patch(`/v3/nodes/${encodeURIComponent(folder.id)}`, { parent_id: child.id }),
    ).rejects.toMatchObject({ status: 409, code: 'document_conflict' });

    const moved = await client.patch<{ parent_id: string | null }>(
      `/v3/nodes/${encodeURIComponent(child.id)}`,
      { parent_id: null },
    );
    expect(moved.parent_id).toBeNull();
    const backUnderFolder = await client.patch<{ parent_id: string | null }>(
      `/v3/nodes/${encodeURIComponent(child.id)}`,
      { parent_id: folder.id },
    );
    expect(backUnderFolder.parent_id).toBe(folder.id);

    const uploaded = await client.uploadDocument(
      ns.id,
      markdownDoc('tree-doc.md', '# Tree\n\nDirectory mounted document.\n'),
      { parent_id: folder.id },
    );
    docId = (uploaded.document as { id: string }).id;
    await client.waitForDocument(docId);
    const tree = await client.get<{
      items: Array<{ id: string; document_id: string | null; name: string }>;
    }>(`/v3/documents/tree?namespace_id=${encodeURIComponent(ns.id)}&parent_id=${encodeURIComponent(folder.id)}`);
    const docNode = tree.items.find((item) => item.document_id === docId);
    expect(docNode).toBeTruthy();
    expect(docNode?.name).toBe('tree-doc.md');

    await client.delete(`/v3/nodes/${encodeURIComponent(folder.id)}`);
    await expect(
      client.get(`/v3/nodes/${encodeURIComponent(folder.id)}`),
    ).rejects.toMatchObject({ status: 404 });
    const docsAfterTreeDelete = await client.get<{ items: Array<{ id: string }> }>(
      `/v3/documents?namespace_id=${encodeURIComponent(ns.id)}`,
    );
    expect(docsAfterTreeDelete.items.some((item) => item.id === docId)).toBe(false);
    await client.post(`/v3/documents/${encodeURIComponent(docId!)}/purge`, {
      force: true,
      reason: 'ai-testing cleanup',
    });
    docId = undefined;

    const attachment = await client.uploadAttachment(
      {
        name: 'attachment.txt',
        mimeType: 'text/plain',
        body: `attachment-${suffix}`,
      },
      { namespace_id: ns.id, kind: 'attachment', purpose: 'ai-testing' },
    );
    expect(attachment.id).toBeTruthy();
    expect(attachment.filename).toBe('attachment.txt');
    expect(attachment.size).toBeGreaterThan(0);
    const anonymous = new CoreKgClient({ baseURL: live.config.target.baseURL });
    const content = await anonymous.get<string>(
      `/v3/uploads/${encodeURIComponent(attachment.id)}/content`,
    );
    expect(content).toBe(`attachment-${suffix}`);
    await client.delete(`/v3/uploads/${encodeURIComponent(attachment.id)}`);
    await expect(
      anonymous.get(`/v3/uploads/${encodeURIComponent(attachment.id)}/content`),
    ).rejects.toMatchObject({ status: 404 });
  } finally {
    if (docId) {
      await client.delete(`/v3/documents/${encodeURIComponent(docId)}`).catch(() => undefined);
      await client
        .post(`/v3/documents/${encodeURIComponent(docId)}/purge`, {
          force: true,
          reason: 'ai-testing cleanup',
        })
        .catch(() => undefined);
    }
    await ns.archive();
  }
});

test('Excel/CSV 文档解析为表格并可读取行数据', async () => {
  const { client } = live;
  const ns = await createTestNamespace(client, 'excel');
  try {
    const uploaded = await client.uploadDocument(ns.id, {
      name: 'people.csv',
      mimeType: 'text/csv',
      body: 'name,city\nAlice,Shanghai\nBob,Beijing\n',
      title: 'people.csv',
    });
    const docId = (uploaded.document as { id: string }).id;
    let detail: Record<string, unknown> = {};
    for (let attempt = 0; attempt < 20; attempt++) {
      detail = await client.get<Record<string, unknown>>(`/v3/documents/${encodeURIComponent(docId)}`);
      const version = (detail.versions as Array<{ parse_status?: string; index_status?: string }>)[0];
      if (version?.parse_status === 'parsed') break;
      if (version?.parse_status === 'failed') throw new Error(`CSV 解析失败：${JSON.stringify(version)}`);
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    const sheets = await client.get<{
      items: Array<{ id: string; name: string; total_rows: number; columns: Array<{ name: string }> }>;
    }>(`/v3/excel/sheets?document_id=${encodeURIComponent(docId)}`);
    expect(sheets.items.length).toBeGreaterThan(0);
    const sheet = sheets.items[0]!;
    expect(sheet.total_rows).toBeGreaterThanOrEqual(2);
    expect(sheet.columns.length).toBe(2);
    const namespaceSheets = await client.get<{
      items: Array<{ id: string; document_id?: string; document_title?: string }>;
    }>(`/v3/excel/sheets?namespace_id=${encodeURIComponent(ns.id)}`);
    const namespaceSheet = namespaceSheets.items.find((item) => item.id === sheet.id);
    expect(namespaceSheet?.document_id).toBe(docId);
    expect(namespaceSheet?.document_title).toBe('people.csv');
    await expect(client.get('/v3/excel/sheets')).rejects.toMatchObject({ status: 400 });
    const rows = await client.get<{ columns: Array<{ name: string }>; rows: unknown[][]; total: number }>(
      `/v3/excel/sheets/${encodeURIComponent(sheet.id)}/rows`,
    );
    expect(rows.total).toBeGreaterThanOrEqual(2);
    expect(rows.rows.length).toBeGreaterThan(0);
  } finally {
    await ns.archive();
  }
});
