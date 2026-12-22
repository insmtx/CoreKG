import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { multipart } from "./support/client.mjs";
import { createContext, uniqueName, waitForVersion } from "./support/context.mjs";

const PLUGIN_KEY = "document.tags";

let ctx;
let pluginsBase;
let runtimeBase;

before(async () => {
  ctx = await createContext({ prefix: "PluginRuntime" });
  pluginsBase = `/v3/namespaces/${ctx.namespaceId}/plugins`;
  runtimeBase = `/v3/plugin-runtime/v1/namespaces/${ctx.namespaceId}`;
});

after(() => {
  assert.ok(ctx !== undefined, "context was created");
});

async function issueToken(scopes, extra = {}) {
  return ctx.client.post(`${pluginsBase}/${PLUGIN_KEY}/tokens`, { scopes, ...extra });
}

test("namespace plugin list reports catalog entries and update validates body", async () => {
  const listed = await ctx.client.get(pluginsBase);
  assert.ok(Array.isArray(listed.items));
  const tags = listed.items.find((item) => item.key === PLUGIN_KEY);
  assert.ok(tags, "document.tags plugin missing");
  assert.equal(tags.enabled, true);
  assert.equal(typeof tags.version, "string");
  const sourceFile = listed.items.find((item) => item.key === "source.file");
  assert.ok(sourceFile, "source.file plugin missing");
  assert.deepEqual(sourceFile.ui, { entry: "docs" });

  const empty = await ctx.client.request(`${pluginsBase}/${PLUGIN_KEY}`, {
    method: "PUT",
    body: {},
  });
  assert.equal(empty.status, 400);
  assert.equal(empty.body.code, "invalid_argument");
  assert.equal(empty.body.message, "invalid_request");

  const unknown = await ctx.client.request(`${pluginsBase}/missing.plugin`, {
    method: "PUT",
    body: { enabled: false },
  });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.code, "not_found");
  assert.equal(unknown.body.message, "plugin_not_found");

  const disabled = await ctx.client.put(`${pluginsBase}/${PLUGIN_KEY}`, { enabled: false });
  assert.equal(disabled.key, PLUGIN_KEY);
  assert.equal(disabled.enabled, false);
  const reenabled = await ctx.client.put(`${pluginsBase}/${PLUGIN_KEY}`, { enabled: true });
  assert.equal(reenabled.enabled, true);
});

test("service registration validates endpoint and persists public record", async () => {
  const privateUrl = await ctx.client.request(`${pluginsBase}/${PLUGIN_KEY}/service`, {
    method: "POST",
    body: { endpoint: "http://127.0.0.1:9/hook", plugin_version: "1.0.0" },
  });
  assert.equal(privateUrl.status, 400);
  assert.equal(privateUrl.body.code, "invalid_argument");
  assert.equal(privateUrl.body.message, "invalid_url");

  const strict = await ctx.client.request(`${pluginsBase}/${PLUGIN_KEY}/service`, {
    method: "POST",
    body: { endpoint: "https://example.com/hook", plugin_version: "1.0.0", extra: true },
  });
  assert.equal(strict.status, 400);
  assert.equal(strict.body.message, "invalid_request");

  const registered = await ctx.client.request(`${pluginsBase}/${PLUGIN_KEY}/service`, {
    method: "POST",
    body: {
      endpoint: "https://example.com/hook",
      plugin_version: "1.0.0",
      capabilities: {},
    },
  });
  assert.equal(registered.status, 200, JSON.stringify(registered.body));
  assert.equal(typeof registered.body.id, "string");
  assert.equal(registered.body.plugin_key, PLUGIN_KEY);
  assert.equal(registered.body.plugin_version, "1.0.0");
  assert.equal(registered.body.endpoint, "https://example.com/hook");
  assert.equal(registered.body.status, "active");
});

