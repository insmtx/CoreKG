import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { HttpError, createClient, multipart, poll } from "./support/client.mjs";
import { createContext, login, uniqueName, waitForVersion } from "./support/context.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURES = join(ROOT, "fixtures");
const NOTES = readFileSync(join(FIXTURES, "notes.txt"), "utf8");
const COMPANY = readFileSync(join(FIXTURES, "corpus", "company.md"), "utf8");
const MARKER = "smoke-marker-notes";

let ctx;
let documentId;
let evidenceId;

before(async () => {
  ctx = await createContext({ prefix: "Interaction" });
  const uploaded = await ctx.client.post(
    "/v3/documents",
    multipart({ namespace_id: ctx.namespaceId }, { name: "notes.txt", mime: "text/plain", body: NOTES }),
    { raw: true },
  );
  documentId = uploaded.document.id;
  await waitForVersion(ctx.client, documentId);
  const retrieved = await ctx.client.post("/v3/retrieval/query", {
    namespace_ids: [ctx.namespaceId],
    query: MARKER,
    top_k: 5,
    include_evidence: true,
  });
  evidenceId = retrieved.items?.[0]?.evidence?.[0]?.public_id;
});

after(() => {
  assert.ok(ctx !== undefined && documentId !== undefined);
});

function expectStatus(status) {
  return (error) => {
    assert.ok(error instanceof HttpError, error);
    assert.equal(error.status, status, error.message);
    return true;
  };
}

test("admin journey creates, renames and reads a namespace", async () => {
  const namespace = await ctx.client.post("/v3/namespaces", {
    name: uniqueName("AdminNamespace"),
  });
  assert.equal(typeof namespace.id, "string");
  const renamed = await ctx.client.patch(`/v3/namespaces/${namespace.id}`, {
    name: uniqueName("Renamed"),
  });
  assert.equal(typeof renamed.name, "string");
  const listed = await ctx.client.get("/v3/namespaces");
  assert.ok(listed.items.some((item) => item.id === namespace.id));
  await ctx.client.del(`/v3/namespaces/${namespace.id}`);
});

test("evidence lookup returns the cited content", async () => {
  assert.ok(evidenceId !== undefined, "retrieval returned no evidence");
  const evidence = await ctx.client.get(`/v3/evidences/${evidenceId}`);
  assert.equal(evidence.public_id, evidenceId);
  assert.ok(typeof evidence.content === "string" && evidence.content.length > 0);
});

test("multi-turn session, SSE stream, history and delete", async () => {
  const session = await ctx.client.post("/v3/chat/sessions", {
    namespace_ids: [ctx.namespaceId],
    title: uniqueName("Session"),
  });
  const first = await ctx.client.post(`/v3/chat/sessions/${session.public_id}/messages`, {
    question: "晨星项目的负责人是谁？",
  });
  assert.equal(typeof first.message.content, "string");
  assert.ok(first.message.content.length > 0, "empty answer");
  assert.ok(Array.isArray(first.references), "missing references");

  const second = await ctx.client.post(`/v3/chat/sessions/${session.public_id}/messages`, {
    question: "他负责的项目代号是什么？",
  });
  assert.ok(second.message.content.length > 0, "follow-up answer is empty");

  const streamed = await ctx.client.sse(`/v3/chat/sessions/${session.public_id}/messages`, {
    body: { question: "这个项目负责人的姓名？", stream: true },
  });
  assert.match(streamed.text, /event: done/);
  assert.match(streamed.text, /event: (delta|references)/);

  const history = await ctx.client.get(`/v3/chat/sessions/${session.public_id}/messages`);
  assert.ok(history.items.length >= 6, `history has ${history.items.length} messages`);

  const renamed = await ctx.client.patch(`/v3/chat/sessions/${session.public_id}`, {
    title: uniqueName("RenamedSession"),
  });
  assert.equal(typeof renamed.title, "string");

  const removed = await ctx.client.request(`/v3/chat/sessions/${session.public_id}`, { method: "DELETE" });
  assert.equal(removed.status, 204);
  await assert.rejects(ctx.client.get(`/v3/chat/sessions/${session.public_id}`), expectStatus(404));
});

