import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, expect, it } from "vitest";
import { AppError, createId, withTransaction } from "@corekg/framework";
import { CatalogService, PostgresCatalogRepository } from "@corekg/catalog";
import { FileService, PostgresStorageRepository } from "@corekg/storage";
import { LocalObjectStorage } from "@corekg/integrations";
import type { Authorizer, SensitivityGate } from "@corekg/permission";
import {
  PostgresQueryRepository,
  QueryResultService,
  QuerySourceService,
  type QueryActor,
  type QueryRepository,
  type QueryRun,
} from "../src/index.js";
import { describeDb, useTestDb } from "./support/db.js";

async function captureError(run: () => Promise<unknown>): Promise<Error> {
  try {
    await run();
  } catch (error) {
    if (error instanceof Error) return error;
    throw error;
  }
  throw new Error("expected a failure");
}

/** Tracks deletes so compensation paths (object removal) are observable. */
class TrackingStorage extends LocalObjectStorage {
  readonly deletedKeys: string[] = [];

  override async delete(key: string): Promise<void> {
    this.deletedKeys.push(key);
    await super.delete(key);
  }
}

const SECRET_ROW = "SECRET-ROW";

describeDb("query result service", () => {
  const db = useTestDb();
  let dir = "";
  let orgId = 0;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "corekg-query-result-test-"));
    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${createId()}, 'Acme') returning id
    `.execute(db());
    orgId = Number(org.rows[0]!.id);
  });
  afterAll(async () => {
    if (dir !== "") await rm(dir, { recursive: true, force: true });
  });

  const actor = (namespaceId: number, sysRole?: string): QueryActor => ({
    orgId,
    namespaceId,
    principal: { kind: "user", userId: 7, orgId, ...(sysRole === undefined ? {} : { sysRole }) },
  });

  function fakeAuthorizer(opts: { denyWrite?: boolean } = {}): {
    authorizer: Authorizer;
    calls: unknown[];
  } {
    const calls: unknown[] = [];
    const authorizer: Authorizer = {
      async require(input) {
        calls.push(input);
        if (opts.denyWrite === true) {
          throw new AppError("permission_denied", 403, "permission_denied");
        }
      },
    };
    return { authorizer, calls };
  }

  /** Mirrors createSensitivityGate.requireRead for space resources. */
  const fakeGate = (): SensitivityGate => ({
    async requireRead(input) {
      if (input.sensitivity === "restricted" && input.principal.sysRole !== "sys_admin") {
        throw new AppError("permission_denied", 403, "restricted_requires_resource_id");
      }
    },
    async readScope() {
      throw new Error("unused in save path");
    },
  });

  async function fixture(
    opts: { denyWrite?: boolean; withoutCatalog?: boolean; failInsert?: boolean; failLineage?: boolean } = {},
  ) {
    const base = new PostgresQueryRepository(db());
    let repository: QueryRepository = base;
    if (opts.failInsert === true) {
      const broken = Object.create(base) as PostgresQueryRepository;
      broken.insertSavedResult = async (): Promise<never> => {
        throw new Error("db boom");
      };
      repository = broken;
    }
    const storage = new TrackingStorage(dir);
    const files = new FileService({
      db: db(),
      repository: new PostgresStorageRepository(db()),
      storage,
    });
    let catalog: CatalogService | undefined = new CatalogService({
      db: db(),
      repository: new PostgresCatalogRepository(db()),
    });
    if (opts.withoutCatalog === true) catalog = undefined;
    if (opts.failLineage === true && catalog !== undefined) {
      const broken = Object.create(catalog) as CatalogService;
      broken.recordLineage = async (): Promise<never> => {
        throw new AppError("catalog_boom", 500, "catalog_boom");
      };
      catalog = broken;
    }
    const authorizer = fakeAuthorizer(opts.denyWrite === true ? { denyWrite: true } : {});
    const results = new QueryResultService({
      db: db(),
      repository,
      files,
      ...(catalog === undefined ? {} : { catalog }),
      authorizer: authorizer.authorizer,
      sensitivity: fakeGate(),
    });
    const sources = new QuerySourceService({
      db: db(),
      repository: base,
      ...(catalog === undefined ? {} : { catalog }),
    });
    return { storage, results, sources, catalog, authorizerCalls: authorizer.calls };
  }

  const seedRun = async (
    namespaceId: number,
    sourceIds: number[],
    overrides: Partial<Pick<QueryRun, "status" | "rowCount">> = {},
  ): Promise<QueryRun> =>
    withTransaction(db(), (trx) =>
      new PostgresQueryRepository(db()).insertRun(trx, {
        publicId: createId(),
        orgId,
        namespaceId,
        principalKind: "user",
        principalId: 7,
        agentId: null,
        runKind: "single",
        sourceIds,
        requestSummary: "single targets=[x]",
        requestSha256: "0".repeat(64),
        status: overrides.status ?? "succeeded",
        rowCount: overrides.rowCount ?? 2,
        bytesReturned: 40,
        elapsedMs: 5,
        truncated: false,
        errorCode: null,
      }),
    );

  const saveBase = {
    title: " Top leads ",
    columns: ["id", "name"],
    rows: [["1", SECRET_ROW], [null, "2"]] as Array<Array<string | null>>,
  };

  const counts = async (table: string, namespaceId: number): Promise<number> => {
    const rows = await sql<{ n: string }>`
      select count(*)::text as n from ${sql.id(table)}
      where org_id = ${orgId} and namespace_id = ${namespaceId}
    `.execute(db());
    return Number(rows.rows[0]!.n);
  };

  it("saves a governed asset: row + file bytes + catalog asset + lineage + audit/outbox", async () => {
    const ns = 201;
    const { results, sources, catalog, storage, authorizerCalls } = await fixture();
    const source = await sources.register({
      orgId,
      namespaceId: ns,
      actorId: 7,
      sourceKind: "saas_api",
      ownerModule: "acme",
      ownerKey: "crm",
      displayName: "CRM crm",
    });
    await catalog!.registerAsset({
      orgId,
      namespaceId: ns,
      assetType: "external_table",
      ownerModule: "acme",
      ownerKey: "crm",
      displayName: "CRM table",
      sensitivity: "internal",
      retentionClass: "generic_file",
      createdBy: 7,
    });
    const run = await seedRun(ns, [source.id]);

    const out = await results.save(actor(ns), { runPublicId: run.publicId, ...saveBase });

    expect(out.savedResult).toMatchObject({
      runId: run.id,
      title: "Top leads",
      rowCount: 2,
      status: "active",
      schema: { columns: ["id", "name"] },
      createdBy: 7,
    });
    expect(out.savedResult.publicId).toHaveLength(12);
    expect(out.filePublicId).toHaveLength(12);
    expect(typeof out.assetPublicId).toBe("string");

    const rows = await sql<Record<string, unknown>>`
      select * from query_saved_results where public_id = ${out.savedResult.publicId}
    `.execute(db());
    const saved = rows.rows[0]!;
    expect(Number(saved.run_id)).toBe(run.id);
    expect(Number(saved.file_id)).toBeGreaterThan(0);
    expect(saved.schema).toEqual({ columns: ["id", "name"] });
    expect(Number(saved.row_count)).toBe(2);
    expect(saved.status).toBe("active");
    expect(Number(saved.created_by)).toBe(7);

    // storage_files row + raw object bytes are the serialized table
    const fileRows = await sql<Record<string, unknown>>`
      select * from storage_files where id = ${Number(saved.file_id)}
    `.execute(db());
    const file = fileRows.rows[0]!;
    expect([file.owner_kind, file.owner_key, file.purpose, file.media_kind, file.mime_type]).toEqual([
      "platform", "query", "saved_result", "table", "application/json",
    ]);
    expect(file.retention_class).toBe("saved_query_result");
    expect(file.sensitivity).toBe("internal");
    expect(file.filename).toBe(`query-run-${run.publicId}.json`);
    const key = `org/${orgId}/ns/${ns}/files/platform/query/saved_result/${out.filePublicId}.json`;
    expect(JSON.parse((await storage.get(key)).toString("utf8"))).toEqual({
      columns: saveBase.columns,
      rows: saveBase.rows,
    });

    // catalog asset + lineage edges
    const assets = await sql<{ public_id: string; asset_type: string; retention_class: string; display_name: string; id: string }>`
      select public_id, asset_type, retention_class, display_name, id from catalog_assets
      where owner_module = 'query' and owner_key = ${out.savedResult.publicId}
    `.execute(db());
    expect(assets.rows).toHaveLength(1);
    const savedAsset = assets.rows[0]!;
    expect(savedAsset.asset_type).toBe("saved_query_result");
    expect(savedAsset.retention_class).toBe("saved_query_result");
    expect(savedAsset.display_name).toBe("Top leads");
    expect(savedAsset.public_id).toBe(out.assetPublicId);

    const edges = await sql<{ relation: string; to_type: string }>`
      select e.relation, a.asset_type as to_type
      from catalog_lineage_edges e join catalog_assets a on a.id = e.to_asset_id
      where e.from_asset_id = ${Number(savedAsset.id)}
      order by e.relation
    `.execute(db());
    expect(edges.rows).toEqual([
      { relation: "queried_from", to_type: "external_table" },
      { relation: "saved_from", to_type: "query_source" },
    ]);

    // audit + outbox are metadata only
    const audit = await sql<{ action: string; after: Record<string, unknown> }>`
      select action, "after" as after from audit_logs
      where resource_type = 'query_saved_result' and resource_id = ${Number(saved.id)}
    `.execute(db());
    expect(audit.rows.map((a) => a.action)).toEqual(["query.result.saved"]);
    expect(audit.rows[0]!.after).toEqual({
      public_id: out.savedResult.publicId,
      run_id: run.publicId,
      title: "Top leads",
      row_count: 2,
      sensitivity: "internal",
      catalog_configured: true,
    });

    const outbox = await sql<{ aggregate_type: string; aggregate_id: string; payload: Record<string, unknown> }>`
      select aggregate_type, aggregate_id, payload from outbox_events
      where event_type = 'query.result.saved'
    `.execute(db());
    expect(outbox.rows).toHaveLength(1);
    expect(outbox.rows[0]!.aggregate_type).toBe("query_saved_result");
    expect(outbox.rows[0]!.aggregate_id).toBe(String(saved.id));
    expect(outbox.rows[0]!.payload).toEqual({
      saved_result_id: String(saved.id),
      run_id: String(run.id),
      row_count: 2,
    });

    // row content never reaches the audit trail or events
    const leaky = JSON.stringify([audit.rows, outbox.rows]);
    expect(leaky).not.toContain(SECRET_ROW);
    expect(leaky).not.toContain("storage_uri");

    // write gate was probed on the actor's space with the exact principal shape
    expect(authorizerCalls[0]).toMatchObject({
      action: "write",
      resourceType: "space",
      resourceId: ns,
      namespaceId: ns,
      principal: { kind: "user", userId: 7, orgId },
    });

    // the response never carries object locators
    expect(JSON.stringify(out)).not.toMatch(/storage_uri|storageUri/);
  });

  it("without catalog still saves and marks catalog_configured false with assetPublicId null", async () => {
    const ns = 202;
    const { results } = await fixture({ withoutCatalog: true });
    const run = await seedRun(ns, []);
    const out = await results.save(actor(ns), { runPublicId: run.publicId, ...saveBase });
    expect(out.assetPublicId).toBeNull();
    const audit = await sql<{ after: Record<string, unknown> }>`
      select "after" as after from audit_logs
      where resource_type = 'query_saved_result' and resource_id = ${out.savedResult.id}
    `.execute(db());
    expect(audit.rows[0]!.after.catalog_configured).toBe(false);
    expect(await counts("query_saved_results", ns)).toBe(1);
    expect(await counts("storage_files", ns)).toBe(1);
  });

  it("a run from another namespace is 404 and a failed empty run is 400", async () => {
    const ns = 203;
    const { results } = await fixture();
    const run = await seedRun(ns, []);

    const missing = await captureError(() =>
      results.save(actor(ns + 1), { runPublicId: run.publicId, ...saveBase }),
    );
    expect(missing).toBeInstanceOf(AppError);
    expect((missing as AppError).code).toBe("query_run_not_found");
    expect((missing as AppError).status).toBe(404);

    const failedRun = await seedRun(ns, [], { status: "failed", rowCount: 0 });
    const empty = await captureError(() =>
      results.save(actor(ns), { runPublicId: failedRun.publicId, ...saveBase }),
    );
    expect((empty as AppError).code).toBe("query_run_failed");
    expect((empty as AppError).status).toBe(400);
    expect(await counts("query_saved_results", ns)).toBe(0);
  });

  it("rejects invalid shape with 400 and oversize payloads with 413 before writing anything", async () => {
    const ns = 204;
    const { results } = await fixture();
    const run = await seedRun(ns, []);
    const fat = "x".repeat(6 * 1024 * 1024);

    const cases: Array<[string, Record<string, unknown>, string, number]> = [
      ["empty title", { title: "   " }, "invalid_argument", 400],
      ["no columns", { columns: [] }, "empty_result", 400],
      ["no rows", { rows: [] }, "empty_result", 400],
      ["row width mismatch", { rows: [["1"]] }, "invalid_result_shape", 400],
      ["bad sensitivity", { sensitivity: "secret" }, "invalid_argument", 400],
      ["oversize", { rows: [["1", fat]] }, "query_result_too_large", 413],
    ];
    for (const [name, patch, code, status] of cases) {
      const error = await captureError(() =>
        results.save(actor(ns), { runPublicId: run.publicId, ...saveBase, ...patch }),
      );
      expect(error, name).toBeInstanceOf(AppError);
      expect((error as AppError).code, name).toBe(code);
      expect((error as AppError).status, name).toBe(status);
    }
    expect(await counts("query_saved_results", ns)).toBe(0);
    expect(await counts("storage_files", ns)).toBe(0);
  });

  it("space without write is 403 for any save; restricted needs sys_admin via the gate", async () => {
    const ns = 205;
    const denied = await fixture({ denyWrite: true });
    const run = await seedRun(ns, []);
    const error = await captureError(() =>
      denied.results.save(actor(ns), { runPublicId: run.publicId, ...saveBase, sensitivity: "confidential" }),
    );
    expect((error as AppError).code).toBe("permission_denied");
    expect((error as AppError).status).toBe(403);
    expect(await counts("storage_files", ns)).toBe(0);

    const allowed = await fixture();
    const nsGated = 206;
    const gatedRun = await seedRun(nsGated, []);
    const restricted = await captureError(() =>
      allowed.results.save(actor(nsGated), { runPublicId: gatedRun.publicId, ...saveBase, sensitivity: "restricted" }),
    );
    expect((restricted as AppError).status).toBe(403);
    expect(await counts("storage_files", nsGated)).toBe(0);
    // sys_admin passes the gate
    const ok = await allowed.results.save(actor(nsGated, "sys_admin"), {
      runPublicId: gatedRun.publicId,
      ...saveBase,
      sensitivity: "restricted",
    });
    expect(ok.savedResult.status).toBe("active");
    expect(ok.assetPublicId).toBeTypeOf("string");
  });

  it("a database failure discards the already written snapshot object and row", async () => {
    const ns = 210;
    const { results, storage } = await fixture({ failInsert: true });
    const run = await seedRun(ns, []);

    const error = await captureError(() => results.save(actor(ns), { runPublicId: run.publicId, ...saveBase }));
    expect(error.message).toBe("db boom");
    expect(await counts("query_saved_results", ns)).toBe(0);
    expect(await counts("storage_files", ns)).toBe(0);
    expect(storage.deletedKeys).toHaveLength(1);
    expect(storage.deletedKeys[0]).toContain(`org/${orgId}/ns/${ns}/files/platform/query/saved_result/`);
  });

  it("a catalog failure compensates: archive asset, delete saved row, discard file", async () => {
    const ns = 211;
    const { results, sources, storage } = await fixture({ failLineage: true });
    // sources.register goes through the (lineage-failing) catalog, but its own
    // registerAsset works, so the query_source asset exists when save links.
    const source = await sources.register({
      orgId,
      namespaceId: ns,
      actorId: 7,
      sourceKind: "saas_api",
      ownerModule: "acme",
      ownerKey: "crm",
      displayName: "CRM crm",
    });
    const run = await seedRun(ns, [source.id]);

    const error = await captureError(() => results.save(actor(ns), { runPublicId: run.publicId, ...saveBase }));
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe("catalog_boom");

    expect(await counts("query_saved_results", ns)).toBe(0);
    expect(await counts("storage_files", ns)).toBe(0);
    expect(storage.deletedKeys).toHaveLength(1);
    const assets = await sql<{ status: string }>`
      select status from catalog_assets
      where org_id = ${orgId} and namespace_id = ${ns} and asset_type = 'saved_query_result'
    `.execute(db());
    expect(assets.rows.map((a) => a.status)).toEqual(["archived"]);
  });
});