test("runtime token issue, rotation and revocation", async () => {
  const noService = await ctx.createNamespace(uniqueName("NoPluginService"));
  const missingService = await ctx.client.request(
    `/v3/namespaces/${noService.id}/plugins/${PLUGIN_KEY}/tokens`,
    { method: "POST", body: { scopes: ["storage:read"] } },
  );
  assert.equal(missingService.status, 404);
  assert.equal(missingService.body.code, "not_found");
  assert.equal(missingService.body.message, "plugin_service_not_found");

  const badScope = await ctx.client.request(`${pluginsBase}/${PLUGIN_KEY}/tokens`, {
    method: "POST",
    body: { scopes: ["bogus"] },
  });
  assert.equal(badScope.status, 400);
  assert.equal(badScope.body.message, "invalid_request");

  const duplicateScopes = await ctx.client.request(`${pluginsBase}/${PLUGIN_KEY}/tokens`, {
    method: "POST",
    body: { scopes: ["storage:read", "storage:read"] },
  });
  assert.equal(duplicateScopes.status, 400);
  assert.equal(duplicateScopes.body.message, "invalid_request");

  const first = await issueToken(["storage:read"], { expires_in_days: 1 });
  assert.ok(first.token.startsWith("ckp_"));
  assert.equal(typeof first.token_id, "string");
  assert.ok(!Number.isNaN(Date.parse(first.expires_at)));
  assert.deepEqual(first.scopes, ["storage:read"]);

  const rotated = await issueToken(["storage:read", "storage:write"], { rotate: true });
  assert.ok(rotated.token.startsWith("ckp_"));

  const oldToken = await ctx.client.request(`${runtimeBase}/files`, {
    method: "GET",
    token: first.token,
  });
  assert.equal(oldToken.status, 401);
  assert.equal(oldToken.body.code, "invalid_plugin_token");

  const current = await ctx.client.request(`${runtimeBase}/files`, {
    method: "GET",
    token: rotated.token,
  });
  assert.equal(current.status, 200);

  const revoked = await ctx.client.del(
    `${pluginsBase}/${PLUGIN_KEY}/tokens/${rotated.token_id}`,
  );
  assert.equal(revoked.token_id, rotated.token_id);
  assert.equal(revoked.revoked, true);

  const afterRevoke = await ctx.client.request(`${runtimeBase}/files`, {
    method: "GET",
    token: rotated.token,
  });
  assert.equal(afterRevoke.status, 401);
  assert.equal(afterRevoke.body.code, "invalid_plugin_token");
});

test("runtime authentication rejects missing, malformed, mismatched and under-scoped tokens", async () => {
  const missing = await ctx.client.request(`${runtimeBase}/files`, {
    method: "GET",
    token: null,
  });
  assert.equal(missing.status, 401);
  assert.equal(missing.body.code, "unauthenticated");

  const badScheme = await ctx.client.request(`${runtimeBase}/files`, {
    method: "GET",
    token: null,
    headers: { authorization: "Basic abc" },
  });
  assert.equal(badScheme.status, 401);
  assert.equal(badScheme.body.code, "unauthenticated");

  const badToken = await ctx.client.request(`${runtimeBase}/files`, {
    method: "GET",
    token: "not-a-plugin-token",
  });
  assert.equal(badToken.status, 401);
  assert.equal(badToken.body.code, "invalid_plugin_token");

  const readOnly = await issueToken(["storage:read"]);
  const other = await ctx.createNamespace(uniqueName("OtherNamespace"));
  const mismatch = await ctx.client.request(
    `/v3/plugin-runtime/v1/namespaces/${other.id}/files`,
    { method: "GET", token: readOnly.token },
  );
  assert.equal(mismatch.status, 403);
  assert.equal(mismatch.body.code, "namespace_mismatch");

  const writeDenied = await ctx.client.request(`${runtimeBase}/collections`, {
    method: "POST",
    body: { name: "denied", indexed_fields: ["a"] },
    token: readOnly.token,
  });
  assert.equal(writeDenied.status, 403);
  assert.equal(writeDenied.body.code, "plugin_scope_denied");
});

