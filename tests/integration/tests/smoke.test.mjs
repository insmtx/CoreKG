import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { multipart } from "./support/client.mjs";
import { createContext, waitForVersion } from "./support/context.mjs";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures");
const NOTES = readFileSync(join(FIXTURES, "notes.txt"), "utf8");
const MARKER = "smoke-marker-notes";

let ctx;
let documentId;
let passages;

before(async () => {
  ctx = await createContext({ prefix: "Smoke" });
  const uploaded = await ctx.client.post(
    "/v3/documents",
    multipart({ namespace_id: ctx.namespaceId }, { name: "notes.txt", mime: "text/plain", body: NOTES }),
    { raw: true },
  );
  documentId = uploaded.document.id;
  const { version } = await waitForVersion(ctx.client, documentId);
  assert.equal(version.parse_status, "parsed");
  assert.equal(version.index_status, "indexed");
  passages = await ctx.client.get(`/v3/documents/${documentId}/passages`);
});

after(() => {
  assert.ok(ctx !== undefined, "context was created");
});

test("health endpoint and login are usable", async () => {
  const health = await fetch(`${ctx.config.baseUrl}/healthz`);
  assert.equal(health.status, 200);
  assert.equal((await health.text()).trim(), "ok");
  const me = await ctx.client.get("/v3/auth/me");
  assert.equal(typeof me.user?.email, "string");
});

test("uploaded text is parsed into passages", () => {
  assert.ok(passages.items.length > 0, "no passages");
  assert.ok(passages.items.some((item) => item.content.includes(MARKER)));
});

test("retrieval finds the uploaded document and returns evidence", async () => {
  const response = await ctx.client.request("/v3/retrieval/query", {
    method: "POST",
    body: { namespace_ids: [ctx.namespaceId], query: MARKER, include_evidence: true, top_k: 5 },
  });
  const result = ctx.client.expectOk(response, "retrieval");
  assert.equal(response.headers.get("x-trace-id") !== null, true);
  assert.ok(result.items.length > 0, "no retrieval items");
  assert.ok(result.items[0].content.includes(MARKER));
  assert.ok(result.items[0].evidence?.length > 0, "no evidence");
});

test("a non-stream chat answer cites the document", async () => {
  const answer = await ctx.client.post("/v3/chat/completions", {
    messages: [{ role: "user", content: "晨星项目的负责人是谁？" }],
    namespace_ids: [ctx.namespaceId],
  });
  assert.equal(typeof answer.choices?.[0]?.message?.content, "string");
  assert.ok(answer.choices[0].message.content.length > 0, "empty answer");
  assert.ok(answer.references.length > 0, "no citations");
  assert.ok(
    answer.references.some((reference) => reference.document_public_id === documentId),
    "answer does not cite the uploaded document",
  );
});
