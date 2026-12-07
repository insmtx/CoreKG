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
import {
  createAuthorizer,
  createPermissionService,
  createResourceAclService,
  type PermissionService,
} from "@corekg/permission";
import { createDocumentModule } from "../src/module.js";
import type { DocumentPrincipal } from "../src/interfaces/document.routes.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `aclapi_test_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");
const pid = (): string => randomBytes(6).toString("hex");

describe.skipIf(!url)("document acl api", () => {
  let db: Db;
  let app: ReturnType<typeof createServer>;
  let permission: PermissionService;
  let orgId: number;
  let spaceId: number;
  let memberUserId: number;
  let documentId: number;
  let documentPublicId: string;
  let otherDocumentPublicId: string;

  const admin: DocumentPrincipal = { kind: "user", userId: 1, orgId: 0, sysRole: "sys_admin" };
  const nobody: DocumentPrincipal = { kind: "user", userId: 2, orgId: 0 };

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
    memberUserId = 3;

    const workspace = await sql<{ id: string }>`
      insert into knowledge_workspaces (public_id, org_id, name)
      values (${pid()}, ${orgId}, 'Main') returning id
    `.execute(db);
    const space = await sql<{ id: string }>`
      insert into knowledge_spaces (public_id, org_id, workspace_id, name)
      values (${pid()}, ${orgId}, ${Number(workspace.rows[0]!.id)}, 'Team') returning id
    `.execute(db);
    spaceId = Number(space.rows[0]!.id);

    const document = await sql<{ id: string; public_id: string }>`
      insert into documents (public_id, org_id, space_id, title)
      values (${pid()}, ${orgId}, ${spaceId}, 'report.pdf') returning id, public_id
    `.execute(db);
    documentId = Number(document.rows[0]!.id);
    documentPublicId = document.rows[0]!.public_id;

    const otherOrg = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${pid()}, 'Other') returning id
    `.execute(db);
    const otherWorkspace = await sql<{ id: string }>`
      insert into knowledge_workspaces (public_id, org_id, name)
      values (${pid()}, ${Number(otherOrg.rows[0]!.id)}, 'Main') returning id
    `.execute(db);
    const otherSpace = await sql<{ id: string }>`
      insert into knowledge_spaces (public_id, org_id, workspace_id, name)
      values (${pid()}, ${Number(otherOrg.rows[0]!.id)}, ${Number(otherWorkspace.rows[0]!.id)}, 'Team')
      returning id
    `.execute(db);
    const otherDocument = await sql<{ public_id: string }>`
      insert into documents (public_id, org_id, space_id, title)
      values (${pid()}, ${Number(otherOrg.rows[0]!.id)}, ${Number(otherSpace.rows[0]!.id)}, 'other.pdf')
      returning public_id
    `.execute(db);
    otherDocumentPublicId = otherDocument.rows[0]!.public_id;

    permission = createPermissionService(db);
    await permission.seed();
    const owner = await sql<{ id: string }>`
      select id from roles where org_id = ${orgId} and name = 'owner'
    `.execute(db);
    await sql`
      insert into role_bindings (public_id, org_id, space_id, subject_type, subject_id, role_id)
      values (${pid()}, ${orgId}, 0, 'user', ${admin.userId}, ${Number(owner.rows[0]!.id)})
    `.execute(db);

    const config: ServerConfig = {
      service: "acl-api-test",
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
    createDocumentModule({
      storage: createObjectStorage({ STORAGE_DRIVER: "local", LOCAL_STORAGE_DIR: "/tmp" }),
      authenticator: {
        authenticate: async (request) => {
          if (!principals.has(request.headers.authorization ?? "")) {
            throw new AppError("unauthenticated", 401, "unauthenticated");
          }
        },
        principalOf: (request) => {
          const principal = principals.get(request.headers.authorization ?? "");
          if (principal === undefined) {
            throw new Error("unauthenticated");
          }
          return principal;
        },
      },
      spaces: {
        resolve: async (_org, publicIds) => publicIds.map(() => spaceId),
        publicIds: async () => new Map([[spaceId, "spc_team"]]),
      },
      authorizer: createAuthorizer(permission),
      acl: () => createResourceAclService(db),
      members: {
        userIdsByPublicIds: async (_org, publicIds) =>
          new Map(
            publicIds.filter((id) => id === "emp_a").map((id) => [id, memberUserId]),
          ),
        publicIdsByUserIds: async (_org, userIds) =>
          new Map(userIds.map((id) => [id, id === memberUserId ? "emp_a" : "emp_x"])),
      },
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

  function acl(method: "GET" | "PUT", id = documentPublicId, body?: unknown) {
    return app.inject({
      method,
      url: `/v3/documents/${id}/acl`,
      headers: { authorization: "Bearer admin", "content-type": "application/json" },
      ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    });
  }

  it("reads an empty acl", async () => {
    const response = await acl("GET");
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ scope: "custom", bans: [], allows: [] });
  });

  it("replaces bans and the permission core sees the deny", async () => {
    const response = await acl("PUT", documentPublicId, { bans: ["emp_a"] });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ scope: "custom", bans: ["emp_a"], allows: [] });

    const decision = await permission.check({
      subject: { type: "user", id: memberUserId, orgId, spaceIds: [spaceId] },
      resource: { type: "document", id: documentId, spaceId },
      action: "read",
    });
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe("explicit_deny");
  });

  it("rejects an unknown member id", async () => {
    const response = await acl("PUT", documentPublicId, { bans: ["nope"] });
    expect(response.statusCode).toBe(400);
  });

  it("rejects a non-writer", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/v3/documents/${documentPublicId}/acl`,
      headers: { authorization: "Bearer nobody" },
    });
    expect(response.statusCode).toBe(403);
  });

  it("hides a document from another org", async () => {
    const response = await acl("GET", otherDocumentPublicId);
    expect(response.statusCode).toBe(404);
  });
});