test("source.file toggle gates document uploads while existing documents stay readable", async () => {
  const upload = (name, body) =>
    ctx.client.post(
      "/v3/documents",
      multipart(
        { namespace_id: ctx.namespaceId },
        { name, mime: "text/plain", body },
      ),
      { raw: true },
    );
  const existing = await upload("existing.txt", "source-file-plugin-existing-marker");
  await waitForVersion(ctx.client, existing.document.id);
  const sourceFileBase = `${pluginsBase}/source.file`;

  await ctx.client.put(sourceFileBase, { enabled: false });
  try {
    const blocked = await ctx.client.request("/v3/documents", {
      method: "POST",
      body: multipart(
        { namespace_id: ctx.namespaceId },
        { name: "blocked.txt", mime: "text/plain", body: "blocked marker" },
      ),
      raw: true,
    });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, "plugin_disabled");
    assert.equal(blocked.body.message, "plugin_disabled:source.file");

    const readable = await ctx.client.get(`/v3/documents/${existing.document.id}`);
    assert.equal(readable.document.id, existing.document.id);
    const passages = await ctx.client.get(
      `/v3/documents/${existing.document.id}/passages`,
    );
    assert.ok(passages.items.length > 0, "existing passages should stay readable");
  } finally {
    await ctx.client.put(sourceFileBase, { enabled: true });
  }

  const restored = await upload("restored.txt", "source-file-plugin-restored-marker");
  assert.equal(typeof restored.document.id, "string");
});

test("disabling a plugin blocks runtime access and writes, but keeps reads", async () => {
  const token = await issueToken(["storage:read", "storage:write"]);
  try {
    await ctx.client.put(`${pluginsBase}/${PLUGIN_KEY}`, { enabled: false });

    const runtimeDenied = await ctx.client.request(`${runtimeBase}/files`, {
      method: "GET",
      token: token.token,
    });
    assert.equal(runtimeDenied.status, 403);
    assert.equal(runtimeDenied.body.code, "plugin_disabled");

    const serviceDenied = await ctx.client.request(`${pluginsBase}/${PLUGIN_KEY}/service`, {
      method: "POST",
      body: { endpoint: "https://example.com/hook", plugin_version: "1.0.0" },
    });
    assert.equal(serviceDenied.status, 409);
    assert.equal(serviceDenied.body.code, "plugin_disabled");
    assert.equal(serviceDenied.body.message, `plugin_disabled:${PLUGIN_KEY}`);

    const readAllowed = await ctx.client.get(
      `/v3/tag-groups?namespace_id=${ctx.namespaceId}`,
    );
    assert.ok(Array.isArray(readAllowed.items));
  } finally {
    await ctx.client.put(`${pluginsBase}/${PLUGIN_KEY}`, { enabled: true });
  }

  const restored = await ctx.client.request(`${runtimeBase}/files`, {
    method: "GET",
    token: token.token,
  });
  assert.equal(restored.status, 200);
});

test("runtime files upload, list, range download and delete", async () => {
  const token = await issueToken(["storage:read", "storage:write"]);
  const content = "plugin-runtime-payload-0123456789";

  const uploaded = await ctx.client.request(
    `${runtimeBase}/files?purpose=integration&media_kind=text&sensitivity=internal`,
    {
      method: "POST",
      body: multipart({}, { name: "runtime.txt", mime: "text/plain", body: content }),
      raw: true,
      token: token.token,
    },
  );
  assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body));
  const file = uploaded.body;
  assert.equal(typeof file.id, "string");
  assert.equal(file.filename, "runtime.txt");
  assert.equal(file.mime_type, "text/plain");
  assert.equal(file.media_kind, "text");
  assert.equal(file.size_bytes, Buffer.byteLength(content));
  assert.equal(file.status, "active");
  assert.equal("storage_uri" in file, false);

  const listed = await ctx.client.request(`${runtimeBase}/files?limit=10&offset=0`, {
    method: "GET",
    token: token.token,
  });
  assert.equal(listed.status, 200);
  assert.equal(listed.body.limit, 10);
  assert.equal(listed.body.offset, 0);
  assert.ok(listed.body.items.some((item) => item.id === file.id));

  const downloaded = await ctx.client.request(`${runtimeBase}/files/${file.id}/download`, {
    method: "GET",
    token: token.token,
  });
  assert.equal(downloaded.status, 200);
  assert.equal(downloaded.body, content);

  const range = await ctx.client.request(`${runtimeBase}/files/${file.id}/download`, {
    method: "GET",
    headers: { range: "bytes=0-5" },
    token: token.token,
  });
  assert.equal(range.status, 206);
  assert.equal(range.body, content.slice(0, 6));
  assert.equal(
    range.headers.get("content-range"),
    `bytes 0-5/${Buffer.byteLength(content)}`,
  );

  const removed = await ctx.client.request(`${runtimeBase}/files/${file.id}`, {
    method: "DELETE",
    token: token.token,
  });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.id, file.id);
  assert.equal(removed.body.deleted, true);

  const gone = await ctx.client.request(`${runtimeBase}/files/${file.id}/download`, {
    method: "GET",
    token: token.token,
  });
  assert.equal(gone.status, 404);
  assert.ok(["storage_file_not_found", "not_found"].includes(gone.body.code));
});