test("a manual source syncs content into documents", async () => {
  const namespace = await ctx.createNamespace(uniqueName("Source"));
  const content = `source-sync-marker-${Date.now()}\n同步来源测试内容。`;
  const source = await ctx.client.post("/v3/sources", {
    namespace_id: namespace.id,
    source_type: "manual",
    name: uniqueName("ManualSource"),
    config: { title: "Source Note", content },
  });
  assert.equal(source.source_type, "manual");

  const sync = await ctx.client.request(`/v3/sources/${source.id}/sync`, { method: "POST", body: {} });
  assert.equal(sync.status, 202);
  await poll(
    async () => {
      const current = await ctx.client.get(`/v3/sources/${source.id}`);
      if (current.sync_status === "failed") throw new Error("source sync failed");
      return current.sync_status === "succeeded" ? current : undefined;
    },
    { label: "source sync", timeoutMs: 120_000 },
  );

  const documents = await ctx.client.get(`/v3/documents?namespace_id=${namespace.id}`);
  const synced = documents.items.find((item) => item.title === "Source Note");
  assert.ok(synced !== undefined, `synced document missing: ${JSON.stringify(documents.items)}`);
  const { version } = await waitForVersion(ctx.client, synced.id);
  assert.equal(version.parse_status, "parsed");
});

test("api keys authenticate and stop working after revoke", async () => {
  const created = await ctx.client.post("/v3/api-keys", { name: uniqueName("key") });
  assert.equal(typeof created.api_key, "string");
  const withKey = createClient({ baseUrl: ctx.config.baseUrl, token: created.api_key });
  const namespaces = await withKey.get("/v3/namespaces");
  assert.ok(Array.isArray(namespaces.items));
  await ctx.client.del(`/v3/api-keys/${created.id}`);
  await assert.rejects(withKey.get("/v3/namespaces"), expectStatus(401));
});

test("MCP exposes tools and runs search", async () => {
  const headers = { accept: "application/json, text/event-stream" };
  const listed = await ctx.client.post(
    "/v3/mcp",
    { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    { headers },
  );
  const tools = listed.result?.tools ?? [];
  assert.ok(tools.length > 0, "no MCP tools");
  assert.ok(tools.some((tool) => tool.name === "search"), "search tool missing");

  const called = await ctx.client.post(
    "/v3/mcp",
    {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "search", arguments: { namespace_ids: [ctx.namespaceId], query: MARKER } },
    },
    { headers },
  );
  const payload = JSON.parse(called.result?.content?.[0]?.text ?? "null");
  assert.ok(Array.isArray(payload.items), "MCP search payload missing items");
  assert.ok(payload.items.length > 0, "MCP search returned no items");
});

test("the legacy keapi envelope still answers with deprecation headers", async () => {
  const response = await ctx.client.request("/v3/keapi.Search", {
    method: "POST",
    body: { request: { forest_ids: [999_999], query: "hi" } },
  });
  assert.ok(response.status < 500, `legacy HTTP ${response.status}`);
  assert.equal(typeof response.body, "object");
  assert.ok("code" in response.body, "not a legacy envelope");
  assert.equal(response.headers.get("deprecated"), "true");
  assert.notEqual(response.headers.get("sunset"), null);
});

