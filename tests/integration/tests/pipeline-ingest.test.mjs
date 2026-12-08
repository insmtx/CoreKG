import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { multipart, poll } from "./support/client.mjs";
import { createContext, uniqueName, waitForVersion } from "./support/context.mjs";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures");
const NOTES = readFileSync(join(FIXTURES, "notes.txt"), "utf8");
const MARKER = "smoke-marker-notes";
const ENABLED = ["true", "1"].includes((process.env.PIPELINE_ENABLED ?? "").trim());

// shortcut: there is no pipeline-runs/step query endpoint yet, so this asserts the
// observable effect (parsed + indexed + retrievable) instead of parser→index→publisher
// step order. Tighten to step-order assertions once a run query API exists.
let ctx;
let profileId;
let documentId;
let passages;

before(async () => {
  if (!ENABLED) return;
  ctx = await createContext({ prefix: "Pipeline" });
  const profile = await ctx.client.post(`/v3/spaces/${ctx.spaceId}/profiles`, {
    name: uniqueName("Pipeline text"),
    content_kind: "text",
    stages: [
      { kind: "parser", plugin: "parser-router@1.0.0", config: { chain: ["mineru", "plaintext"] } },
      { kind: "index", plugin: "passage.index@1.0.0" },
      { kind: "publisher", plugin: "document.publish@1.0.0" },
    ],
  });
  profileId = profile.id;
  await ctx.client.post(`/v3/spaces/${ctx.spaceId}/profiles/${profileId}/activate`, {});
  const uploaded = await ctx.client.post(
    "/v3/documents",
    multipart({ space_id: ctx.spaceId }, { name: "notes.txt", mime: "text/plain", body: NOTES }),
    { raw: true },
  );
  documentId = uploaded.document.id;
  const { version } = await waitForVersion(ctx.client, documentId);
  assert.equal(version.parse_status, "parsed");
  assert.equal(version.index_status, "indexed");
  // `current_version_id` is the numeric DB pointer while `version.id` is a public
  // string, so a fresh upload is published once the pointer is set.
  await poll(
    async () => {
      const detail = await ctx.client.get(`/v3/documents/${documentId}`);
      return detail.document?.current_version_id != null ? true : undefined;
    },
    { label: `document ${documentId} current`, timeoutMs: 120_000 },
  );
  passages = await ctx.client.get(`/v3/documents/${documentId}/passages`);
});

after(() => {
  if (!ENABLED) return;
  assert.ok(ctx !== undefined, "context was created");
});

test("activated text profile is the effective one", { skip: !ENABLED }, async () => {
  const effective = await ctx.client.get(
    `/v3/spaces/${ctx.spaceId}/profiles/effective?contentKind=text`,
  );
  assert.equal(effective?.id, profileId);
  assert.equal(effective?.content_kind, "text");
});

test("pipeline ingest produces passages", { skip: !ENABLED }, () => {
  assert.ok(passages.items.length > 0, "no passages");
  assert.ok(passages.items.some((item) => item.content.includes(MARKER)));
});

test("retrieval finds the pipeline-ingested document", { skip: !ENABLED }, async () => {
  const response = await ctx.client.request("/v3/retrieval/query", {
    method: "POST",
    body: { space_public_ids: [ctx.spaceId], query: MARKER, include_evidence: true, top_k: 5 },
  });
  const result = ctx.client.expectOk(response, "retrieval");
  assert.ok(result.items.length > 0, "no retrieval items");
  assert.ok(result.items[0].content.includes(MARKER));
});
