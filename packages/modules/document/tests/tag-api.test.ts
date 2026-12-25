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
const schema = `tagapi_test_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");

const pid = (): string => randomBytes(6).toString("hex");

describe.skipIf(!url)("tag api", () => {
  let db: Db;
  let app: ReturnType<typeof createServer>;
  let orgId: number;
  let namespaceId: number;
  let namespacePublicId: string;
  let documentPublicId: string;

  const admin: DocumentPrincipal = { kind: "user", userId: 1, orgId: 0, sysRole: "sys_admin" };
  const nobody: DocumentPrincipal = { kind: "user", userId: 2, orgId: 0 };

  const request = async (
    token: string,
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
    path: string,
    payload?: unknown,
  ) => {
    const response = await app.inject({
      method,
      url: path,
      headers: { authorization: token },
      ...(payload === undefined ? {} : { payload: payload as never }),
    });
    const text = response.body;
    return {
      status: response.statusCode,
      body: text === "" ? {} : JSON.parse(text),
    };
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
    nobody.orgId = orgId;

    const namespace = await sql<{ id: string; public_id: string }>`
      insert into namespaces (public_id, org_id, name)
      values (${pid()}, ${orgId}, 'Team') returning id, public_id
    `.execute(db);
    namespaceId = Number(namespace.rows[0]!.id);
    namespacePublicId = namespace.rows[0]!.public_id;

    const document = await sql<{ id: string; public_id: string }>`
      insert into documents (public_id, org_id, namespace_id, title, mime_type)
      values (${pid()}, ${orgId}, ${namespaceId}, 'manual.pdf', 'application/pdf')
      returning id, public_id
    `.execute(db);
    documentPublicId = document.rows[0]!.public_id;
    await sql`
      insert into document_nodes (public_id, org_id, namespace_id, document_id, name, is_dir)
      values (${pid()}, ${orgId}, ${namespaceId}, ${Number(document.rows[0]!.id)}, 'manual.pdf', false)
    `.execute(db);

    const permission = createPermissionService(db);
    await permission.seed();
    const owner = await sql<{ id: string }>`
      select id from roles where org_id = ${orgId} and name = 'owner'
    `.execute(db);
    await sql`
      insert into role_bindings (public_id, org_id, namespace_id, subject_type, subject_id, role_id)
      values (${pid()}, ${orgId}, 0, 'user', ${admin.userId}, ${Number(owner.rows[0]!.id)})
    `.execute(db);

    const config: ServerConfig = {
      service: "tag-api-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    };
    app = createServer(config);
    const principals = new Map<string, DocumentPrincipal>([
      ["Bearer admin", admin],
      ["Bearer nobody", nobody],
    ]);
    const module = createDocumentModule({
      storage: createObjectStorage({ STORAGE_DRIVER: "local", LOCAL_STORAGE_DIR: "/tmp" }),
      pipelineStarter: { start: async () => ({ runPublicId: "run-test", runId: 1 }) },
      authenticator: {
        authenticate: async (req) => {
          if (!principals.has(req.headers.authorization ?? "")) {
            throw new AppError("unauthenticated", 401, "unauthenticated");
          }
        },
        principalOf: (req) => principals.get(req.headers.authorization ?? "")!,
      },
      spaces: {
        resolve: async (_org, publicIds) =>
          publicIds.map((publicId) => {
            if (publicId !== namespacePublicId) {
              throw new AppError("not_found", 404, "space not found");
            }
            return namespaceId;
          }),
        publicIds: async () => new Map([[namespaceId, namespacePublicId]]),
      },
      authorizer: createAuthorizer(permission),
    });
    module.register?.(app, { config, logger: app.log, db });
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

  it("creates, renames and rejects duplicate tag groups", async () => {
    const created = await request("Bearer admin", "POST", "/v3/tag-groups", {
      name: "部门",
      namespace_id: namespacePublicId,
    });
    expect(created.status).toBe(200);
    expect(created.body.name).toBe("部门");

    const duplicate = await request("Bearer admin", "POST", "/v3/tag-groups", {
      name: "部门",
      namespace_id: namespacePublicId,
    });
    expect(duplicate.status).toBe(409);

    const renamed = await request(
      "Bearer admin",
      "PATCH",
      `/v3/tag-groups/${created.body.id}`,
      { name: "组织", namespace_id: namespacePublicId },
    );
    expect(renamed.status).toBe(200);
    expect(renamed.body.name).toBe("组织");

    const listed = await request(
      "Bearer admin",
      "GET",
      `/v3/tag-groups?limit=10&namespace_id=${namespacePublicId}`,
    );
    expect(listed.status).toBe(200);
    expect(listed.body.total).toBe(1);
    expect(listed.body.items[0].id).toBe(created.body.id);
  });

  it("creates tags inside a group and returns the tree", async () => {
    const group = await request("Bearer admin", "POST", "/v3/tag-groups", {
      name: "技术",
      namespace_id: namespacePublicId,
    });
    const tag = await request("Bearer admin", "POST", "/v3/tags", {
      name: "检索",
      group_id: group.body.id,
      namespace_id: namespacePublicId,
    });
    expect(tag.status).toBe(200);
    expect(tag.body.group_id).toBe(group.body.id);
    expect(tag.body.group_name).toBe("技术");

    const duplicate = await request("Bearer admin", "POST", "/v3/tags", {
      name: "检索",
      group_id: group.body.id,
      namespace_id: namespacePublicId,
    });
    expect(duplicate.status).toBe(409);

    const listed = await request(
      "Bearer admin",
      "GET",
      `/v3/tags?limit=10&name=检&namespace_id=${namespacePublicId}`,
    );
    expect(listed.body.total).toBe(1);
    expect(listed.body.items[0].group_name).toBe("技术");

    const tree = await request(
      "Bearer admin",
      "GET",
      `/v3/tags/tree?namespace_id=${namespacePublicId}`,
    );
    const node = tree.body.groups.find((item: { name: string }) => item.name === "技术");
    expect(node.tags).toEqual([{ id: tag.body.id, name: "检索" }]);
  });

  it("rejects tags from another org", async () => {
    const other = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${pid()}, 'Other') returning id
    `.execute(db);
    const otherGroup = await request("Bearer admin", "POST", "/v3/tag-groups", {
      name: "外部",
      namespace_id: namespacePublicId,
    });
    const otherTag = await sql<{ id: string; public_id: string }>`
      insert into tags (public_id, org_id, group_id, namespace_id, name)
      values (${pid()}, ${Number(other.rows[0]!.id)}, ${Number(
        (await sql<{ id: string }>`
          select id from tag_groups where public_id = ${otherGroup.body.id}
        `.execute(db)).rows[0]!.id,
      )}, ${namespaceId}, '外部标签')
      returning id, public_id
    `.execute(db);

    const rejected = await request(
      "Bearer admin",
      "PUT",
      `/v3/documents/${documentPublicId}/tags`,
      { tag_ids: [otherTag.rows[0]!.public_id] },
    );
    expect(rejected.status).toBe(400);
  });

  it("hides tag counts and trees from a user without read permission", async () => {
    for (const path of [
      `/v3/tag-groups?namespace_id=${namespacePublicId}`,
      `/v3/tag-groups?namespace_id=${namespacePublicId}&name=部门`,
      `/v3/tags?namespace_id=${namespacePublicId}`,
      `/v3/tags/tree?namespace_id=${namespacePublicId}`,
    ]) {
      const response = await request("Bearer nobody", "GET", path);
      expect(response.status).toBe(403);
    }
  });

  it("attaches tags to a document with write permission only", async () => {
    const group = await request("Bearer admin", "POST", "/v3/tag-groups", {
      name: "标签",
      namespace_id: namespacePublicId,
    });
    const tag = await request("Bearer admin", "POST", "/v3/tags", {
      name: "重要",
      group_id: group.body.id,
      namespace_id: namespacePublicId,
    });

    const denied = await request(
      "Bearer nobody",
      "PUT",
      `/v3/documents/${documentPublicId}/tags`,
      { tag_ids: [tag.body.id] },
    );
    expect(denied.status).toBe(403);

    const applied = await request(
      "Bearer admin",
      "PUT",
      `/v3/documents/${documentPublicId}/tags`,
      { tag_ids: [tag.body.id] },
    );
    expect(applied.status).toBe(200);
    expect(applied.body.tag_ids).toEqual([tag.body.id]);

    const tree = await request(
      "Bearer admin",
      "GET",
      `/v3/documents/tree?namespace_id=${namespacePublicId}`,
    );
    expect(tree.body.items[0].tags).toEqual([{ id: tag.body.id, name: "重要" }]);

    const cleared = await request(
      "Bearer admin",
      "PUT",
      `/v3/documents/${documentPublicId}/tags`,
      { tag_ids: [] },
    );
    expect(cleared.body.tag_ids).toEqual([]);
  });

  it("bulk creates missing groups, reuses existing groups case-insensitively and rolls back on duplicate", async () => {
    const existing = await request("Bearer admin", "POST", "/v3/tag-groups", {
      name: "ImportExisting",
      namespace_id: namespacePublicId,
    });
    expect(existing.status).toBe(200);

    const created = await request("Bearer admin", "POST", "/v3/tags/bulk", {
      namespace_id: namespacePublicId,
      items: [
        { group: "importexisting", name: "TagOne" },
        { group: "ImportNew", name: "TagTwo" },
        { group: "importnew", name: "TagThree" },
      ],
    });
    expect(created.status).toBe(200);
    expect(created.body).toEqual({ created: 3 });

    const groups = await request(
      "Bearer admin",
      "GET",
      `/v3/tag-groups?limit=100&namespace_id=${namespacePublicId}`,
    );
    const groupNames = groups.body.items.map((item: { name: string }) => item.name);
    expect(
      groupNames.filter((name: string) => name.toLowerCase() === "importexisting"),
    ).toEqual(["ImportExisting"]);
    expect(
      groupNames.filter((name: string) => name.toLowerCase() === "importnew"),
    ).toEqual(["ImportNew"]);

    const tree = await request(
      "Bearer admin",
      "GET",
      `/v3/tags/tree?namespace_id=${namespacePublicId}`,
    );
    const existingNode = tree.body.groups.find(
      (item: { name: string }) => item.name === "ImportExisting",
    );
    expect(existingNode.tags.map((item: { name: string }) => item.name)).toEqual([
      "TagOne",
    ]);
    const newNode = tree.body.groups.find(
      (item: { name: string }) => item.name === "ImportNew",
    );
    expect(
      newNode.tags.map((item: { name: string }) => item.name).sort(),
    ).toEqual(["TagThree", "TagTwo"]);

    const collisionGroup = await request("Bearer admin", "POST", "/v3/tag-groups", {
      name: "RollbackExisting",
      namespace_id: namespacePublicId,
    });
    const collisionTag = await request("Bearer admin", "POST", "/v3/tags", {
      name: "DupTag",
      group_id: collisionGroup.body.id,
      namespace_id: namespacePublicId,
    });
    expect(collisionTag.status).toBe(200);

    const failed = await request("Bearer admin", "POST", "/v3/tags/bulk", {
      namespace_id: namespacePublicId,
      items: [
        { group: "RollbackNew", name: "FirstTag" },
        { group: "RollbackExisting", name: "duptag" },
      ],
    });
    expect(failed.status).toBe(409);
    expect(failed.body).toMatchObject({
      code: "conflict",
      message: "tag_name_exists",
    });

    const groupsAfter = await request(
      "Bearer admin",
      "GET",
      `/v3/tag-groups?limit=100&namespace_id=${namespacePublicId}`,
    );
    expect(
      groupsAfter.body.items.some(
        (item: { name: string }) => item.name === "RollbackNew",
      ),
    ).toBe(false);
    const tagsAfter = await request(
      "Bearer admin",
      "GET",
      `/v3/tags?limit=100&namespace_id=${namespacePublicId}`,
    );
    expect(
      tagsAfter.body.items.some((item: { name: string }) => item.name === "FirstTag"),
    ).toBe(false);
    expect(
      tagsAfter.body.items.some((item: { name: string }) => item.name === "DupTag"),
    ).toBe(true);
  });

  it("deleting a group removes its tags and attachments", async () => {
    const group = await request("Bearer admin", "POST", "/v3/tag-groups", {
      name: "临时",
      namespace_id: namespacePublicId,
    });
    const tag = await request("Bearer admin", "POST", "/v3/tags", {
      name: "待删",
      group_id: group.body.id,
      namespace_id: namespacePublicId,
    });
    await request("Bearer admin", "PUT", `/v3/documents/${documentPublicId}/tags`, {
      tag_ids: [tag.body.id],
    });

    const removed = await request(
      "Bearer admin",
      "DELETE",
      `/v3/tag-groups/${group.body.id}?namespace_id=${namespacePublicId}`,
    );
    expect(removed.status).toBe(204);

    const tree = await request(
      "Bearer admin",
      "GET",
      `/v3/tags/tree?namespace_id=${namespacePublicId}`,
    );
    expect(tree.body.groups.some((item: { name: string }) => item.name === "临时")).toBe(false);

    const documents = await request(
      "Bearer admin",
      "GET",
      `/v3/documents/tree?namespace_id=${namespacePublicId}`,
    );
    expect(documents.body.items[0].tags).toEqual([]);
  });
});
