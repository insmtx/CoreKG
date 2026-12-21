import { sql } from "kysely";
import { AppError, createId, type Db } from "@corekg/framework";
import type { CatalogServicePort } from "@corekg/catalog";
import { beforeAll, describe, expect, it } from "vitest";
import {
  PostgresQueryRepository,
  QuerySourceRegistry,
  QuerySourceService,
  type QueryRepository,
  type QuerySourcePort,
} from "../src/index.js";
import { describeDb, useTestDb } from "./support/db.js";

async function captureError(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error("expected an AppError");
}

describe("query source validation", () => {
  // Validation happens before any db access, so a null pool is fine here.
  const service = new QuerySourceService({ db: null as unknown as Db, repository: {} as QueryRepository });
  const base = {
    orgId: 1,
    namespaceId: 2,
    actorId: 3,
    sourceKind: "saas_api",
    ownerModule: "acme",
    ownerKey: "crm",
    displayName: "CRM",
  };

  it("rejects plaintext credentials and non-SOURCE refs in capabilities", async () => {
    for (const capabilities of [
      { password: "hunter2" },
      { token: "abc" },
      { auth: { api_key: "k" } },
      { secret_ref: "OTHER_ENV" },
    ]) {
      const error = await captureError(() => service.register({ ...base, capabilities }));
      expect(error.code).toBe("invalid_capabilities");
      expect(error.status).toBe(400);
      // The rejection message must never echo the offending value.
      expect(error.message).not.toContain("hunter2");
    }
  });

  it("rejects malformed kind, identifiers and scope", async () => {
    for (const input of [
      { ...base, sourceKind: "warehouse" },
      { ...base, ownerKey: "" },
      { ...base, displayName: "x".repeat(256) },
      { ...base, orgId: 0 },
      { ...base, capabilities: [] as unknown as Record<string, unknown> },
    ]) {
      const error = await captureError(() => service.register(input));
      expect(error.code).toBe("invalid_argument");
      expect(error.status).toBe(400);
    }
  });
});

