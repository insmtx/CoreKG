import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { before } from "node:test";
import { fileURLToPath } from "node:url";
import { HttpError, multipart, poll } from "./support/client.mjs";
import { createContext, uniqueName, waitForVersion } from "./support/context.mjs";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures");
const read = (name) => readFileSync(join(FIXTURES, name));
const text = (name) => readFileSync(join(FIXTURES, name), "utf8");
const mineruEnabled = (process.env.MINERU_ENDPOINT ?? "").trim() !== "";

let ctx;

before(async () => {
  ctx = await createContext({ prefix: "Edge" });
});

async function upload(namespaceId, name, mime, body) {
  return ctx.client.post(
    "/v3/documents",
    multipart({ namespace_id: namespaceId }, { name, mime, body }),
    { raw: true },
  );
}

async function expectStatus(promise, status) {
  try {
    const response = await promise;
    assert.equal(response.status, status);
    return response;
  } catch (error) {
    if (error instanceof HttpError) assert.equal(error.status, status);
    else throw error;
  }
}

test("txt, md, csv and xlsx are accepted and parsed", async () => {
  const namespace = await ctx.createNamespace(uniqueName("Formats"));
  const md = `# Formats\nformat-md-marker\n`;
  const uploadedMd = await upload(namespace.id, "formats.md", "text/markdown", md);
  await waitForVersion(ctx.client, uploadedMd.document.id);

  const uploadedTxt = await upload(namespace.id, "notes.txt", "text/plain", text("notes.txt"));
  await waitForVersion(ctx.client, uploadedTxt.document.id);

  for (const [name, mime] of [
    ["products.csv", "text/csv"],
    ["products.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  ]) {
    const uploaded = await upload(namespace.id, name, mime, read(name));
    await waitForVersion(ctx.client, uploaded.document.id, { indexed: false });
    const sheets = await ctx.client.get(`/v3/excel/sheets?document_id=${uploaded.document.id}`);
    assert.ok(sheets.items.length > 0, `${name} has no sheets`);
    const rows = await ctx.client.get(`/v3/excel/sheets/${sheets.items[0].id}/rows?limit=10`);
    assert.equal(rows.total, 3, `${name} row count`);
    assert.equal(rows.columns.length, 3, `${name} column count`);
  }
});

test("pdf requires MinerU and is skipped without it", async (t) => {
  if (!mineruEnabled) {
    t.skip("MINERU_ENDPOINT is not configured");
    return;
  }
  const namespace = await ctx.createNamespace(uniqueName("Pdf"));
  const uploaded = await upload(namespace.id, "sample.pdf", "application/pdf", read("sample.pdf"));
  const { version } = await waitForVersion(ctx.client, uploaded.document.id);
  assert.equal(version.parse_status, "parsed");
});

test("unsupported binary fails parsing without a 500", async () => {
  const namespace = await ctx.createNamespace(uniqueName("Unsupported"));
  let documentId;
  try {
    const uploaded = await upload(namespace.id, "unsupported.bin", "application/octet-stream", read("unsupported.bin"));
    documentId = uploaded.document.id;
  } catch (error) {
    assert.ok(error instanceof HttpError && error.status >= 400 && error.status < 500, error.message);
    return;
  }
  await poll(
    async () => {
      const detail = await ctx.client.get(`/v3/documents/${documentId}`);
      const status = detail.versions?.[0]?.parse_status;
      assert.notEqual(status, "parsed", "unsupported file was parsed");
      return status === "failed" ? true : undefined;
    },
    { label: "unsupported parse", timeoutMs: 120_000 },
  );
});

test("empty and oversized uploads are rejected", async () => {
  const namespace = await ctx.createNamespace(uniqueName("Limits"));
  try {
    const empty = await upload(namespace.id, "empty.txt", "text/plain", Buffer.alloc(0));
    const detail = await ctx.client.get(`/v3/documents/${empty.document.id}`);
    assert.notEqual(detail.versions?.[0]?.parse_status, "parsed", "empty file was parsed");
  } catch (error) {
    assert.ok(error instanceof HttpError && error.status >= 400 && error.status < 500, error.message);
  }
  await expectStatus(upload(namespace.id, "big.txt", "text/plain", Buffer.alloc(1_048_576 + 1, 0x61)), 413);
});

test("duplicate upload keeps one version; explicit update adds one", async () => {
  const namespace = await ctx.createNamespace(uniqueName("Versions"));
  const body = "# v1\nversion-one-marker\n";
  const first = await upload(namespace.id, "versioned.md", "text/markdown", body);
  await waitForVersion(ctx.client, first.document.id);
  const before = await ctx.client.get(`/v3/documents/${first.document.id}/versions`);
  const duplicate = await upload(namespace.id, "versioned.md", "text/markdown", body);
  assert.equal(duplicate.document.id, first.document.id);
  const afterDuplicate = await ctx.client.get(`/v3/documents/${first.document.id}/versions`);
  assert.equal(afterDuplicate.items.length, before.items.length);

  const second = await ctx.client.post(
    `/v3/documents/${first.document.id}/versions`,
    multipart({}, { name: "versioned.md", mime: "text/markdown", body: "# v2\nversion-two-marker\n" }),
    { raw: true },
  );
  assert.ok(second.version.version_no > before.items[0].version_no);
  const afterUpdate = await ctx.client.get(`/v3/documents/${first.document.id}/versions`);
  assert.equal(afterUpdate.items.length, before.items.length + 1);
  await waitForVersion(ctx.client, first.document.id);

  const oldHits = await ctx.client.post("/v3/retrieval/query", {
    namespace_ids: [namespace.id],
    query: "version-one-marker",
    top_k: 5,
  });
  assert.equal(
    oldHits.items.some((item) => item.content.includes("version-one-marker")),
    false,
    "old version content must not be retrievable",
  );
  const newHits = await ctx.client.post("/v3/retrieval/query", {
    namespace_ids: [namespace.id],
    query: "version-two-marker",
    top_k: 5,
  });
  assert.ok(
    newHits.items.some(
      (item) =>
        item.content.includes("version-two-marker") &&
        item.document_version_public_id === second.version.id,
    ),
    "new version should be retrievable",
  );
});

test("soft delete hides the document from retrieval and purge requires force", async () => {
  const namespace = await ctx.createNamespace(uniqueName("Delete"));
  const marker = `soft-delete-${Date.now()}`;
  const uploaded = await upload(namespace.id, "delete.md", "text/markdown", `# delete\n${marker}\n`);
  await waitForVersion(ctx.client, uploaded.document.id);

  await ctx.client.request(`/v3/documents/${uploaded.document.id}`, { method: "DELETE" });
  await expectStatus(ctx.client.get(`/v3/documents/${uploaded.document.id}`), 404);
  const retrieval = await ctx.client.post("/v3/retrieval/query", {
    namespace_ids: [namespace.id],
    query: marker,
    top_k: 5,
  });
  assert.equal(retrieval.items.some((item) => item.content.includes(marker)), false);

  await expectStatus(
    ctx.client.request(`/v3/documents/${uploaded.document.id}/purge`, { method: "POST", body: {} }),
    409,
  );
  const purge = await ctx.client.request(`/v3/documents/${uploaded.document.id}/purge`, {
    method: "POST",
    body: { force: true, reason: "integration test" },
  });
  assert.equal(purge.status, 204);
});

test("unauthenticated, bad token and unknown resources are rejected", async () => {
  const anonymous = await fetch(`${ctx.config.baseUrl}/v3/namespaces`);
  assert.equal(anonymous.status, 401);
  await expectStatus(ctx.client.get("/v3/namespaces", { token: "not-a-token" }), 401);
  await expectStatus(ctx.client.get(`/v3/documents/${uniqueName("missing")}`), 404);
  await expectStatus(ctx.client.get(`/v3/graphs/${uniqueName("missing")}`), 404);
  await expectStatus(ctx.client.get(`/v3/extractions/${uniqueName("missing")}`), 404);
});

test("model provider validation rejects unsafe and foreign hosts", async () => {
  await expectStatus(
    ctx.client.post("/v3/models/providers", {
      type: "openai_compatible",
      name: "bad-scheme",
      base_url: "file:///etc/passwd",
      api_key: "x",
    }),
    400,
  );
  await expectStatus(
    ctx.client.post("/v3/models/providers", {
      type: "openai_compatible",
      name: "not-allowlisted",
      base_url: "http://evil.example.com/v1",
      api_key: "x",
    }),
    400,
  );
  await expectStatus(ctx.client.post("/v3/embeddings", { input: ["x"], dimensions: 768 }), 400);
});

test("api key is rate limited with Retry-After", async () => {
  const created = await ctx.client.post("/v3/api-keys", { name: uniqueName("rate") });
  const key = created.api_key;
  let limited;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const response = await ctx.client.request("/v3/namespaces", { token: key });
    if (response.status === 429) {
      limited = response;
      break;
    }
    assert.ok(response.status >= 200 && response.status < 300, `unexpected ${response.status}`);
  }
  assert.ok(limited !== undefined, "fourth request was not rate limited");
  assert.equal(typeof limited.headers.get("retry-after"), "string");

  await ctx.client.del(`/v3/api-keys/${created.id}`);
  await expectStatus(ctx.client.get("/v3/namespaces", { token: key }), 401);
});

test("invalid query parameters are client errors", async () => {
  await expectStatus(ctx.client.post("/v3/retrieval/query", { namespace_ids: [ctx.namespaceId], query: "" }), 400);
  await expectStatus(ctx.client.get("/v3/documents?namespace_id="), 400);
  await expectStatus(ctx.client.get(`/v3/extractions/${uniqueName("missing")}/candidates`), 404);
});
