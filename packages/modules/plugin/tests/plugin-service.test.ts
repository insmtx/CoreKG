import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  IMPORT_MAX_FILE_BYTES,
  IMPORT_MAX_ITEMS,
  IMPORT_MAX_TEXT_CHARS,
  PostgresOutboxWriter,
  createDb,
  createPluginCatalog,
  destroyDb,
  runMigrations,
  type Db,
  type PluginManifest,
} from "@corekg/framework";
import { NamespacePluginService } from "../src/application/plugin-service.js";
import { PostgresNamespacePluginRepository } from "../src/infrastructure/postgres-plugin.repository.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `plugin_service_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");
const pid = (): string => randomBytes(6).toString("hex");

const manifests: PluginManifest[] = [
  {
    key: "demo",
    version: "1.0.0",
    kinds: ["capability"],
    configSchema: z.strictObject({ dsn_ref: z.string().optional() }),
    resourceTypes: ["demo_resource"],
    stage: true,
    inputs: [
      {
        key: "document_version",
        type: "corekg.document.version",
        schemaVersion: "1.0",
        required: true,
        cardinality: "one",
      },
    ],
    outputs: [
      {
        key: "ir",
        type: "corekg.document.ir",
        schemaVersion: "1.0",
        required: true,
        cardinality: "one",
      },
    ],
    ui: { entry: "tags", settingsPage: "demo-settings" },
    defaultEnabled: true,
    import: {
      formats: ["txt", "csv", "xlsx"],
      maxFileBytes: IMPORT_MAX_FILE_BYTES,
      maxTextChars: IMPORT_MAX_TEXT_CHARS,
      maxItems: IMPORT_MAX_ITEMS,
      targets: [
        { key: "tags", previewPath: "/v3/tags/import/preview", bulkPath: "/v3/tags/bulk" },
      ],
    },
  },
  {
    key: "off",
    version: "1.0.0",
    kinds: ["capability"],
    configSchema: z.strictObject({}),
    inputs: [],
    outputs: [],
    resourceTypes: ["off_resource"],
    defaultEnabled: false,
  },
];

describe("NamespacePluginService response mapping", () => {
  it("serializes smart import capability to snake_case and omits it when absent", async () => {
    const service = new NamespacePluginService({
      db: {} as never,
      repository: { listActive: async () => [] } as never,
      catalog: createPluginCatalog(manifests),
      outbox: { append: async () => undefined } as never,
    });
    const items = await service.list(1, 2);
    expect(items[0]?.import).toEqual({
      formats: ["txt", "csv", "xlsx"],
      max_file_bytes: IMPORT_MAX_FILE_BYTES,
      max_text_chars: IMPORT_MAX_TEXT_CHARS,
      max_items: IMPORT_MAX_ITEMS,
      targets: [
        { key: "tags", preview_path: "/v3/tags/import/preview", bulk_path: "/v3/tags/bulk" },
      ],
    });
    expect(items[1]?.import).toBeUndefined();
    expect(items[0]?.stage).toBe(true);
    expect(items[0]?.inputs).toEqual(manifests[0]?.inputs);
    expect(items[0]?.outputs).toEqual(manifests[0]?.outputs);
    expect(items[1]?.stage).toBe(false);
    expect(items[1]?.inputs).toEqual([]);
    expect(items[1]?.outputs).toEqual([]);
  });
});

