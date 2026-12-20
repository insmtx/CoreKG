import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { multipart } from "./support/client.mjs";
import { createContext, uniqueName } from "./support/context.mjs";

let ctx;
let fileId;
let bundleId;

before(async () => {
  ctx = await createContext({ prefix: "Storage" });
});

after(() => {
  assert.ok(ctx !== undefined, "context was created");
});

const FILE_CONTENT = "storage-range-payload-0123456789";

test("file upload, list, range download, derivative and delete", async () => {
  const uploaded = await ctx.client.request(
    `/v3/namespaces/${ctx.namespaceId}/files?purpose=integration&media_kind=text&sensitivity=internal`,
    {
      method: "POST",
      body: multipart({}, { name: "payload.txt", mime: "text/plain", body: FILE_CONTENT }),
      raw: true,
    },
  );
  assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body));
  const file = uploaded.body;
  assert.equal(typeof file.id, "string");
  assert.equal(file.filename, "payload.txt");
  assert.equal(file.mime_type, "text/plain");
  assert.equal(file.media_kind, "text");
  assert.equal(file.size_bytes, Buffer.byteLength(FILE_CONTENT));
  assert.equal(file.sensitivity, "internal");
  assert.equal(file.status, "active");
  assert.equal("storage_uri" in file, false);
  fileId = file.id;

  const listed = await ctx.client.get(`/v3/namespaces/${ctx.namespaceId}/files`);
  assert.ok(listed.items.some((item) => item.id === fileId));
  assert.ok(listed.items.every((item) => !("storage_uri" in item)));
  assert.equal(typeof listed.limit, "number");
  assert.equal(typeof listed.offset, "number");

  const full = await ctx.client.request(`/v3/namespaces/${ctx.namespaceId}/files/${fileId}/download`, {
    method: "GET",
  });
  assert.equal(full.status, 200);
  assert.equal(full.body, FILE_CONTENT);

  const range = await ctx.client.request(`/v3/namespaces/${ctx.namespaceId}/files/${fileId}/download`, {
    method: "GET",
    headers: { range: "bytes=0-6" },
  });
  assert.equal(range.status, 206);
  assert.equal(range.body, FILE_CONTENT.slice(0, 7));
  assert.equal(
    range.headers.get("content-range"),
    `bytes 0-6/${Buffer.byteLength(FILE_CONTENT)}`,
  );

  const invalidRange = await ctx.client.request(
    `/v3/namespaces/${ctx.namespaceId}/files/${fileId}/download`,
    { method: "GET", headers: { range: "bytes=abc" } },
  );
  assert.equal(invalidRange.status, 400);
  assert.equal(invalidRange.body.code, "invalid_argument");
  assert.equal(invalidRange.body.message, "invalid_range");

  const unsatisfiable = await ctx.client.request(
    `/v3/namespaces/${ctx.namespaceId}/files/${fileId}/download`,
    { method: "GET", headers: { range: "bytes=999-1000" } },
  );
  assert.equal(unsatisfiable.status, 416);
  assert.equal(unsatisfiable.body.code, "range_not_satisfiable");
  assert.equal(
    unsatisfiable.headers.get("content-range"),
    `bytes */${Buffer.byteLength(FILE_CONTENT)}`,
  );

  const derivativeBody = "thumb-bytes";
  const derivative = await ctx.client.request(
    `/v3/namespaces/${ctx.namespaceId}/files/${fileId}/derivatives?derivative_kind=thumbnail&mime_type=image/png`,
    {
      method: "POST",
      body: multipart({}, { name: "thumb.png", mime: "image/png", body: derivativeBody }),
      raw: true,
    },
  );
  assert.equal(derivative.status, 201, JSON.stringify(derivative.body));
  assert.equal(derivative.body.file_id, fileId);
  assert.equal(derivative.body.derivative_kind, "thumbnail");
  assert.equal(derivative.body.mime_type, "image/png");
  assert.equal(derivative.body.size_bytes, derivativeBody.length);
  assert.equal(derivative.body.status, "active");

  const derivatives = await ctx.client.get(
    `/v3/namespaces/${ctx.namespaceId}/files/${fileId}/derivatives`,
  );
  assert.ok(derivatives.items.some((item) => item.id === derivative.body.id));

  const badDerivative = await ctx.client.request(
    `/v3/namespaces/${ctx.namespaceId}/files/${fileId}/derivatives?derivative_kind=bogus`,
    {
      method: "POST",
      body: multipart({}, { name: "thumb.png", mime: "image/png", body: derivativeBody }),
      raw: true,
    },
  );
  assert.equal(badDerivative.status, 400);
  assert.equal(badDerivative.body.message, "invalid_derivative_kind");
});