test("graph create, query, extraction, review, publish and archive", async () => {
  const graph = await ctx.client.post("/v3/graphs", {
    namespace_id: ctx.namespaceId,
    name: uniqueName("JourneyGraph"),
    template: {
      tags: [{ name: "组织" }, { name: "人物" }, { name: "地点" }],
      edges: [
        { name: "合作伙伴", source: "组织", target: "组织" },
        { name: "创始人", source: "组织", target: "人物" },
        { name: "位于", source: "组织", target: "地点" },
      ],
    },
  });
  const tags = await ctx.client.get(`/v3/graphs/${graph.public_id}/tags`);
  const edges = await ctx.client.get(`/v3/graphs/${graph.public_id}/edges`);
  assert.equal(tags.items.length, 3);
  assert.equal(edges.items.length, 3);

  const uploaded = await ctx.client.post(
    "/v3/documents",
    multipart(
      { namespace_id: graph.namespace_id },
      { name: "company.md", mime: "text/markdown", body: COMPANY },
    ),
    { raw: true },
  );
  await waitForVersion(ctx.client, uploaded.document.id);

  const triggered = await ctx.client.post(`/v3/graphs/${graph.public_id}/extractions`, {
    document_ids: [uploaded.document.id],
  });
  const runId = triggered.items?.[0]?.public_id;
  assert.ok(runId !== undefined, "extraction run missing");
  await poll(
    async () => {
      const run = await ctx.client.get(`/v3/extractions/${runId}`);
      if (run.status === "failed" || run.status === "budget_exceeded") {
        throw new Error(`extraction ${run.status}: ${run.error}`);
      }
      return run.status === "succeeded" ? run : undefined;
    },
    { label: "extraction run", timeoutMs: 300_000 },
  );

  const reviews = await ctx.client.get(`/v3/graphs/${graph.public_id}/reviews`);
  assert.ok(reviews.items.length > 0, "extraction produced no review candidates");
  const entityCandidates = reviews.items.filter((item) => item.target_type === "entity");
  const publishable = entityCandidates.filter((item) => item.status === "proposed");

  assert.ok(entityCandidates.length > 0, "no entity candidates");
  const approved = await ctx.client.post(`/v3/reviews/${publishable[0].public_id}/approve`, {
    reason: "integration test",
  });
  assert.equal(approved.decision, "approved");
  assert.ok(typeof approved.target_public_id === "string");

  const rejected = reviews.items.length > 1
    ? await ctx.client.post(
        `/v3/reviews/${reviews.items[reviews.items.length - 1].public_id}/reject`,
        { reason: "integration test" },
      )
    : undefined;
  if (rejected !== undefined) assert.equal(rejected.decision, "rejected");

  const toPublish = publishable.slice(1).map((item) => item.public_id);
  if (toPublish.length > 0) {
    const published = await ctx.client.post(`/v3/graphs/${graph.public_id}/publish`, {
      candidate_ids: toPublish,
      reason: "integration test",
    });
    assert.ok(published.items.length > 0);
  }

  const records = await ctx.client.get(`/v3/graphs/${graph.public_id}/publish-records`);
  assert.ok(records.items.length >= 1, "no publish record");

  const subgraph = await ctx.client.post(`/v3/graphs/${graph.public_id}/query`, {
    start: approved.target_public_id,
    depth: 1,
  });
  assert.ok(subgraph.nodes?.length >= 1, "published entity is not queryable");
  assert.ok(subgraph.nodes.some((node) => node.public_id === approved.target_public_id));

  const archived = await ctx.client.request(`/v3/graphs/${graph.public_id}`, { method: "DELETE" });
  assert.equal(archived.status, 204);
  // DELETE archives the graph; the record stays readable by id.
  assert.equal((await ctx.client.get(`/v3/graphs/${graph.public_id}`)).status, "archived");
});

test("a plain member cannot read another user's namespace", async () => {
  const email = `member-${Date.now().toString(36)}@it.local`;
  const password = `Pw-${ctx.config.runId}-${Date.now().toString(36)}`;
  const member = await ctx.client.post("/v3/members", {
    name: "Plain Member",
    email,
    password,
    sys_role: "sys_employee",
  });
  assert.equal(typeof member.id, "string");

  const { token } = await login({
    baseUrl: ctx.config.baseUrl,
    email,
    password,
    domainName: ctx.config.domainName,
  });
  const memberClient = createClient({ baseUrl: ctx.config.baseUrl, token });
  try {
    await memberClient.get(`/v3/documents?namespace_id=${ctx.namespaceId}`);
    assert.fail("member read a foreign namespace");
  } catch (error) {
    assert.ok(error instanceof HttpError && [403, 404].includes(error.status), error.message);
  }

  await ctx.client.post(`/v3/members/${member.id}/disable`, {});
  await assert.rejects(
    login({ baseUrl: ctx.config.baseUrl, email, password, domainName: ctx.config.domainName }),
    /login failed/,
  );
});
