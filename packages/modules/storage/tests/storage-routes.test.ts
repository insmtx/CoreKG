import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import {
  AppError,
  createId,
  createServer,
  type Db,
  type ModuleContext,
} from "@corekg/framework";
import { CatalogService, PostgresCatalogRepository } from "@corekg/catalog";
import { LocalObjectStorage } from "@corekg/integrations";
import {
  catalogAssetResponseSchema,
  mediaDerivativeResponseSchema,
  storageFileListResponseSchema,
  storageFileResponseSchema,
} from "@corekg/contracts";
import type {
  AuthorizerPrincipal,
  SensitivityGate,
  SensitivityLevel,
} from "@corekg/permission";
import type { PutFileInput, StorageFile } from "../src/index.js";
import { createStorageModule } from "../src/module.js";
import { FileService } from "../src/index.js";
import { PostgresStorageRepository } from "../src/index.js";
import { describeDb, useTestDb } from "./support/db.js";

const user = (orgId: number): AuthorizerPrincipal => ({
  kind: "user",
  userId: 7,
  orgId,
  sysRole: "sys_employee",
});
const admin = (orgId: number): AuthorizerPrincipal => ({
  kind: "user",
  userId: 9,
  orgId,
  sysRole: "sys_admin",
});

function multipartPayload(
  files: Array<{ name: string; mime: string; body: Buffer }>,
): { payload: Buffer; headers: Record<string, string> } {
  const boundary = `----corekg${randomBytes(6).toString("hex")}`;
  const parts: Buffer[] = [];
  for (const file of files) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\n` +
          `Content-Type: ${file.mime}\r\n\r\n`,
      ),
    );
    parts.push(file.body);
    parts.push(Buffer.from("\r\n"));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    payload: Buffer.concat(parts),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

interface Harness {
  app: ReturnType<typeof createServer>;
  orgId: number;
  nsA: number;
  nsB: number;
  nsC: number;
  service: FileService;
  setPrincipal: (principal: AuthorizerPrincipal) => void;
  setAllow: (ids: number[]) => void;
  file: (ns: number, overrides?: Partial<PutFileInput>) => Promise<StorageFile>;
  post: (url: string, form: { payload: Buffer; headers: Record<string, string> }) => Promise<Response2>;
  json: (method: "GET" | "POST" | "DELETE", url: string, body?: unknown) => Promise<Response2>;
}

interface Response2 {
  status: number;
  body: Record<string, unknown>;
  raw: Buffer;
  headers: Record<string, string>;
}

function clean(body: Record<string, unknown>): void {
  const text = JSON.stringify(body);
  expect(text).not.toContain("storage_uri");
  expect(text).not.toContain("storageUri");
  expect(text).not.toContain("storage://");
  expect(text).not.toContain("file://");
}

/** user: read alpha, read+write beta; gamma unreachable. sys_admin: all. */
async function harness(db: Db, storageDir: string, maxUploadBytes?: number): Promise<Harness> {
  const org = await sql<{ id: string }>`
    insert into organizations (public_id, name) values (${createId()}, 'Acme') returning id
  `.execute(db);
  const orgId = Number(org.rows[0]?.id);
  const namespaces = await sql<{ id: string }>`
    insert into namespaces (public_id, org_id, name)
    values (${createId()}, ${orgId}, 'alpha'), (${createId()}, ${orgId}, 'beta'),
           (${createId()}, ${orgId}, 'gamma')
    returning id
  `.execute(db);
  const nsA = Number(namespaces.rows[0]?.id);
  const nsB = Number(namespaces.rows[1]?.id);
  const nsC = Number(namespaces.rows[2]?.id);
  const publicIds = new Map<string, number>([
    ["alpha", nsA],
    ["beta", nsB],
    ["gamma", nsC],
  ]);

  let principal = user(orgId);
  let allowIds: number[] = [];
  const allowed = (action: string, namespaceId: number): boolean => {
    if (principal.sysRole === "sys_admin") return true;
    if (namespaceId !== nsA && namespaceId !== nsB) return false;
    if (namespaceId === nsA) return action === "read";
    return true;
  };
  const requireSpace = async (action: "read" | "write", namespaceId: number): Promise<void> => {
    if (!allowed(action, namespaceId)) {
      throw new AppError("permission_denied", 403, "permission_denied");
    }
  };

  const sensitivity: SensitivityGate = {
    async requireRead(input) {
      if (input.sensitivity === "confidential") {
        await requireSpace("write", input.namespaceId);
        return;
      }
      await requireSpace("read", input.namespaceId);
      if (input.sensitivity === "restricted" && principal.sysRole !== "sys_admin") {
        if (!allowIds.includes(Number(input.resourceId))) {
          throw new AppError("permission_denied", 403, "restricted_not_allowed");
        }
      }
    },
    async readScope(input) {
      await requireSpace(input.action, input.namespaceId);
      const levels: SensitivityLevel[] = ["public", "internal"];
      if (allowed("write", input.namespaceId)) levels.push("confidential");
      if (principal.sysRole === "sys_admin") {
        return { levels: [...levels, "restricted"], restrictedAllowIds: [] };
      }
      return { levels, restrictedAllowIds: [...allowIds] };
    },
  };

  const storage = new LocalObjectStorage(storageDir);
  const service = new FileService({
    db,
    repository: new PostgresStorageRepository(db),
    storage,
    catalog: new CatalogService({ db, repository: new PostgresCatalogRepository(db) }),
  });

  const app = createServer({
    service: "storage-routes-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  const context = {
    config: { service: "storage-routes-test" },
    logger: app.log,
    db,
  } as unknown as ModuleContext;
  createStorageModule({
    storage,
    authenticator: {
      authenticate: async () => {},
      principalOf: () => principal,
    },
    spaces: {
      resolve: (_orgId, pids) =>
        Promise.resolve(
          pids.map((p) => publicIds.get(p)).filter((id): id is number => id !== undefined),
        ),
      publicIds: (_orgId, ids) =>
        Promise.resolve(
          new Map(
            [...publicIds.entries()]
              .filter(([, id]) => ids.includes(id))
              .map(([p, id]) => [id, p]),
          ),
        ),
    },
    authorizer: {
      require: async (input) => {
        await requireSpace(input.action, input.resourceId);
      },
    },
    sensitivity,
    catalog: new CatalogService({ db, repository: new PostgresCatalogRepository(db) }),
    ...(maxUploadBytes === undefined ? {} : { maxUploadBytes }),
  }).register?.(app, context);

  const wrap = async (
    method: "GET" | "POST" | "DELETE",
    url: string,
    init: { payload?: Buffer | Record<string, unknown>; headers?: Record<string, string> },
  ): Promise<Response2> => {
    const response = await app.inject({ method, url, ...init });
    if (response.statusCode >= 500 && response.statusCode !== 503) {
      console.error(`${method} ${url} ->`, response.body);
    }
    let body: Record<string, unknown> = {};
    try {
      body = response.json() as Record<string, unknown>;
    } catch {
      body = {};
    }
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(response.headers)) {
      headers[key] = String(value);
    }
    return { status: response.statusCode, body, raw: response.rawPayload, headers };
  };

  const file = async (ns: number, overrides: Partial<PutFileInput> = {}): Promise<StorageFile> =>
    service.putFile({
      orgId,
      namespaceId: ns,
      ownerKind: "platform",
      ownerKey: "api",
      purpose: "source",
      filename: "a.bin",
      contentType: "application/octet-stream",
      mediaKind: "other",
      body: Buffer.from("payload"),
      ...overrides,
    });

  return {
    app,
    orgId,
    nsA,
    nsB,
    nsC,
    service,
    setPrincipal: (next) => {
      principal = next;
    },
    setAllow: (ids) => {
      allowIds = ids;
    },
    file,
    post: (url, form) => wrap("POST", url, form),
    json: (method, url, body) =>
      wrap(method, url, body === undefined ? {} : { payload: body as Record<string, unknown> }),
  };
}

describeDb("storage routes", () => {
  const db = useTestDb();
  let dir = "";
  let h: Harness;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "corekg-storage-routes-"));
  });
  afterAll(async () => {
    if (dir !== "") await rm(dir, { recursive: true, force: true });
  });
  beforeEach(async () => {
    h = await harness(db(), dir);
    h.setPrincipal(user(h.orgId));
    h.setAllow([]);
  });

  const uploadUrl = "/v3/namespaces/beta/files?purpose=source&media_kind=other";

  it("streams a multipart upload into storage and returns the public DTO", async () => {
    const payload = randomBytes(5000);
    const res = await h.post(uploadUrl, multipartPayload([{ name: "blob.BIN", mime: "image/png", body: payload }]));
    expect(res.status).toBe(201);
    expect(storageFileResponseSchema.safeParse(res.body).success).toBe(true);
    clean(res.body);
    const id = String(res.body.id);
    expect(id).toHaveLength(12);
    expect(res.body.filename).toBe("blob.BIN");
    expect(res.body.mime_type).toBe("image/png");
    expect(res.body.size_bytes).toBe(5000);

    const rows = await sql<{ sha256: string; size_bytes: string }>`
      select sha256, size_bytes::text from storage_files where public_id = ${id}
    `.execute(db());
    expect(rows.rows[0]?.sha256).toBe(createHash("sha256").update(payload).digest("hex"));
    expect(Number(rows.rows[0]?.size_bytes)).toBe(5000);

    const dl = await h.json("GET", `/v3/namespaces/beta/files/${id}/download`);
    expect(dl.status).toBe(200);
    expect(dl.raw.equals(payload)).toBe(true);
    expect(dl.headers["accept-ranges"]).toBe("bytes");
    expect(dl.headers["content-length"]).toBe("5000");
  });

  it("rejects uploads without write, unsafe sensitivity, bad queries and missing files", async () => {
    const payload = Buffer.from("data");
    const form = multipartPayload([{ name: "a.txt", mime: "text/plain", body: payload }]);
    expect(
      (await h.post("/v3/namespaces/alpha/files?purpose=source&media_kind=text", form)).status,
    ).toBe(403);
    expect(
      (await h.post("/v3/namespaces/gamma/files?purpose=source&media_kind=text", form)).status,
    ).toBe(403);
    expect(
      (await h.post("/v3/namespaces/nope/files?purpose=source&media_kind=text", form)).status,
    ).toBe(404);
    expect((await h.post("/v3/namespaces/beta/files?media_kind=text", form)).status).toBe(400);
    expect((await h.post("/v3/namespaces/beta/files?purpose=p&media_kind=banana", form)).status).toBe(400);

    const restricted = await h.post(
      "/v3/namespaces/beta/files?purpose=p&media_kind=text&sensitivity=restricted",
      form,
    );
    expect(restricted.status).toBe(403);
    h.setPrincipal(admin(h.orgId));
    expect(
      (await h.post("/v3/namespaces/beta/files?purpose=p&media_kind=text&sensitivity=restricted", form)).status,
    ).toBe(201);

    const empty = multipartPayload([]);
    expect((await h.post(uploadUrl, empty)).status).toBe(400);
  });

  it("rejects multi-file and over-limit uploads with 413/400", async () => {
    const two = multipartPayload([
      { name: "a.txt", mime: "text/plain", body: Buffer.from("first") },
      { name: "b.txt", mime: "text/plain", body: Buffer.from("second") },
    ]);
    expect((await h.post(uploadUrl, two)).status).toBe(400);

    const tight = await harness(db(), dir, 256);
    const big = multipartPayload([{ name: "big.bin", mime: "application/octet-stream", body: randomBytes(4096) }]);
    expect((await tight.post(uploadUrl, big)).status).toBe(413);
  });

  it("lists files with the qualified sensitivity scope and pagination", async () => {
    const pub = await h.file(h.nsB, { sensitivity: "public", purpose: "l1" });
    const internal = await h.file(h.nsB, { purpose: "l2" });
    const conf = await h.file(h.nsB, { sensitivity: "confidential", purpose: "l3" });
    const res = await h.file(h.nsB, { sensitivity: "restricted", purpose: "l4" });

    const list = await h.json("GET", "/v3/namespaces/beta/files");
    expect(list.status).toBe(200);
    expect(storageFileListResponseSchema.safeParse(list.body).success).toBe(true);
    clean(list.body);
    const ids = (list.body.items as Array<Record<string, unknown>>).map((i) => String(i.id));
    expect(ids.sort()).toEqual([pub.publicId, internal.publicId, conf.publicId].sort());

    h.setPrincipal(admin(h.orgId));
    const adminList = await h.json("GET", "/v3/namespaces/beta/files");
    const adminIds = (adminList.body.items as Array<Record<string, unknown>>).map((i) => String(i.id));
    expect(adminIds).toContain(res.publicId);

    h.setPrincipal(user(h.orgId));
    const page = await h.json("GET", "/v3/namespaces/beta/files?limit=2&offset=0");
    expect((page.body.items as unknown[])).toHaveLength(2);
    expect(page.body.limit).toBe(2);
    expect(page.body.offset).toBe(0);
    expect((await h.json("GET", "/v3/namespaces/beta/files?limit=0")).status).toBe(400);
    expect((await h.json("GET", "/v3/namespaces/alpha/files")).status).toBe(200);
    expect((await h.json("GET", "/v3/namespaces/gamma/files")).status).toBe(403);
  });

  it("serves full and ranged downloads with streaming headers", async () => {
    const saved = await h.file(h.nsB, { body: Buffer.from("0123456789") });
    const url = `/v3/namespaces/beta/files/${saved.publicId}/download`;

    const full = await h.json("GET", url);
    expect(full.status).toBe(200);
    expect(full.raw.toString()).toBe("0123456789");

    const slice = await h.app.inject({ method: "GET", url, headers: { range: "bytes=2-5" } });
    expect(slice.statusCode).toBe(206);
    expect(slice.rawPayload.toString()).toBe("2345");
    expect(slice.headers["content-range"]).toBe("bytes 2-5/10");
    expect(slice.headers["accept-ranges"]).toBe("bytes");
    expect(slice.headers["content-length"]).toBe("4");

    const open = await h.app.inject({ method: "GET", url, headers: { range: "bytes=7-" } });
    expect(open.statusCode).toBe(206);
    expect(open.rawPayload.toString()).toBe("789");
    expect(open.headers["content-range"]).toBe("bytes 7-9/10");

    const suffix = await h.app.inject({ method: "GET", url, headers: { range: "bytes=-3" } });
    expect(suffix.statusCode).toBe(206);
    expect(suffix.rawPayload.toString()).toBe("789");

    for (const bad of ["bytes=abc", "bytes=", "bytes=5-2"]) {
      const res = await h.app.inject({ method: "GET", url, headers: { range: bad } });
      expect(res.statusCode, bad).toBe(400);
    }
    for (const bad of ["bytes=20-30", "bytes=100-"]) {
      const res = await h.app.inject({ method: "GET", url, headers: { range: bad } });
      expect(res.statusCode, bad).toBe(416);
      expect(res.headers["content-range"]).toBe("bytes */10");
    }
  });

  it("gates downloads on read, sensitivity and allow ids", async () => {
    const internal = await h.file(h.nsA);
    const confA = await h.file(h.nsA, { sensitivity: "confidential" });
    const confB = await h.file(h.nsB, { sensitivity: "confidential" });
    const resA = await h.file(h.nsA, { sensitivity: "restricted" });
    const hidden = await h.file(h.nsC);

    const base = "/v3/namespaces";
    expect((await h.json("GET", `${base}/alpha/files/${internal.publicId}/download`)).status).toBe(200);
    expect((await h.json("GET", `${base}/alpha/files/${confA.publicId}/download`)).status).toBe(403);
    expect((await h.json("GET", `${base}/beta/files/${confB.publicId}/download`)).status).toBe(200);
    expect((await h.json("GET", `${base}/alpha/files/${resA.publicId}/download`)).status).toBe(403);
    expect((await h.json("GET", `${base}/gamma/files/${hidden.publicId}/download`)).status).toBe(403);
    expect((await h.json("GET", `${base}/alpha/files/missing-public-id/download`)).status).toBe(404);

    h.setAllow([resA.id]);
    const allowed = await h.json("GET", `${base}/alpha/files/${resA.publicId}/download`);
    expect(allowed.status).toBe(200);
    expect(allowed.raw.toString()).toBe("payload");

    h.setAllow([]);
    h.setPrincipal(admin(h.orgId));
    expect((await h.json("GET", `${base}/alpha/files/${resA.publicId}/download`)).status).toBe(200);
    expect((await h.json("GET", `${base}/gamma/files/${hidden.publicId}/download`)).status).toBe(200);
  });

  it("deletes files (write-only) and hides them afterwards", async () => {
    const readOnly = await h.file(h.nsA);
    expect(
      (await h.json("DELETE", `/v3/namespaces/alpha/files/${readOnly.publicId}`)).status,
    ).toBe(403);

    const saved = await h.file(h.nsB, { body: Buffer.from("bye") });
    const url = `/v3/namespaces/beta/files/${saved.publicId}`;
    expect((await h.json("DELETE", url)).status).toBe(204);
    expect((await h.json("DELETE", url)).status).toBe(404);
    expect((await h.json("GET", `${url}/download`)).status).toBe(404);
    const list = await h.json("GET", "/v3/namespaces/beta/files");
    const ids = (list.body.items as Array<Record<string, unknown>>).map((i) => String(i.id));
    expect(ids).not.toContain(saved.publicId);

    const restricted = await h.file(h.nsB, { sensitivity: "restricted" });
    expect(
      (await h.json("DELETE", `/v3/namespaces/beta/files/${restricted.publicId}`)).status,
    ).toBe(403);
    h.setPrincipal(admin(h.orgId));
    expect(
      (await h.json("DELETE", `/v3/namespaces/beta/files/${restricted.publicId}`)).status,
    ).toBe(204);
  });

  it("registers and lists derivatives inheriting file permissions", async () => {
    const confB = await h.file(h.nsB, { sensitivity: "confidential" });
    const png = Buffer.from("fake-png-bytes");
    const form = multipartPayload([{ name: "t.png", mime: "image/png", body: png }]);
    const postUrl = `/v3/namespaces/beta/files/${confB.publicId}/derivatives?derivative_kind=thumbnail&mime_type=image/png`;

    expect((await h.post(postUrl, form)).status).toBe(201);
    const list = await h.json("GET", `/v3/namespaces/beta/files/${confB.publicId}/derivatives`);
    expect(list.status).toBe(200);
    const items = list.body.items as Array<Record<string, unknown>>;
    expect(items).toHaveLength(1);
    expect(mediaDerivativeResponseSchema.safeParse(items[0]).success).toBe(true);
    clean(list.body);
    expect(items[0]).toMatchObject({
      file_id: confB.publicId,
      derivative_kind: "thumbnail",
      sensitivity: "confidential",
      size_bytes: png.byteLength,
    });

    const confA = await h.file(h.nsA, { sensitivity: "confidential" });
    expect(
      (await h.post(`/v3/namespaces/alpha/files/${confA.publicId}/derivatives?derivative_kind=preview&mime_type=text/html`, form)).status,
    ).toBe(403);
    expect(
      (await h.json("GET", `/v3/namespaces/alpha/files/${confA.publicId}/derivatives`)).status,
    ).toBe(403);

    expect(
      (await h.post(`/v3/namespaces/beta/files/${confB.publicId}/derivatives?derivative_kind=gif&mime_type=image/png`, form)).status,
    ).toBe(400);
    expect(
      (await h.json("GET", "/v3/namespaces/beta/files/missing-public-id/derivatives")).status,
    ).toBe(404);

    await h.service.softDelete({ orgId: h.orgId, namespaceId: h.nsB, publicId: confB.publicId });
    expect(
      (await h.json("GET", `/v3/namespaces/beta/files/${confB.publicId}/derivatives`)).status,
    ).toBe(404);
  });

  it("creates file bundles as catalog assets and needs write", async () => {
    const f1 = await h.file(h.nsB, { sensitivity: "public", purpose: "b1" });
    const f2 = await h.file(h.nsB, { sensitivity: "confidential", purpose: "b2" });

    const made = await h.json("POST", "/v3/namespaces/beta/file-bundles", {
      display_name: "pack",
      file_public_ids: [f1.publicId, f2.publicId],
    });
    expect(made.status).toBe(201);
    expect(catalogAssetResponseSchema.safeParse(made.body).success).toBe(true);
    clean(made.body);
    expect(made.body).toMatchObject({
      asset_type: "file_bundle",
      owner_module: "storage",
      display_name: "pack",
      sensitivity: "confidential",
      namespace_id: "beta",
    });
    expect(String(made.body.id)).toHaveLength(12);

    expect(
      (await h.json("POST", "/v3/namespaces/alpha/file-bundles", {
        display_name: "pack",
        file_public_ids: [f1.publicId],
      })).status,
    ).toBe(403);
    expect(
      (await h.json("POST", "/v3/namespaces/beta/file-bundles", { display_name: "x", file_public_ids: [] })).status,
    ).toBe(400);
    expect(
      (await h.json("POST", "/v3/namespaces/beta/file-bundles", { file_public_ids: [f1.publicId] })).status,
    ).toBe(400);

    const nocat = createServer({
      service: "storage-nocat-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    createStorageModule({
      storage: new LocalObjectStorage(dir),
      authenticator: { authenticate: async () => {}, principalOf: () => admin(h.orgId) },
      spaces: {
        resolve: () => Promise.resolve([h.nsB]),
        publicIds: () => Promise.resolve(new Map([[h.nsB, "beta"]])),
      },
      authorizer: { require: async () => {} },
      sensitivity: {
        requireRead: async () => {},
        readScope: async () => ({ levels: ["public", "internal", "confidential", "restricted"], restrictedAllowIds: [] }),
      },
    }).register?.(nocat, {
      config: {},
      logger: nocat.log,
      db: db(),
    } as unknown as ModuleContext);
    const res = await nocat.inject({
      method: "POST",
      url: "/v3/namespaces/beta/file-bundles",
      payload: { display_name: "pack", file_public_ids: [f1.publicId] },
    });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ code: "catalog_not_configured" });
    await nocat.close();
  });
});