test("file bundles appear in catalog with detail and lineage", async () => {
  const created = await ctx.client.request(`/v3/namespaces/${ctx.namespaceId}/file-bundles`, {
    method: "POST",
    body: { display_name: uniqueName("Bundle"), file_public_ids: [fileId] },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.asset_type, "file_bundle");
  assert.equal(created.body.status, "active");
  assert.equal("storage_uri" in created.body, false);
  bundleId = created.body.id;

  const listed = await ctx.client.get(
    `/v3/catalog/assets?namespace_id=${ctx.namespaceId}&type=file_bundle`,
  );
  assert.ok(listed.items.some((item) => item.id === bundleId));

  const detail = await ctx.client.get(`/v3/catalog/assets/${bundleId}`);
  assert.equal(detail.id, bundleId);
  assert.equal(detail.owner_module, "storage");

  const lineage = await ctx.client.get(`/v3/catalog/assets/${bundleId}/lineage?depth=2`);
  assert.equal(lineage.root_id, bundleId);
  assert.ok(lineage.nodes.some((node) => node.id === bundleId));
  assert.ok(Array.isArray(lineage.edges));

  const badDepth = await ctx.client.request(`/v3/catalog/assets/${bundleId}/lineage?depth=9`, {
    method: "GET",
  });
  assert.equal(badDepth.status, 400);
  assert.equal(badDepth.body.message, "invalid_request");
});

test("deleting a file hides it from downloads and lists", async () => {
  const removed = await ctx.client.request(`/v3/namespaces/${ctx.namespaceId}/files/${fileId}`, {
    method: "DELETE",
  });
  assert.equal(removed.status, 204);

  const download = await ctx.client.request(
    `/v3/namespaces/${ctx.namespaceId}/files/${fileId}/download`,
    { method: "GET" },
  );
  assert.equal(download.status, 404);
  assert.ok(["storage_file_not_found", "not_found"].includes(download.body.code));

  const listed = await ctx.client.get(`/v3/namespaces/${ctx.namespaceId}/files`);
  assert.equal(listed.items.some((item) => item.id === fileId), false);
});

test("namespace and org retention policies resolve defaults and overrides", async () => {
  const defaults = await ctx.client.get(`/v3/namespaces/${ctx.namespaceId}/retention-policies`);
  assert.equal(defaults.items.length, 13);
  assert.ok(defaults.items.every((item) => typeof item.data_class === "string"));

  const updated = await ctx.client.put(`/v3/namespaces/${ctx.namespaceId}/retention-policies`, {
    data_class: "generic_file",
    retain_days: 30,
    delete_mode: "soft_then_purge",
  });
  assert.equal(updated.data_class, "generic_file");
  assert.equal(updated.retain_days, 30);
  assert.equal(updated.source, "namespace");

  const afterUpdate = await ctx.client.get(`/v3/namespaces/${ctx.namespaceId}/retention-policies`);
  const generic = afterUpdate.items.find((item) => item.data_class === "generic_file");
  assert.equal(generic.retain_days, 30);
  assert.equal(generic.source, "namespace");

  const badPolicy = await ctx.client.request(
    `/v3/namespaces/${ctx.namespaceId}/retention-policies`,
    {
      method: "PUT",
      body: { data_class: "unknown_class", retain_days: 10, delete_mode: "soft_then_purge" },
    },
  );
  assert.equal(badPolicy.status, 400);
  assert.equal(badPolicy.body.message, "invalid_request");

  const orgDefaults = await ctx.client.get("/v3/org/retention-policies");
  assert.equal(orgDefaults.items.length, 13);

  const orgUpdated = await ctx.client.put("/v3/org/retention-policies", {
    data_class: "audit",
    retain_days: 365,
    delete_mode: "tombstone_only",
  });
  assert.equal(orgUpdated.source, "organization");
  assert.equal(orgUpdated.retain_days, 365);

  const orgAfter = await ctx.client.get("/v3/org/retention-policies");
  const audit = orgAfter.items.find((item) => item.data_class === "audit");
  assert.equal(audit.retain_days, 365);
  assert.equal(audit.source, "organization");
});