test("runtime collections and records enforce quotas and declared fields", async () => {
  const token = await issueToken(["storage:read", "storage:write"]);
  const request = (path, options) =>
    ctx.client.request(`${runtimeBase}${path}`, { token: token.token, ...options });

  const overQuota = await request("/collections", {
    method: "POST",
    body: { name: "tooBig", indexed_fields: ["name"], quota_records: 10001 },
  });
  assert.equal(overQuota.status, 400);
  assert.equal(overQuota.body.code, "invalid_argument");
  assert.equal(overQuota.body.message, "collection quota exceeds plugin quota");

  const invalidName = await request("/collections", {
    method: "POST",
    body: { name: "1bad", indexed_fields: ["name"] },
  });
  assert.equal(invalidName.status, 400);
  assert.equal(invalidName.body.message, "invalid_request");

  const name = uniqueName("Items").replace(/[^A-Za-z0-9_-]/g, "_");
  const created = await request("/collections", {
    method: "POST",
    body: { name, indexed_fields: ["name", "score"], quota_records: 1 },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.name, name);
  assert.equal(created.body.quota_records, 1);
  assert.ok(created.body.quota_bytes > 0);
  const collectionId = created.body.id;

  const duplicate = await request("/collections", {
    method: "POST",
    body: { name, indexed_fields: ["name"] },
  });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.code, "plugin_collection_exists");

  const listed = await request("/collections", { method: "GET" });
  assert.equal(listed.status, 200);
  assert.ok(listed.body.items.some((item) => item.id === collectionId));

  const undeclared = await request(`/collections/${collectionId}/records`, {
    method: "POST",
    body: { data: { name: "alpha", bogus: 1 } },
  });
  assert.equal(undeclared.status, 400);
  assert.equal(undeclared.body.code, "undeclared_field");
  assert.equal(undeclared.body.message, "undeclared_field:bogus");

  const oversized = await request(`/collections/${collectionId}/records`, {
    method: "POST",
    body: { data: { name: "x".repeat(70_000) } },
  });
  assert.equal(oversized.status, 413);
  assert.equal(oversized.body.code, "plugin_quota_exceeded");

  const record = await request(`/collections/${collectionId}/records`, {
    method: "POST",
    body: { data: { name: "alpha", score: 1 } },
  });
  assert.equal(record.status, 201, JSON.stringify(record.body));
  assert.equal(record.body.collection_id, collectionId);
  assert.equal(record.body.data.name, "alpha");
  const recordId = record.body.id;

  const second = await request(`/collections/${collectionId}/records`, {
    method: "POST",
    body: { data: { name: "beta", score: 2 } },
  });
  assert.equal(second.status, 409);
  assert.equal(second.body.code, "plugin_quota_exceeded");

  const updated = await request(`/collections/${collectionId}/records/${recordId}`, {
    method: "PUT",
    body: { data: { name: "alpha-2", score: 3 } },
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.data.name, "alpha-2");

  const queried = await request(`/collections/${collectionId}/records/query`, {
    method: "POST",
    body: {
      where: [{ field: "name", op: "eq", value: "alpha-2" }],
      limit: 10,
      offset: 0,
    },
  });
  assert.equal(queried.status, 200);
  assert.equal(queried.body.limit, 10);
  assert.equal(queried.body.offset, 0);
  assert.equal(queried.body.next_offset, null);
  assert.equal(queried.body.items.length, 1);
  assert.equal(queried.body.items[0].id, recordId);

  const badQuery = await request(`/collections/${collectionId}/records/query`, {
    method: "POST",
    body: { where: [{ field: "missing", op: "eq", value: 1 }] },
  });
  assert.equal(badQuery.status, 400);
  assert.equal(badQuery.body.code, "invalid_argument");

  const removedRecord = await request(`/collections/${collectionId}/records/${recordId}`, {
    method: "DELETE",
  });
  assert.equal(removedRecord.status, 200);
  assert.equal(removedRecord.body.id, recordId);
  assert.equal(removedRecord.body.deleted, true);

  const removedCollection = await request(`/collections/${collectionId}`, {
    method: "DELETE",
  });
  assert.equal(removedCollection.status, 200);
  assert.equal(removedCollection.body.id, collectionId);
  assert.equal(removedCollection.body.deleted, true);
});

test("runtime query-sources declare, list and remove capabilities by scope", async () => {
  const readOnly = await issueToken(["storage:read"]);
  const registerOnly = await issueToken(["query:register"]);
  const reader = await issueToken(["storage:read"]);
  const request = (token, path, options) =>
    ctx.client.request(`${runtimeBase}${path}`, { token: token.token, ...options });

  const mismatch = await request(registerOnly, "/query-sources/orders", {
    method: "PUT",
    body: { name: "other", input_schema: { type: "object" } },
  });
  assert.equal(mismatch.status, 400);
  assert.equal(mismatch.body.code, "invalid_argument");
  assert.equal(mismatch.body.message, "query_source_name_mismatch");

  const strict = await request(registerOnly, "/query-sources/orders", {
    method: "PUT",
    body: { name: "orders", input_schema: { type: "object" }, extra: true },
  });
  assert.equal(strict.status, 400);
  assert.equal(strict.body.message, "invalid_request");

  const noRegister = await request(readOnly, "/query-sources/orders", {
    method: "PUT",
    body: { name: "orders", input_schema: { type: "object" } },
  });
  assert.equal(noRegister.status, 403);
  assert.equal(noRegister.body.code, "plugin_scope_denied");

  const declared = await request(registerOnly, "/query-sources/orders", {
    method: "PUT",
    body: {
      name: "orders",
      description: "Orders lookup",
      input_schema: { type: "object", properties: {} },
      limits: { max_rows: 100 },
    },
  });
  assert.equal(declared.status, 200, JSON.stringify(declared.body));
  assert.equal(declared.body.name, "orders");
  assert.equal(declared.body.limits.max_rows, 100);

  const noRead = await request(registerOnly, "/query-sources", { method: "GET" });
  assert.equal(noRead.status, 403);
  assert.equal(noRead.body.code, "plugin_scope_denied");

  const listed = await request(reader, "/query-sources", { method: "GET" });
  assert.equal(listed.status, 200);
  assert.ok(listed.body.items.some((item) => item.name === "orders"));

  const removeDenied = await request(readOnly, "/query-sources/orders", { method: "DELETE" });
  assert.equal(removeDenied.status, 403);
  assert.equal(removeDenied.body.code, "plugin_scope_denied");

  const removed = await request(registerOnly, "/query-sources/orders", { method: "DELETE" });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.removed, true);

  const afterRemove = await request(reader, "/query-sources", { method: "GET" });
  assert.equal(afterRemove.body.items.some((item) => item.name === "orders"), false);

  const missing = await request(registerOnly, "/query-sources/orders", { method: "DELETE" });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.code, "query_source_not_found");
});
