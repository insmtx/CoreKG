import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AppError,
  createDb,
  createServer,
  destroyDb,
  runMigrations,
  type Db,
  type ServerConfig,
} from "@corekg/framework";
import { createObjectStorage } from "@corekg/integrations";
import { createAuthorizer, createPermissionService } from "@corekg/permission";
import { createDocumentModule } from "../src/module.js";
import type { DocumentPrincipal } from "../src/interfaces/document.routes.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `tagns_test_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");
const pid = (): string => randomBytes(6).toString("hex");

describe.skipIf(!url)("tag namespace isolation", () => {
  let db: Db;
  let app: ReturnType<typeof createServer>;
  let orgId: number;
  let nsA: number;
  let nsB: number;
  let nsAPublicId: string;
  let nsBPublicId: string;
  let docAPublicId: string;
  let docBPublicId: string;

  const admin: DocumentPrincipal = { kind: "user", userId: 1, orgId: 0, sysRole: "sys_admin" };
  const viewer: DocumentPrincipal = { kind: "user", userId: 2, orgId: 0 };

  const request = async (
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
    path: string,
    payload?: unknown,
    token = "Bearer admin",
  ) => {
    const response = await app.inject({
      method,
      url: path,
      headers: { authorization: token },
      ...(payload === undefined ? {} : { payload: payload as never }),
    });
    const text = response.body;
    return { status: response.statusCode, body: text === "" ? {} : JSON.parse(text) };
  };

  const addNamespace = async (name: string) => {
    const workspace = await sql<{ id: string }>`
      insert into knowledge_workspaces (public_id, org_id, name)
      values (${pid()}, ${orgId}, ${name}) returning id
    `.execute(db);
    const space = await sql<{ id: string; public_id: string }>`
      insert into knowledge_spaces (public_id, org_id, workspace_id, name)
      values (${pid()}, ${orgId}, ${Number(workspace.rows[0]!.id)}, ${name})
      returning id, public_id
    `.execute(db);
    const id = Number(space.rows[0]!.id);
    const publicId = space.rows[0]!.public_id;
    await sql`
      insert into namespaces (id, public_id, org_id, name)
      values (${id}, ${publicId}, ${orgId}, ${name})
    `.execute(db);
    return { id, publicId };
  };

  const addDocument = async (namespaceId: number, title: string) => {
    const document = await sql<{ id: string; public_id: string }>`
      insert into documents (public_id, org_id, space_id, namespace_id, title, mime_type)
      values (${pid()}, ${orgId}, ${namespaceId}, ${namespaceId}, ${title}, 'application/pdf')
      returning id, public_id
    `.execute(db);
    await sql`
      insert into document_nodes
        (public_id, org_id, space_id, namespace_id, document_id, name, is_dir)
      values (${pid()}, ${orgId}, ${namespaceId}, ${namespaceId}, ${Number(document.rows[0]!.id)}, ${title}, false)
    `.execute(db);
    return document.rows[0]!.public_id;
  };

  beforeAll(async () => {
    const root = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(root);
    await destroyDb(root);

    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));

    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${pid()}, 'Acme') returning id
    `.execute(db);
    orgId = Number(org.rows[0]!.id);
    admin.orgId = orgId;
    viewer.orgId = orgId;

    const a = await addNamespace("Alpha");
    const b = await addNamespace("Beta");
    nsA = a.id;
    nsB = b.id;
    nsAPublicId = a.publicId;
    nsBPublicId = b.publicId;
    docAPublicId = await addDocument(nsA, "a.pdf");
    docBPublicId = await addDocument(nsB, "b.pdf");

    const permission = createPermissionService(db);
    await permission.seed();
    const owner = await sql<{ id: string }>`
      select id from roles where org_id = ${orgId} and name = 'owner'
    `.execute(db);
    await sql`
      insert into role_bindings
        (public_id, org_id, space_id, namespace_id, subject_type, subject_id, role_id)
      values (${pid()}, ${orgId}, 0, 0, 'user', ${admin.userId}, ${Number(owner.rows[0]!.id)})
    `.execute(db);
    const viewerRole = await sql<{ id: string }>`
      select id from roles where org_id = ${orgId} and name = 'viewer'
    `.execute(db);
    await sql`
      insert into role_bindings
        (public_id, org_id, space_id, namespace_id, subject_type, subject_id, role_id)
      values (${pid()}, ${orgId}, ${nsA}, ${nsA}, 'user', ${viewer.userId}, ${Number(viewerRole.rows[0]!.id)})
    `.execute(db);

    const config: ServerConfig = {
      service: "tag-namespace-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    };
    app = createServer(config);
    createDocumentModule({
      storage: createObjectStorage({ STORAGE_DRIVER: "local", LOCAL_STORAGE_DIR: "/tmp" }),
      authenticator: {
        authenticate: async (req) => {
          const token = req.headers.authorization;
          if (token !== "Bearer admin" && token !== "Bearer viewer") {
            throw new AppError("unauthenticated", 401, "unauthenticated");
          }
        },
        principalOf: (req) => (req.headers.authorization === "Bearer viewer" ? viewer : admin),
      },
      spaces: {
        resolve: async (_org, publicIds) =>
          publicIds.map((publicId) => {
            if (publicId === nsAPublicId) return nsA;
            if (publicId === nsBPublicId) return nsB;
            throw new AppError("not_found", 404, "namespace not found");
          }),
        publicIds: async () =>
          new Map([
            [nsA, nsAPublicId],
            [nsB, nsBPublicId],
          ]),
      },
      authorizer: createAuthorizer(permission),
    }).register?.(app, { config, logger: app.log, db });
  });

  afterAll(async () => {
    await app?.close();
    if (db !== undefined) {
      await destroyDb(db);
    }
    const root = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(root);
    await destroyDb(root);
  });

  it("allows the same tag group name in different namespaces", async () => {
    const createdA = await request("POST", "/v3/tag-groups", {
      name: "Shared",
      namespace_id: nsAPublicId,
    });
    expect(createdA.status).toBe(200);
    expect(createdA.body.namespace_id).toBe(nsAPublicId);

    const createdB = await request("POST", "/v3/tag-groups", {
      name: "Shared",
      namespace_id: nsBPublicId,
    });
    expect(createdB.status).toBe(200);
    expect(createdB.body.namespace_id).toBe(nsBPublicId);

    const duplicate = await request("POST", "/v3/tag-groups", {
      name: "Shared",
      namespace_id: nsAPublicId,
    });
    expect(duplicate.status).toBe(409);

    const listA = await request("GET", `/v3/tag-groups?namespace_id=${nsAPublicId}`);
    expect(listA.body.total).toBe(1);
    expect(listA.body.items.map((item: { id: string }) => item.id)).toEqual([createdA.body.id]);
  });

  it("scopes tags, tree and duplicate checks to one namespace", async () => {
    const groupsA = await request("GET", `/v3/tag-groups?namespace_id=${nsAPublicId}`);
    const groupsB = await request("GET", `/v3/tag-groups?namespace_id=${nsBPublicId}`);
    const groupA = groupsA.body.items[0].id as string;
    const groupB = groupsB.body.items[0].id as string;

    const tagA = await request("POST", "/v3/tags", {
      name: "Important",
      group_id: groupA,
      namespace_id: nsAPublicId,
    });
    expect(tagA.status).toBe(200);
    expect(tagA.body.namespace_id).toBe(nsAPublicId);

    const tagB = await request("POST", "/v3/tags", {
      name: "Important",
      group_id: groupB,
      namespace_id: nsBPublicId,
    });
    expect(tagB.status).toBe(200);

    const duplicate = await request("POST", "/v3/tags", {
      name: "Important",
      group_id: groupA,
      namespace_id: nsAPublicId,
    });
    expect(duplicate.status).toBe(409);

    const listA = await request("GET", `/v3/tags?namespace_id=${nsAPublicId}`);
    expect(listA.body.total).toBe(1);
    expect(listA.body.items[0].id).toBe(tagA.body.id);

    const treeA = await request("GET", `/v3/tags/tree?namespace_id=${nsAPublicId}`);
    expect(treeA.body.groups).toEqual([
      { id: groupA, name: "Shared", tags: [{ id: tagA.body.id, name: "Important" }] },
    ]);

    const treeB = await request("GET", `/v3/tags/tree?namespace_id=${nsBPublicId}`);
    expect(treeB.body.groups[0].tags).toEqual([{ id: tagB.body.id, name: "Important" }]);
  });

  it("rejects a cross-namespace tag id when tagging a document", async () => {
    const groupsA = await request("GET", `/v3/tag-groups?namespace_id=${nsAPublicId}`);
    const groupsB = await request("GET", `/v3/tag-groups?namespace_id=${nsBPublicId}`);
    const tagsA = await request("GET", `/v3/tags?namespace_id=${nsAPublicId}`);
    const tagsB = await request("GET", `/v3/tags?namespace_id=${nsBPublicId}`);
    expect(groupsA.body.items[0].id).toBeTruthy();
    expect(groupsB.body.items[0].id).toBeTruthy();

    const rejected = await request("PUT", `/v3/documents/${docAPublicId}/tags`, {
      tag_ids: [tagsB.body.items[0].id],
    });
    expect(rejected.status).toBe(400);

    const applied = await request("PUT", `/v3/documents/${docAPublicId}/tags`, {
      tag_ids: [tagsA.body.items[0].id],
    });
    expect(applied.status).toBe(200);
    expect(applied.body.tag_ids).toEqual([tagsA.body.items[0].id]);

    const appliedB = await request("PUT", `/v3/documents/${docBPublicId}/tags`, {
      tag_ids: [tagsB.body.items[0].id],
    });
    expect(appliedB.status).toBe(200);

    const treeA = await request("GET", `/v3/documents/tree?namespace_id=${nsAPublicId}`);
    expect(treeA.body.items).toHaveLength(1);
    expect(treeA.body.items[0].tags).toEqual([
      { id: tagsA.body.items[0].id, name: "Important" },
    ]);
  });

  it("requires namespace write permission for tag management", async () => {
    const denied = await request(
      "POST",
      "/v3/tag-groups",
      { name: "Viewer group", namespace_id: nsAPublicId },
      "Bearer viewer",
    );
    expect(denied.status).toBe(403);

    const allowed = await request("GET", `/v3/tag-groups?namespace_id=${nsAPublicId}`, undefined, "Bearer viewer");
    expect(allowed.status).toBe(200);

    const group = await request("POST", "/v3/tag-groups", {
      name: "Permission group",
      namespace_id: nsAPublicId,
    });
    expect(group.status).toBe(200);
    const deniedTag = await request(
      "POST",
      "/v3/tags",
      { name: "Viewer tag", group_id: group.body.id, namespace_id: nsAPublicId },
      "Bearer viewer",
    );
    expect(deniedTag.status).toBe(403);
  });
});