describe("query source registry", () => {
  const port = (kind: QuerySourcePort["kind"]): QuerySourcePort => ({
    kind,
    async describe() {
      throw new Error("unused");
    },
    async execute() {
      throw new Error("unused");
    },
  });

  it("resolves adapters by kind and rejects duplicate kinds", () => {
    const registry = new QuerySourceRegistry();
    const knowledge = port("internal_knowledge");
    registry.register(knowledge);
    expect(registry.resolve("internal_knowledge")).toBe(knowledge);
    expect(() => registry.register(port("internal_knowledge"))).toThrowError(AppError);
  });

  it("throws query_source_unavailable 503 when no adapter is registered", () => {
    const registry = new QuerySourceRegistry();
    let thrown: unknown;
    try {
      registry.resolve("olap");
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(AppError);
    expect((thrown as AppError).code).toBe("query_source_unavailable");
    expect((thrown as AppError).status).toBe(503);
  });
});

describeDb("query source service", () => {
  const db = useTestDb();
  let orgId = 0;

  beforeAll(async () => {
    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${createId()}, 'Acme') returning id
    `.execute(db());
    orgId = Number(org.rows[0]!.id);
  });

  const fakeCatalog = () => {
    const registered: Array<Record<string, unknown>> = [];
    const archived: string[] = [];
    let next = 1;
    const port = {
      async registerAsset(input: Record<string, unknown>) {
        registered.push(input);
        return { id: next, publicId: `asset${next++}`, status: "active" };
      },
      async archiveAsset(input: { assetPublicId: string }) {
        archived.push(input.assetPublicId);
      },
    };
    return { port: port as unknown as CatalogServicePort, registered, archived };
  };

  const services = (catalog = fakeCatalog()) => ({
    catalog,
    service: new QuerySourceService({
      db: db(),
      repository: new PostgresQueryRepository(db()),
      catalog: catalog.port,
    }),
  });

  it("register upserts idempotently, audits metadata and registers the catalog asset once", async () => {
    const { catalog, service } = services();
    const first = await service.register({
      orgId,
      namespaceId: 11,
      actorId: 5,
      sourceKind: "saas_api",
      ownerModule: "acme",
      ownerKey: "crm",
      displayName: "CRM",
      capabilities: { endpoint: "https://api.example.com", secret_ref: "SOURCE_CRM" },
    });
    expect(first.status).toBe("active");
    expect(first.publicId).toHaveLength(12);
    expect(first.capabilities.secret_ref).toBe("SOURCE_CRM");
    expect(first.createdBy).toBe(5);

    const again = await service.register({
      orgId,
      namespaceId: 11,
      actorId: 5,
      sourceKind: "saas_api",
      ownerModule: "acme",
      ownerKey: "crm",
      displayName: "CRM v2",
    });
    expect(again.id).toBe(first.id);
    expect(again.publicId).toBe(first.publicId);
    expect(again.displayName).toBe("CRM v2");
    expect(again.capabilities).toEqual({});

    const rows = await sql<{ n: string }>`
      select count(*)::text as n from query_sources
      where org_id = ${orgId} and namespace_id = 11
    `.execute(db());
    expect(rows.rows[0]!.n).toBe("1");

    const audits = await sql<{ action: string; after: Record<string, unknown> }>`
      select action, "after" as after from audit_logs
      where resource_type = 'query_source' and resource_id = ${first.id} order by id
    `.execute(db());
    expect(audits.rows.map((a) => a.action)).toEqual([
      "query.source.registered",
      "query.source.registered",
    ]);
    expect(audits.rows[0]!.after).toEqual({
      public_id: first.publicId,
      source_kind: "saas_api",
      owner_module: "acme",
      owner_key: "crm",
      display_name: "CRM",
      status: "active",
    });
    expect(JSON.stringify(audits.rows)).not.toContain("SOURCE_CRM");

    // Catalog registerAsset runs on every register; the real service no-ops on
    // the idempotent owner key, so both calls must target the same asset key.
    expect(catalog.registered).toHaveLength(2);
    expect(catalog.registered[0]).toMatchObject({
      orgId,
      namespaceId: 11,
      assetType: "query_source",
      ownerModule: "query",
      ownerKey: first.publicId,
      retentionClass: "query_record",
      sensitivity: "internal",
      createdBy: 5,
    });
    expect(catalog.registered[1]).toMatchObject({ ownerKey: first.publicId });
  });

  it("re-register heals a catalog asset lost to a transient first failure", async () => {
    let failing = true;
    const registered: Array<Record<string, unknown>> = [];
    const catalog = {
      async registerAsset(input: Record<string, unknown>) {
        if (failing) throw new Error("catalog unavailable");
        registered.push(input);
        return { id: 1, publicId: "asset1", status: "active" };
      },
      async archiveAsset() {},
    } as unknown as CatalogServicePort;
    const service = new QuerySourceService({
      db: db(),
      repository: new PostgresQueryRepository(db()),
      catalog,
    });
    const input = {
      orgId,
      namespaceId: 61,
      actorId: 5,
      sourceKind: "saas_api",
      ownerModule: "acme",
      ownerKey: "heal",
      displayName: "Heal",
    };
    // The source row commits even though the post-commit asset call fails.
    await expect(service.register(input)).rejects.toThrow("catalog unavailable");
    expect((await service.list(orgId, 61)).map((s) => s.ownerKey)).toEqual(["heal"]);
    failing = false;
    const healed = await service.register(input);
    expect(registered).toHaveLength(1);
    expect(registered[0]).toMatchObject({ assetType: "query_source", ownerKey: healed.publicId });
  });

  it("lists per namespace, scopes execution/archive to namespace, and archives once", async () => {
    const { catalog, service } = services();
    const inA = await service.register({
      orgId,
      namespaceId: 21,
      actorId: 5,
      sourceKind: "object_files",
      ownerModule: "storage",
      ownerKey: "files-a",
      displayName: "A",
    });
    const inB = await service.register({
      orgId,
      namespaceId: 22,
      actorId: 5,
      sourceKind: "object_files",
      ownerModule: "storage",
      ownerKey: "files-b",
      displayName: "B",
    });

    expect((await service.list(orgId, 21)).map((s) => s.publicId)).toEqual([inA.publicId]);
    const cross = await captureError(() => service.getForExecution(orgId, 21, inB.publicId));
    expect(cross.code).toBe("query_source_not_found");
    expect((await service.getForExecution(orgId, 22, inB.publicId)).publicId).toBe(inB.publicId);

    await service.archive({ orgId, namespaceId: 21, publicId: inA.publicId, actorId: 5 });
    const after = await captureError(() => service.getForExecution(orgId, 21, inA.publicId));
    expect(after.code).toBe("query_source_not_found");
    expect(await service.list(orgId, 21)).toEqual([]);
    // Re-archive is a silent no-op and never touches the catalog again.
    await service.archive({ orgId, namespaceId: 21, publicId: inA.publicId, actorId: 5 });
    expect(catalog.archived).toHaveLength(1);
    const missing = await captureError(() =>
      service.archive({ orgId, namespaceId: 21, publicId: "nope12345678", actorId: 5 }),
    );
    expect(missing.code).toBe("query_source_not_found");

    const archiveAudit = await sql<{ n: string }>`
      select count(*)::text as n from audit_logs
      where action = 'query.source.archived' and resource_type = 'query_source' and resource_id = ${inA.id}
    `.execute(db());
    expect(archiveAudit.rows[0]!.n).toBe("1");
  });

  it("rejects disabled sources for execution with 409 but keeps them listed", async () => {
    const { service } = services();
    const source = await service.register({
      orgId,
      namespaceId: 31,
      actorId: 5,
      sourceKind: "plugin",
      ownerModule: "acme",
      ownerKey: "search",
      displayName: "Search",
    });
    await sql`update query_sources set status = 'disabled' where id = ${source.id}`.execute(db());
    const error = await captureError(() => service.getForExecution(orgId, 31, source.publicId));
    expect(error.code).toBe("query_source_disabled");
    expect(error.status).toBe(409);
    expect((await service.list(orgId, 31)).map((s) => s.status)).toEqual(["disabled"]);
  });

  it("ensureInternalSources creates both builtins exactly once", async () => {
    const { catalog, service } = services();
    await service.ensureInternalSources(orgId, 41);
    await service.ensureInternalSources(orgId, 41);

    const rows = await sql<{ n: number }>`
      select count(*)::int as n from query_sources
      where org_id = ${orgId} and namespace_id = 41
    `.execute(db());
    expect(rows.rows[0]!.n).toBe(2);
    const list = await service.list(orgId, 41);
    expect(
      list.map((s) => [s.sourceKind, s.ownerModule, s.ownerKey, s.displayName, s.createdBy]),
    ).toEqual([
      ["internal_knowledge", "retrieval", "builtin", "Knowledge base", 0],
      ["internal_memory", "memory", "builtin", "Agent memory", 0],
    ]);
    expect(catalog.registered).toHaveLength(2);

    const audits = await sql<{ n: string }>`
      select count(*)::text as n from audit_logs
      where action = 'query.source.registered' and resource_type = 'query_source' and namespace_id = 41
    `.execute(db());
    expect(audits.rows[0]!.n).toBe("2");
  });

  it("survives without a catalog port", async () => {
    const service = new QuerySourceService({
      db: db(),
      repository: new PostgresQueryRepository(db()),
    });
    const source = await service.register({
      orgId,
      namespaceId: 51,
      actorId: 0,
      sourceKind: "database_connection",
      ownerModule: "source",
      ownerKey: "warehouse",
      displayName: "Warehouse",
    });
    await service.archive({ orgId, namespaceId: 51, publicId: source.publicId, actorId: 0 });
    await service.ensureInternalSources(orgId, 51);
    const archived = await captureError(() => service.getForExecution(orgId, 51, source.publicId));
    expect(archived.code).toBe("query_source_not_found");
    expect((await service.list(orgId, 51)).map((s) => s.sourceKind).sort()).toEqual([
      "internal_knowledge",
      "internal_memory",
    ]);
  });
});