describe.skipIf(!url)("NamespacePluginService", () => {
  let db: Db;
  let service: NamespacePluginService;
  let orgId: number;
  let ns1: number;
  let ns2: number;

  beforeAll(async () => {
    const admin = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);
    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));
    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${pid()}, 'Acme') returning id
    `.execute(db);
    orgId = Number(org.rows[0]!.id);
    const namespaces = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name)
      values (${pid()}, ${orgId}, 'One'), (${pid()}, ${orgId}, 'Two') returning id
    `.execute(db);
    ns1 = Number(namespaces.rows[0]!.id);
    ns2 = Number(namespaces.rows[1]!.id);
    service = new NamespacePluginService({
      db,
      repository: new PostgresNamespacePluginRepository(db),
      catalog: createPluginCatalog(manifests),
      outbox: new PostgresOutboxWriter(),
    });
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const admin = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  it("lists catalog defaults in catalog order when no rows exist", async () => {
    const first = await service.list(orgId, ns1);
    expect(first.map((p) => [p.key, p.enabled])).toEqual([
      ["demo", true],
      ["off", false],
    ]);
    expect(first[0]).toMatchObject({
      name: "demo",
      version: "1.0.0",
      kinds: ["capability"],
      default_enabled: true,
      stage: true,
      inputs: manifests[0]?.inputs,
      outputs: manifests[0]?.outputs,
      config: {},
      config_schema: {
        type: "object",
        properties: { dsn_ref: { type: "string" } },
        additionalProperties: false,
      },
      resource_types: ["demo_resource"],
      ui: { entry: "tags", settings_page: "demo-settings" },
      import: {
        formats: ["txt", "csv", "xlsx"],
        max_file_bytes: IMPORT_MAX_FILE_BYTES,
        max_text_chars: IMPORT_MAX_TEXT_CHARS,
        max_items: IMPORT_MAX_ITEMS,
        targets: [
          { key: "tags", preview_path: "/v3/tags/import/preview", bulk_path: "/v3/tags/bulk" },
        ],
      },
    });
    expect(first[1]).toMatchObject({ default_enabled: false });
    expect(first[1]?.import).toBeUndefined();
  });

  it("exposes empty config schema for plugins without config", async () => {
    const first = await service.list(orgId, ns1);
    expect(first[1]?.config_schema).toEqual({
      type: "object",
      properties: {},
      additionalProperties: false,
    });
  });

  it("toggles per namespace, writes whitelisted events, rejects bad input", async () => {
    await service.update({ orgId, namespaceId: ns1, actorId: 1, key: "demo", enabled: false });
    expect((await service.list(orgId, ns2)).find((p) => p.key === "demo")?.enabled).toBe(true);
    expect((await service.list(orgId, ns1)).find((p) => p.key === "demo")?.enabled).toBe(false);

    await expect(service.update({ orgId, namespaceId: ns1, actorId: 1, key: "missing" })).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      service.update({ orgId, namespaceId: ns1, actorId: 1, key: "demo", config: { token_ref: "X" } }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.update({ orgId, namespaceId: ns1, actorId: 1, key: "demo", config: { dsn_ref: "plain" } }),
    ).rejects.toMatchObject({ status: 400 });

    const latest = await sql<{ payload: Record<string, unknown> }>`
      select payload from outbox_events where event_type = 'namespace.plugin.disabled'
      order by id desc limit 1
    `.execute(db);
    const payload = latest.rows[0]!.payload;
    expect(Object.keys(payload).sort()).toEqual(["namespace_id", "plugin_key", "plugin_version"]);
    expect(payload).toMatchObject({
      namespace_id: String(ns1),
      plugin_key: "demo",
      plugin_version: "1.0.0",
    });
  });

  it("stores config with hash and keeps it across enabled-only updates", async () => {
    await service.update({
      orgId,
      namespaceId: ns1,
      actorId: 1,
      key: "demo",
      config: { dsn_ref: "SOURCE_DB" },
    });
    const stored = (await service.list(orgId, ns1)).find((p) => p.key === "demo");
    expect(stored?.config).toEqual({ dsn_ref: "SOURCE_DB" });
    expect(stored?.enabled).toBe(false);

    const expected = createHash("sha256").update(JSON.stringify({ dsn_ref: "SOURCE_DB" })).digest("hex");
    const row = await sql<{ config_hash: string }>`
      select config_hash from namespace_plugins where namespace_id = ${ns1} and plugin_key = 'demo'
    `.execute(db);
    expect(row.rows[0]!.config_hash).toBe(expected);

    const configured = await sql<{ payload: Record<string, unknown> }>`
      select payload from outbox_events where event_type = 'namespace.plugin.configured'
      order by id desc limit 1
    `.execute(db);
    const payload = configured.rows[0]!.payload;
    expect(Object.keys(payload).sort()).toEqual([
      "config_hash",
      "namespace_id",
      "plugin_key",
      "plugin_version",
    ]);
    expect(payload.config_hash).toBe(expected);

    await service.update({ orgId, namespaceId: ns1, actorId: 1, key: "demo", enabled: true });
    expect((await service.list(orgId, ns1)).find((p) => p.key === "demo")?.config).toEqual({
      dsn_ref: "SOURCE_DB",
    });
    expect((await service.list(orgId, ns1)).find((p) => p.key === "demo")?.enabled).toBe(true);
  });
});
