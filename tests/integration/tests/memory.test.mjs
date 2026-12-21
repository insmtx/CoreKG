import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { createContext } from "./support/context.mjs";

let ctx;
let base;

before(async () => {
  ctx = await createContext({ prefix: "Memory" });
  base = `/v3/namespaces/${ctx.namespaceId}/memory`;
});

after(() => {
  assert.ok(ctx !== undefined, "context was created");
});

test("user memory write, list, recall, correct, export and forget", async () => {
  const content = `User prefers dark mode in all editors ${Date.now()}`;
  const created = await ctx.client.request(`${base}/items`, {
    method: "POST",
    body: { scope_type: "user", memory_type: "semantic", content },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.scope_type, "user");
  assert.equal(created.body.memory_type, "semantic");
  assert.equal(created.body.content, content);
  assert.equal(created.body.status, "active");
  const itemId = created.body.id;

  const listed = await ctx.client.get(`${base}/items?scope_type=user&limit=10`);
  assert.ok(Array.isArray(listed));
  assert.ok(listed.some((item) => item.id === itemId));

  const recalled = await ctx.client.post(`${base}/recall`, {
    query: "dark mode editors",
    top_k: 10,
  });
  assert.equal(typeof recalled.vector_used, "boolean");
  assert.ok(Array.isArray(recalled.degraded));
  assert.ok(recalled.items.some((entry) => entry.item.id === itemId));
  assert.equal(typeof recalled.items[0].score, "number");

  const emptyPatch = await ctx.client.request(`${base}/items/${itemId}`, {
    method: "PATCH",
    body: {},
  });
  assert.equal(emptyPatch.status, 400);
  assert.equal(emptyPatch.body.code, "invalid_argument");

  const correctedContent = `User prefers light mode in all editors ${Date.now()}`;
  const corrected = await ctx.client.patch(`${base}/items/${itemId}`, {
    content: correctedContent,
  });
  assert.equal(corrected.id, itemId);
  assert.equal(corrected.content, correctedContent);

  const exported = await ctx.client.get(`${base}/export?scope_type=user`);
  assert.equal(typeof exported.exported_at, "string");
  assert.ok(exported.items.some((item) => item.id === itemId));

  const removed = await ctx.client.request(`${base}/items/${itemId}`, { method: "DELETE" });
  assert.equal(removed.status, 204);

  const removedAgain = await ctx.client.request(`${base}/items/${itemId}`, { method: "DELETE" });
  assert.equal(removedAgain.status, 404);
});

test("low-confidence writes are skipped with a marker", async () => {
  const skipped = await ctx.client.request(`${base}/items`, {
    method: "POST",
    body: {
      scope_type: "user",
      memory_type: "semantic",
      content: "low confidence note",
      confidence: 0.1,
    },
  });
  assert.equal(skipped.status, 200, JSON.stringify(skipped.body));
  assert.deepEqual(skipped.body, { skipped: "low_confidence" });
});

test("namespace memory registers a memory_space catalog asset", async () => {
  const written = await ctx.client.request(`${base}/items`, {
    method: "POST",
    body: {
      scope_type: "namespace",
      memory_type: "summary",
      content: `Shared namespace memory ${Date.now()}`,
      sensitivity: "internal",
    },
  });
  assert.equal(written.status, 201, JSON.stringify(written.body));
  assert.equal(written.body.scope_type, "namespace");

  const assets = await ctx.client.get(
    `/v3/catalog/assets?namespace_id=${ctx.namespaceId}&type=memory_space`,
  );
  const asset = assets.items.find(
    (item) => item.owner_module === "memory" && item.owner_key === ctx.namespaceId,
  );
  assert.ok(asset, "memory_space asset missing");
  assert.equal(asset.display_name, `Memory space ${ctx.namespaceId}`);
  assert.equal(asset.retention_class, "memory_shared");
  assert.equal(asset.status, "active");
});

test("memory scope and agent errors are enforced", async () => {
  const agentRequired = await ctx.client.request(`${base}/items`, {
    method: "POST",
    body: { scope_type: "user_agent", memory_type: "episodic", content: "needs agent" },
  });
  assert.equal(agentRequired.status, 403);
  assert.equal(agentRequired.body.code, "permission_denied");
  assert.equal(agentRequired.body.message, "agent_context_required");

  const agentScope = await ctx.client.request(`${base}/items`, {
    method: "POST",
    body: { scope_type: "agent", memory_type: "procedural", content: "needs agent" },
  });
  assert.equal(agentScope.status, 403);
  assert.equal(agentScope.body.code, "permission_denied");
  assert.equal(agentScope.body.message, "agent_context_required");

  const unknownAgent = await ctx.client.request(`${base}/recall`, {
    method: "POST",
    body: { query: "anything", agent_id: "missing-agent-id" },
  });
  assert.equal(unknownAgent.status, 403);
  assert.equal(unknownAgent.body.code, "permission_denied");
  assert.equal(unknownAgent.body.message, "agent_not_active");

  const badLimit = await ctx.client.request(`${base}/items?limit=201`, { method: "GET" });
  assert.equal(badLimit.status, 400);
  assert.equal(badLimit.body.code, "invalid_argument");
});
