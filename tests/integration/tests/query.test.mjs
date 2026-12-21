import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { createContext, uniqueName } from "./support/context.mjs";

let ctx;
let base;
let knowledgeSource;
let memorySource;

before(async () => {
  ctx = await createContext({ prefix: "Query" });
  base = `/v3/namespaces/${ctx.namespaceId}/query`;
});

after(() => {
  assert.ok(ctx !== undefined, "context was created");
});

test("built-in sources appear and external sources can be registered", async () => {
  const listed = await ctx.client.get(`${base}/sources`);
  knowledgeSource = listed.items.find((item) => item.source_kind === "internal_knowledge");
  memorySource = listed.items.find((item) => item.source_kind === "internal_memory");
  assert.ok(knowledgeSource, "internal_knowledge source missing");
  assert.ok(memorySource, "internal_memory source missing");
  assert.equal(knowledgeSource.display_name, "Knowledge base");
  assert.equal(memorySource.display_name, "Agent memory");
  assert.equal(knowledgeSource.status, "active");

  const registered = await ctx.client.request(`${base}/sources`, {
    method: "POST",
    body: {
      source_kind: "object_files",
      owner_module: "storage",
      owner_key: uniqueName("integration-source"),
      display_name: "Integration Files",
      capabilities: { paths: ["demo"] },
    },
  });
  assert.equal(registered.status, 201, JSON.stringify(registered.body));
  assert.equal(registered.body.source_kind, "object_files");
  assert.equal(registered.body.owner_module, "storage");
  assert.equal(registered.body.status, "active");

  const afterRegister = await ctx.client.get(`${base}/sources`);
  assert.ok(afterRegister.items.some((item) => item.id === registered.body.id));

  const invalid = await ctx.client.request(`${base}/sources`, {
    method: "POST",
    body: {
      source_kind: "object_files",
      owner_module: "storage",
      owner_key: "bad",
      display_name: "Invalid",
      extra: true,
    },
  });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.code, "invalid_argument");
});

test("run validation, adapter failures and internal_memory execution", async () => {
  const multi = await ctx.client.request(`${base}/run`, {
    method: "POST",
    body: {
      mode: "single",
      targets: [
        { source_id: memorySource.id, query: "a" },
        { source_id: knowledgeSource.id, query: "b" },
      ],
    },
  });
  assert.equal(multi.status, 400);
  assert.equal(multi.body.code, "invalid_argument");
  assert.equal(multi.body.message, "invalid_request");

  const unknownAgent = await ctx.client.request(`${base}/run`, {
    method: "POST",
    body: {
      mode: "single",
      agent_id: "missing-agent",
      targets: [{ source_id: memorySource.id, query: "a" }],
    },
  });
  assert.equal(unknownAgent.status, 404);
  assert.equal(unknownAgent.body.code, "agent_not_active");

  const missingQuery = await ctx.client.request(`${base}/run`, {
    method: "POST",
    body: { mode: "single", targets: [{ source_id: memorySource.id }] },
  });
  assert.equal(missingQuery.status, 200, JSON.stringify(missingQuery.body));
  assert.equal(missingQuery.body.status, "failed");
  assert.equal(missingQuery.body.items[0].status, "failed");
  assert.equal(missingQuery.body.items[0].error_code, "query_required");
  const failedRunId = missingQuery.body.run_id;

  const marker = `federated-memory-${Date.now()}`;
  const memory = await ctx.client.request(
    `/v3/namespaces/${ctx.namespaceId}/memory/items`,
    {
      method: "POST",
      body: {
        scope_type: "namespace",
        memory_type: "semantic",
        content: `The deployment marker is ${marker} for query federation`,
      },
    },
  );
  assert.equal(memory.status, 201, JSON.stringify(memory.body));

  const run = await ctx.client.request(`${base}/run`, {
    method: "POST",
    body: {
      mode: "single",
      targets: [
        {
          source_id: memorySource.id,
          query: marker,
          input: { scopes: ["namespace"], top_k: 5 },
        },
      ],
    },
  });
  assert.equal(run.status, 200, JSON.stringify(run.body));
  assert.equal(run.body.status, "succeeded");
  const item = run.body.items[0];
  assert.equal(item.status, "succeeded");
  assert.ok(item.columns.includes("memory_id"));
  assert.ok(item.columns.includes("content"));
  assert.ok(item.rows.length >= 1);
  assert.ok(item.rows.some((row) => String(row[3]).includes(marker)));

  const badInput = await ctx.client.request(`${base}/run`, {
    method: "POST",
    body: {
      mode: "single",
      targets: [
        {
          source_id: memorySource.id,
          query: marker,
          input: { bogus: true },
        },
      ],
    },
  });
  assert.equal(badInput.status, 200);
  assert.equal(badInput.body.items[0].error_code, "invalid_params");

  const failedSave = await ctx.client.request(`${base}/runs/${failedRunId}/save`, {
    method: "POST",
    body: {
      title: "Failed run",
      columns: ["memory_id"],
      rows: [["x"]],
    },
  });
  assert.equal(failedSave.status, 400);
  assert.equal(failedSave.body.code, "query_run_failed");
  assert.equal(failedSave.body.message, "query_run_failed");

  const saved = await ctx.client.request(`${base}/runs/${run.body.run_id}/save`, {
    method: "POST",
    body: {
      title: uniqueName("Saved memory query"),
      columns: item.columns,
      rows: item.rows,
      sensitivity: "internal",
    },
  });
  assert.equal(saved.status, 201, JSON.stringify(saved.body));
  assert.equal(typeof saved.body.id, "string");
  assert.equal(saved.body.run_id, run.body.run_id);
  assert.equal(saved.body.row_count, item.rows.length);
  assert.equal(typeof saved.body.asset_id, "string");
  assert.equal(typeof saved.body.created_at, "string");

  const assets = await ctx.client.get(
    `/v3/catalog/assets?namespace_id=${ctx.namespaceId}&type=saved_query_result`,
  );
  const asset = assets.items.find((entry) => entry.id === saved.body.asset_id);
  assert.ok(asset, "saved_query_result asset missing");
  assert.equal(asset.retention_class, "saved_query_result");

  const lineage = await ctx.client.get(
    `/v3/catalog/assets/${saved.body.asset_id}/lineage?depth=2`,
  );
  assert.equal(lineage.root_id, saved.body.asset_id);
  assert.ok(lineage.nodes.some((node) => node.id === saved.body.asset_id));
  assert.ok(lineage.edges.some((edge) => edge.relation === "saved_from"));

  const emptySave = await ctx.client.request(`${base}/runs/${run.body.run_id}/save`, {
    method: "POST",
    body: { title: "Empty", columns: ["a"], rows: [] },
  });
  assert.equal(emptySave.status, 400);
  assert.equal(emptySave.body.message, "empty_result");

  const runs = await ctx.client.get(`${base}/runs?limit=10&offset=0`);
  assert.equal(runs.limit, 10);
  assert.equal(runs.offset, 0);
  assert.ok(runs.items.some((entry) => entry.id === run.body.run_id));
  assert.ok(runs.items.some((entry) => entry.id === failedRunId));
  const summary = runs.items.find((entry) => entry.id === run.body.run_id);
  assert.equal(summary.run_kind, "single");
  assert.equal(summary.status, "succeeded");
  assert.equal(summary.source_count, 1);
  assert.equal(typeof summary.row_count, "number");
});
