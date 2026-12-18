import { test, expect } from '@playwright/test';
import { uniqueSuffix } from '../../src/api/corekg.ts';
import {
  cleanupLiveAdmin,
  createTestGraph,
  createTestNamespace,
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

test('图谱本体/节点/关系可更新，标签与边类型受占用约束，查询与写入参数有明确校验', async () => {
  const { client } = live;
  const namespace = await createTestNamespace(client, 'graph-boundary');
  const graph = await createTestGraph(client, namespace.id, 'boundary');
  try {
    const tags = await client.get<{ items: Array<{ tag_id: number; tag_name: string }> }>(
      `/v3/graphs/${encodeURIComponent(graph.id)}/tags`,
    );
    const personTag = tags.items.find((item) => item.tag_name === 'Person')!;
    const orgTag = tags.items.find((item) => item.tag_name === 'Organization')!;
    expect(personTag && orgTag).toBeTruthy();
    const edges = await client.get<{
      items: Array<{ edge_id: number; name: string; source_tag_id: number; target_tag_id: number }>;
    }>(`/v3/graphs/${encodeURIComponent(graph.id)}/edges`);
    const worksAt = edges.items.find((item) => item.name === 'WORKS_AT')!;
    expect(worksAt).toBeTruthy();

    const suffix = uniqueSuffix('g').replace(/[^a-zA-Z0-9]/g, '');
    const propTag = await client.post<{
      tag_id: number;
      properties: Array<{ name: string; type: string; required: boolean }>;
    }>(`/v3/graphs/${encodeURIComponent(graph.id)}/tags`, {
      name: `PropTag${suffix}`,
      description: '带属性类型',
      properties: [{ name: 'owner', type: 'string', required: true }],
    });
    expect(propTag.properties.some((property) => property.name === 'owner' && property.required)).toBe(true);
    const tempTag = await client.post<{ tag_id: number; tag_name: string }>(
      `/v3/graphs/${encodeURIComponent(graph.id)}/tags`,
      { name: `TempTag${suffix}`, description: '临时类型' },
    );

    const tempEdge = await client.post<{
      edge_id: number;
      name: string;
      source_tag_id: number;
      target_tag_id: number;
    }>(`/v3/graphs/${encodeURIComponent(graph.id)}/edges`, {
      name: `TEMP_EDGE_${suffix}`,
      source_tag_id: personTag.tag_id,
      target_tag_id: tempTag.tag_id,
    });
    const patchedEdge = await client.patch<{ edge_id: number; source_tag_id: number; target_tag_id: number }>(
      `/v3/graphs/${encodeURIComponent(graph.id)}/edges/${tempEdge.edge_id}`,
      { source_tag_id: tempTag.tag_id, target_tag_id: personTag.tag_id },
    );
    expect(patchedEdge.source_tag_id).toBe(tempTag.tag_id);
    expect(patchedEdge.target_tag_id).toBe(personTag.tag_id);
    await client.delete(
      `/v3/graphs/${encodeURIComponent(graph.id)}/edges/${tempEdge.edge_id}`,
    );
    await client.delete(`/v3/graphs/${encodeURIComponent(graph.id)}/tags/${tempTag.tag_id}`);
    const tagsAfterDelete = await client.get<{ items: Array<{ tag_id: number }> }>(
      `/v3/graphs/${encodeURIComponent(graph.id)}/tags`,
    );
    expect(tagsAfterDelete.items.some((item) => item.tag_id === tempTag.tag_id)).toBe(false);
    const edgesAfterDelete = await client.get<{ items: Array<{ edge_id: number }> }>(
      `/v3/graphs/${encodeURIComponent(graph.id)}/edges`,
    );
    expect(edgesAfterDelete.items.some((item) => item.edge_id === tempEdge.edge_id)).toBe(false);

    const alice = await client.post<{ public_id: string }>(
      `/v3/graphs/${encodeURIComponent(graph.id)}/nodes`,
      { tag_id: personTag.tag_id, name: 'Alice Boundary', properties: { role: 'engineer' } },
    );
    const acme = await client.post<{ public_id: string }>(
      `/v3/graphs/${encodeURIComponent(graph.id)}/nodes`,
      { tag_id: orgTag.tag_id, name: 'Acme Boundary' },
    );
    const relation = await client.post<{ public_id: string; properties: Record<string, unknown> }>(
      `/v3/graphs/${encodeURIComponent(graph.id)}/relations`,
      {
        type_id: worksAt.edge_id,
        subject: alice.public_id,
        object: acme.public_id,
        properties: { since: 2024 },
      },
    );
    expect(relation.properties).toMatchObject({ since: 2024 });

    const updatedAlice = await client.patch<{ name: string; properties: Record<string, unknown> }>(
      `/v3/graphs/${encodeURIComponent(graph.id)}/nodes/${encodeURIComponent(alice.public_id)}`,
      { name: 'Alice Boundary Updated', properties: { role: 'lead' } },
    );
    expect(updatedAlice.name).toBe('Alice Boundary Updated');
    expect(updatedAlice.properties).toMatchObject({ role: 'lead' });

    const updatedRelation = await client.patch<{
      public_id: string;
      properties: Record<string, unknown>;
      type: string;
    }>(
      `/v3/graphs/${encodeURIComponent(graph.id)}/relations/${encodeURIComponent(relation.public_id)}`,
      { properties: { since: 2025, source: 'manual' } },
    );
    expect(updatedRelation.properties).toMatchObject({ since: 2025, source: 'manual' });
    expect(updatedRelation.type).toBe('WORKS_AT');

    const incoming = await client.get<{ nodes: Array<{ public_id: string }>; edges: Array<{ public_id: string }> }>(
      `/v3/graphs/${encodeURIComponent(graph.id)}/nodes/${encodeURIComponent(acme.public_id)}/neighbors?direction=in`,
    );
    expect(incoming.nodes.some((node) => node.public_id === alice.public_id)).toBe(true);
    expect(incoming.edges.some((edge) => edge.public_id === relation.public_id)).toBe(true);
    const both = await client.get<{ nodes: Array<{ public_id: string }> }>(
      `/v3/graphs/${encodeURIComponent(graph.id)}/nodes/${encodeURIComponent(alice.public_id)}/neighbors?direction=both`,
    );
    expect(both.nodes.some((node) => node.public_id === acme.public_id)).toBe(true);
    const reverseQuery = await client.post<{ nodes: Array<{ public_id: string }> }>(
      `/v3/graphs/${encodeURIComponent(graph.id)}/query`,
      { start: acme.public_id, depth: 1, direction: 'in' },
    );
    expect(reverseQuery.nodes.some((node) => node.public_id === alice.public_id)).toBe(true);

    await expect(
      client.delete(`/v3/graphs/${encodeURIComponent(graph.id)}/tags/${personTag.tag_id}`),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      client.delete(`/v3/graphs/${encodeURIComponent(graph.id)}/edges/${worksAt.edge_id}`),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      client.get(
        `/v3/graphs/${encodeURIComponent(graph.id)}/nodes/${encodeURIComponent(alice.public_id)}/neighbors?direction=sideways`,
      ),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      client.get(`/v3/graphs/${encodeURIComponent(graph.id)}/nodes/missing-node`),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      client.patch(`/v3/graphs/${encodeURIComponent(graph.id)}/nodes/missing-node`, { name: 'n' }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      client.post(`/v3/graphs/${encodeURIComponent(graph.id)}/nodes`, {
        tag_id: 999999999,
        name: 'Unknown tag node',
      }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      client.post(`/v3/graphs/${encodeURIComponent(graph.id)}/relations`, {
        type_id: 999999999,
        subject: alice.public_id,
        object: acme.public_id,
      }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      client.post(`/v3/graphs/${encodeURIComponent(graph.id)}/relations`, {
        type_id: worksAt.edge_id,
        subject: acme.public_id,
        object: alice.public_id,
      }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      client.post(`/v3/graphs/${encodeURIComponent(graph.id)}/query`, {
        start: alice.public_id,
        depth: 4,
      }),
    ).rejects.toMatchObject({ status: 400 });
  } finally {
    await graph.archive();
    await namespace.archive();
  }
});

test('知识图谱本体、节点、关系、查询与归档全流程', async () => {
  const { client } = live;
  const namespace = await createTestNamespace(client, 'graph-ontology');
  const graph = await createTestGraph(client, namespace.id, 'ontology');
  try {
    const fetched = await client.get<{
      public_id: string;
      name: string;
      namespace_id: string;
      ontology: { version: number };
    }>(`/v3/graphs/${encodeURIComponent(graph.id)}`);
    expect(fetched.public_id).toBe(graph.id);
    expect(fetched.name).toBe(graph.name);
    expect(fetched.namespace_id).toBe(namespace.id);

    const listed = await client.get<{ items: Array<{ public_id: string }> }>(
      `/v3/graphs?namespace_id=${encodeURIComponent(namespace.id)}`,
    );
    expect(listed.items.some((item) => item.public_id === graph.id)).toBe(true);

    const patched = await client.patch<{ description: string }>(
      `/v3/graphs/${encodeURIComponent(graph.id)}`,
      { description: 'updated graph description' },
    );
    expect(patched.description).toBe('updated graph description');

    const tags = await client.get<{
      version: number;
      items: Array<{ tag_id: number; tag_name: string }>;
    }>(`/v3/graphs/${encodeURIComponent(graph.id)}/tags`);
    const personTag = tags.items.find((item) => item.tag_name === 'Person');
    const orgTag = tags.items.find((item) => item.tag_name === 'Organization');
    expect(personTag).toBeTruthy();
    expect(orgTag).toBeTruthy();

    const edges = await client.get<{
      version: number;
      items: Array<{ edge_id: number; name: string; source_tag_id: number; target_tag_id: number }>;
    }>(`/v3/graphs/${encodeURIComponent(graph.id)}/edges`);
    const worksAt = edges.items.find((item) => item.name === 'WORKS_AT');
    expect(worksAt).toBeTruthy();
    expect(worksAt!.source_tag_id).toBe(personTag!.tag_id);
    expect(worksAt!.target_tag_id).toBe(orgTag!.tag_id);

    const extraTag = await client.post<{ tag_id: number; tag_name: string }>(
      `/v3/graphs/${encodeURIComponent(graph.id)}/tags`,
      { name: `Project${uniqueSuffix('x').replace(/[^a-zA-Z0-9]/g, '')}`, description: '项目' },
    );
    expect(extraTag.tag_name).toMatch(/^Project/);
    const updatedTag = await client.patch<{ tag_name: string }>(
      `/v3/graphs/${encodeURIComponent(graph.id)}/tags/${extraTag.tag_id}`,
      { name: `${extraTag.tag_name}V2`, description: '更新后的项目类型' },
    );
    expect(updatedTag.tag_name).toBe(`${extraTag.tag_name}V2`);

    const template = await client.post<{ version: number }>(
      `/v3/graphs/${encodeURIComponent(graph.id)}/template`,
      {
        tags: [{ name: 'Skill', description: '技能' }],
        edges: [{ name: 'HAS_SKILL', source: 'Person', target: 'Skill' }],
      },
    );
    expect(template.version).toBeGreaterThan(fetched.ontology.version);

    const alice = await client.post<{ public_id: string; name: string; class: string }>(
      `/v3/graphs/${encodeURIComponent(graph.id)}/nodes`,
      { tag_id: personTag!.tag_id, name: 'Alice' },
    );
    const acme = await client.post<{ public_id: string; name: string; class: string }>(
      `/v3/graphs/${encodeURIComponent(graph.id)}/nodes`,
      { tag_id: orgTag!.tag_id, name: 'Acme' },
    );
    expect(alice.public_id).toBeTruthy();
    expect(acme.public_id).toBeTruthy();

    const relation = await client.post<{ public_id: string; subject: string; object: string; type: string }>(
      `/v3/graphs/${encodeURIComponent(graph.id)}/relations`,
      { type_id: worksAt!.edge_id, subject: alice.public_id, object: acme.public_id },
    );
    expect(relation.subject).toBe(alice.public_id);
    expect(relation.object).toBe(acme.public_id);
    expect(relation.type).toBe('WORKS_AT');

    const nodes = await client.get<{ items: Array<{ public_id: string }> }>(
      `/v3/graphs/${encodeURIComponent(graph.id)}/nodes`,
    );
    expect(nodes.items.some((item) => item.public_id === alice.public_id)).toBe(true);
    expect(nodes.items.some((item) => item.public_id === acme.public_id)).toBe(true);

    const nodeDetail = await client.get<{
      public_id: string;
      outgoing: Array<{ public_id: string }>;
      incoming: Array<{ public_id: string }>;
    }>(`/v3/graphs/${encodeURIComponent(graph.id)}/nodes/${encodeURIComponent(alice.public_id)}`);
    expect(nodeDetail.public_id).toBe(alice.public_id);
    expect(nodeDetail.outgoing.some((item) => item.public_id === relation.public_id)).toBe(true);

    const neighbors = await client.get<{
      nodes: Array<{ public_id: string }>;
      edges: Array<{ public_id: string }>;
    }>(
      `/v3/graphs/${encodeURIComponent(graph.id)}/nodes/${encodeURIComponent(alice.public_id)}/neighbors?direction=out`,
    );
    expect(neighbors.nodes.some((node) => node.public_id === acme.public_id)).toBe(true);
    expect(neighbors.edges.some((edge) => edge.public_id === relation.public_id)).toBe(true);

    const relations = await client.get<{ items: Array<{ public_id: string }> }>(
      `/v3/graphs/${encodeURIComponent(graph.id)}/relations`,
    );
    expect(relations.items.some((item) => item.public_id === relation.public_id)).toBe(true);

    const query = await client.post<{
      nodes: Array<{ public_id: string }>;
      edges: Array<{ public_id: string }>;
    }>(`/v3/graphs/${encodeURIComponent(graph.id)}/query`, {
      start: alice.public_id,
      depth: 1,
      direction: 'out',
    });
    expect(query.nodes.some((node) => node.public_id === acme.public_id)).toBe(true);
    expect(query.edges.some((edge) => edge.public_id === relation.public_id)).toBe(true);
  } finally {
    await graph.archive();
    await namespace.archive();
  }
});
