import { sql } from "kysely";
import { expect, it } from "vitest";
import { createId } from "@corekg/framework";
import {
  CatalogService,
  DATA_CLASSES,
  PLATFORM_RETENTION_DEFAULTS,
  PostgresCatalogRepository,
  type CatalogAssetInput,
  type ListAssetsInput,
} from "../src/index.js";
import { describeDb, useTestDb } from "./support/db.js";

describeDb("catalog service", () => {
  const db = useTestDb();

  async function fixture() {
    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${createId()}, 'Acme') returning id
    `.execute(db());
    const orgId = Number(org.rows[0]?.id);

    const namespaces = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name)
      values (${createId()}, ${orgId}, 'alpha'), (${createId()}, ${orgId}, 'beta')
      returning id
    `.execute(db());
    const nsId = Number(namespaces.rows[0]?.id);
    const otherNsId = Number(namespaces.rows[1]?.id);

    const service = new CatalogService({
      db: db(),
      repository: new PostgresCatalogRepository(db()),
    });
    const asset = (overrides: Partial<CatalogAssetInput> = {}): CatalogAssetInput => ({
      orgId,
      namespaceId: nsId,
      assetType: "document",
      ownerModule: "document",
      ownerKey: createId(),
      displayName: "asset",
      ...overrides,
    });
    /** Count within this test's org so shared-schema tests never cross-talk. */
    const count = async (table: string, where: string): Promise<number> => {
      const rows = await sql<{ n: string }>`
        select count(*)::text as n from ${sql.id(table)}
        where org_id = ${orgId} and ${sql.raw(where)}
      `.execute(db());
      return Number(rows.rows[0]?.n);
    };
    return { orgId, nsId, otherNsId, service, asset, count };
  }

  it("creates the storage foundation tables", async () => {
    const { orgId, nsId } = await fixture();
    const tables = await sql<{ table_name: string }>`
      select table_name from information_schema.tables
      where table_schema = current_schema()
        and table_name = any(array[
          'storage_files', 'media_derivatives',
          'catalog_assets', 'catalog_lineage_edges', 'retention_policies'
        ])
    `.execute(db());
    expect(tables.rows.map((row) => row.table_name).sort()).toEqual([
      "catalog_assets",
      "catalog_lineage_edges",
      "media_derivatives",
      "retention_policies",
      "storage_files",
    ]);

    const inserted = await sql<{ id: string }>`
      insert into storage_files (
        public_id, org_id, namespace_id, owner_kind, owner_key, purpose,
        filename, mime_type, media_kind, size_bytes, sha256, storage_uri
      ) values (
        ${createId()}, ${orgId}, ${nsId}, 'platform', 'document', 'source',
        'a.bin', 'application/octet-stream', 'other', 10,
        ${"0".repeat(64)}, 'local://tmp/a.bin'
      ) returning id
    `.execute(db());
    expect(inserted.rows[0]?.id).toBeDefined();
  });

  it("exposes platform retention defaults exactly as the spec table", () => {
    expect(PLATFORM_RETENTION_DEFAULTS).toEqual({
      generic_file: { retainDays: 3650, deleteMode: "soft_then_purge" },
      media_derivative: { retainDays: 3650, deleteMode: "soft_then_purge" },
      document: { retainDays: 3650, deleteMode: "soft_then_purge" },
      memory_semantic: { retainDays: 3650, deleteMode: "soft_then_purge" },
      memory_procedural: { retainDays: 3650, deleteMode: "soft_then_purge" },
      memory_episodic: { retainDays: 180, deleteMode: "soft_then_purge" },
      memory_summary: { retainDays: 365, deleteMode: "soft_then_purge" },
      memory_shared: { retainDays: 365, deleteMode: "soft_then_purge" },
      query_record: { retainDays: 90, deleteMode: "soft_then_purge" },
      saved_query_result: { retainDays: 365, deleteMode: "soft_then_purge" },
      audit: { retainDays: 1095, deleteMode: "tombstone_only" },
      plugin_file: { retainDays: 365, deleteMode: "soft_then_purge" },
      plugin_record: { retainDays: 365, deleteMode: "soft_then_purge" },
    });
    expect(DATA_CLASSES).toHaveLength(13);
  });

  it("resolves retention with namespace > organization > platform", async () => {
    const { orgId, nsId, otherNsId, service } = await fixture();
    const platform = await service.resolveRetention({
      orgId,
      namespaceId: nsId,
      dataClass: "query_record",
    });
    expect(platform).toEqual({
      dataClass: "query_record",
      retainDays: 90,
      deleteMode: "soft_then_purge",
      source: "platform",
    });

    await service.setRetentionOverride({
      orgId,
      namespaceId: 0,
      dataClass: "query_record",
      retainDays: 30,
      deleteMode: "soft_then_purge",
      actorId: 7,
    });
    const orgValue = await service.resolveRetention({
      orgId,
      namespaceId: nsId,
      dataClass: "query_record",
    });
    expect(orgValue).toMatchObject({ retainDays: 30, source: "organization" });
    const orgLevelRead = await service.resolveRetention({
      orgId,
      namespaceId: 0,
      dataClass: "query_record",
    });
    expect(orgLevelRead).toMatchObject({ retainDays: 30, source: "organization" });

    await service.setRetentionOverride({
      orgId,
      namespaceId: nsId,
      dataClass: "query_record",
      retainDays: 7,
      deleteMode: "tombstone_only",
      actorId: 7,
    });
    const nsValue = await service.resolveRetention({
      orgId,
      namespaceId: nsId,
      dataClass: "query_record",
    });
    expect(nsValue).toEqual({
      dataClass: "query_record",
      retainDays: 7,
      deleteMode: "tombstone_only",
      source: "namespace",
    });
    const stillOrg = await service.resolveRetention({
      orgId,
      namespaceId: otherNsId,
      dataClass: "query_record",
    });
    expect(stillOrg).toMatchObject({ retainDays: 30, source: "organization" });
  });

  it("writes a new policy version with audit and outbox on override", async () => {
    const { orgId, nsId, service, count } = await fixture();
    await service.setRetentionOverride({
      orgId,
      namespaceId: nsId,
      dataClass: "memory_episodic",
      retainDays: 120,
      deleteMode: "soft_then_purge",
      actorId: 7,
    });
    await service.setRetentionOverride({
      orgId,
      namespaceId: nsId,
      dataClass: "memory_episodic",
      retainDays: 60,
      deleteMode: "tombstone_only",
      actorId: 7,
    });

    const active = await sql<{ version: number; retain_days: number }>`
      select version, retain_days from retention_policies
      where org_id = ${orgId} and namespace_id = ${nsId}
        and data_class = 'memory_episodic' and status = 'active'
    `.execute(db());
    expect(active.rows).toHaveLength(1);
    expect(active.rows[0]).toMatchObject({ version: 2, retain_days: 60 });
    expect(
      await count("retention_policies", `data_class = 'memory_episodic' and status = 'archived'`),
    ).toBe(1);
    expect(await count("audit_logs", `action = 'catalog.retention.override'`)).toBe(2);
    expect(await count("outbox_events", `event_type = 'catalog.retention.changed'`)).toBe(2);
  });

  it("registers assets idempotently on the active unique key", async () => {
    const { service, asset, count } = await fixture();
    const first = await service.registerAsset(asset({ ownerKey: "doc-1" }));
    const second = await service.registerAsset(
      asset({ ownerKey: "doc-1", displayName: "renamed" }),
    );
    expect(second.publicId).toBe(first.publicId);
    expect(second.status).toBe("active");
    expect(await count("catalog_assets", `owner_key = 'doc-1' and status = 'active'`)).toBe(1);
    expect(await count("outbox_events", `event_type = 'catalog.asset.registered'`)).toBe(1);
    expect(await count("audit_logs", `action = 'catalog.asset.registered'`)).toBe(1);
  });

  it("archiving releases the active key and writes tombstone events", async () => {
    const { service, orgId, asset, count } = await fixture();
    const first = await service.registerAsset(asset({ ownerKey: "doc-2" }));
    await service.archiveAsset({ orgId, assetPublicId: first.publicId });
    const again = await service.registerAsset(asset({ ownerKey: "doc-2" }));
    expect(again.publicId).not.toBe(first.publicId);
    // re-archiving an already archived asset is a no-op (idempotent cleanup path)
    await service.archiveAsset({ orgId, assetPublicId: first.publicId });

    const statuses = await sql<{ status: string }>`
      select status from catalog_assets
      where org_id = ${orgId} and owner_key = 'doc-2' order by created_at, id
    `.execute(db());
    expect(statuses.rows.map((row) => row.status)).toEqual(["archived", "active"]);
    expect(await count("outbox_events", `event_type = 'catalog.asset.archived'`)).toBe(1);
    expect(await count("audit_logs", `action = 'catalog.asset.archived'`)).toBe(1);
  });

  it("records and traces lineage without storing content", async () => {
    const { service, orgId, nsId, asset, count } = await fixture();
    const a = await service.registerAsset(asset({ ownerKey: "src-a" }));
    const b = await service.registerAsset(asset({ ownerKey: "src-b", assetType: "corpus" }));
    const c = await service.registerAsset(
      asset({ ownerKey: "src-c", assetType: "saved_query_result" }),
    );
    await service.recordLineage({
      orgId,
      namespaceId: nsId,
      fromAssetId: a.id,
      toAssetId: b.id,
      relation: "derived_from",
      detail: { run_id: "7" },
      actorType: "user",
      actorId: 7,
    });
    await service.recordLineage({
      orgId,
      namespaceId: nsId,
      fromAssetId: b.id,
      toAssetId: c.id,
      relation: "saved_from",
    });

    const graph = await service.traceLineage({ orgId, assetPublicId: b.publicId, depth: 2 });
    expect(graph.nodes.map((node) => node.publicId).sort()).toEqual(
      [a.publicId, b.publicId, c.publicId].sort(),
    );
    expect(graph.edges).toHaveLength(2);
    expect(graph.edges.find((edge) => edge.relation === "derived_from")).toMatchObject({
      fromAssetPublicId: a.publicId,
      toAssetPublicId: b.publicId,
    });
    expect(await count("audit_logs", `action = 'catalog.lineage.recorded'`)).toBe(2);
    const raw = await sql<{ detail: Record<string, unknown> }>`
      select detail from catalog_lineage_edges
      where org_id = ${orgId} and relation = 'derived_from'
    `.execute(db());
    expect(raw.rows[0]?.detail).toEqual({ run_id: "7" });
  });

  it("lists assets filtered by namespaces, sensitivity levels and restricted ids", async () => {
    const { service, orgId, nsId, otherNsId, asset, count } = await fixture();
    const pub = await service.registerAsset(asset({ ownerKey: "l-pub", sensitivity: "public" }));
    const internal = await service.registerAsset(
      asset({ ownerKey: "l-int", sensitivity: "internal" }),
    );
    const conf = await service.registerAsset(
      asset({ ownerKey: "l-conf", sensitivity: "confidential" }),
    );
    const allowed = await service.registerAsset(
      asset({ ownerKey: "l-allow", sensitivity: "restricted" }),
    );
    const blocked = await service.registerAsset(
      asset({ ownerKey: "l-block", sensitivity: "restricted" }),
    );
    await service.registerAsset(
      asset({ ownerKey: "l-other", namespaceId: otherNsId, sensitivity: "public" }),
    );
    await service.registerAsset(
      asset({ ownerKey: "l-org", namespaceId: 0, assetType: "query_source" }),
    );

    const list = (input: Omit<ListAssetsInput, "orgId">): Promise<string[]> =>
      service
        .listAssets({ orgId, ...input })
        .then((rows) => rows.map((row) => row.publicId).sort());

    const base = await list({
      namespaceIds: [nsId],
      sensitivityLevels: ["public", "internal"],
      restrictedAllowIds: [],
      limit: 50,
      offset: 0,
    });
    expect(base).toContain(pub.publicId);
    expect(base).toHaveLength(2);

    const withConf = await list({
      namespaceIds: [nsId],
      sensitivityLevels: ["public", "internal", "confidential"],
      restrictedAllowIds: [],
      limit: 50,
      offset: 0,
    });
    expect(withConf).toContain(conf.publicId);
    expect(withConf).toHaveLength(3);

    // restrictedAllowIds widens restricted rows only, never confidential
    const widened = await list({
      namespaceIds: [nsId],
      sensitivityLevels: ["public", "internal"],
      restrictedAllowIds: [allowed.id, conf.id],
      limit: 50,
      offset: 0,
    });
    expect(widened).toEqual([pub.publicId, internal.publicId, allowed.publicId].sort());
    expect(widened).not.toContain(conf.publicId);
    expect(widened).not.toContain(blocked.publicId);

    const scoped = await list({
      namespaceIds: [otherNsId],
      sensitivityLevels: ["public", "internal", "confidential", "restricted"],
      restrictedAllowIds: [],
      limit: 50,
      offset: 0,
    });
    expect(scoped).toHaveLength(1);

    const orgWide = await list({
      namespaceIds: [nsId, otherNsId, 0],
      sensitivityLevels: ["public", "internal", "confidential", "restricted"],
      restrictedAllowIds: [],
      limit: 50,
      offset: 0,
    });
    expect(orgWide).toHaveLength(7);

    const byType = await service.listAssets({
      orgId,
      namespaceIds: [nsId, otherNsId, 0],
      assetTypes: ["query_source"],
      sensitivityLevels: ["public", "internal", "confidential", "restricted"],
      restrictedAllowIds: [],
      limit: 50,
      offset: 0,
    });
    expect(byType.map((row) => row.ownerKey)).toEqual(["l-org"]);

    const fetched = await service.getAsset({
      orgId,
      assetPublicId: pub.publicId,
      namespaceIds: [nsId],
    });
    expect(fetched.id).toBe(pub.id);
    await expect(
      service.getAsset({ orgId, assetPublicId: pub.publicId, namespaceIds: [otherNsId] }),
    ).rejects.toMatchObject({ code: "catalog_asset_not_found", status: 404 });
    // archived assets are not listed
    expect(await count("catalog_assets", `status = 'active' and namespace_id = 0`)).toBe(1);
  });

  it("rejects invalid catalog scopes", async () => {
    const { service, orgId, asset } = await fixture();
    await expect(
      service.registerAsset(
        asset({ assetType: "not_a_type" as CatalogAssetInput["assetType"] }),
      ),
    ).rejects.toMatchObject({ code: "invalid_argument" });
    await expect(
      service.registerAsset(asset({ sensitivity: "secret" as never })),
    ).rejects.toMatchObject({ code: "invalid_argument" });
    await expect(
      service.setRetentionOverride({
        orgId,
        namespaceId: 0,
        dataClass: "not_a_class" as never,
        retainDays: 5,
        deleteMode: "soft_then_purge",
        actorId: 1,
      }),
    ).rejects.toMatchObject({ code: "invalid_argument" });
    await expect(
      service.setRetentionOverride({
        orgId,
        namespaceId: 0,
        dataClass: "document",
        retainDays: 0,
        deleteMode: "soft_then_purge",
        actorId: 1,
      }),
    ).rejects.toMatchObject({ code: "invalid_argument" });
    await expect(
      service.recordLineage({
        orgId,
        namespaceId: orgId,
        fromAssetId: 9_999_999,
        toAssetId: 9_999_998,
        relation: "references",
      }),
    ).rejects.toMatchObject({ code: "invalid_argument" });
  });

  it("findAssetByKey resolves active assets by owner with optional type filter and scoping", async () => {
    const { orgId, nsId, otherNsId, service, asset } = await fixture();
    const table = await service.registerAsset(
      asset({ assetType: "external_table", ownerModule: "acme", ownerKey: "crm" }),
    );
    const source = await service.registerAsset(
      asset({ assetType: "query_source", ownerModule: "query", ownerKey: "src1" }),
    );

    await expect(service.findAssetByKey({ orgId, namespaceId: nsId, ownerModule: "acme", ownerKey: "crm" })).resolves.toMatchObject({ publicId: table.publicId });
    await expect(
      service.findAssetByKey({ orgId, namespaceId: nsId, assetType: "query_source", ownerModule: "query", ownerKey: "src1" }),
    ).resolves.toMatchObject({ publicId: source.publicId });
    // type filter misses -> null; wrong owner/ns/archived/missing -> null
    await expect(
      service.findAssetByKey({ orgId, namespaceId: nsId, assetType: "document", ownerModule: "query", ownerKey: "src1" }),
    ).resolves.toBeNull();
    await expect(service.findAssetByKey({ orgId, namespaceId: otherNsId, ownerModule: "acme", ownerKey: "crm" })).resolves.toBeNull();
    await expect(service.findAssetByKey({ orgId, namespaceId: nsId, ownerModule: "acme", ownerKey: "nope" })).resolves.toBeNull();
    await service.archiveAsset({ orgId, assetPublicId: table.publicId });
    await expect(service.findAssetByKey({ orgId, namespaceId: nsId, ownerModule: "acme", ownerKey: "crm" })).resolves.toBeNull();
    await expect(
      service.findAssetByKey({ orgId, namespaceId: nsId, assetType: "bogus" as never, ownerModule: "a", ownerKey: "b" }),
    ).rejects.toMatchObject({ code: "invalid_argument", status: 400 });
  });
});
