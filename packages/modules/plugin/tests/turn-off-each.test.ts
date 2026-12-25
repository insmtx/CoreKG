import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  PostgresOutboxWriter,
  createDb,
  createPluginCatalog,
  destroyDb,
  runMigrations,
  type Db,
  type PluginManifest,
} from "@corekg/framework";
// Aggregated from each module's public entry; this union is exactly what the
// backends build (corekg pipelineCatalog + workers + insgraph catalogs).
import {
  mediaTransformManifests,
  parserPluginManifests,
  parserRouterManifest,
} from "@corekg/processing";
import { processingWorkflowManifest } from "@corekg/pipeline";
import {
  chunkerStrategyManifests,
  passageIndexManifest,
  passagePublishManifest,
} from "@corekg/passage";
import { sourceManifests } from "@corekg/source";
import { documentManifests } from "@corekg/document";
import {
  elasticsearchRetrieverManifest,
  retrievalLexiconManifest,
} from "@corekg/retrieval";
import { semanticGraphManifest } from "@corekg/semantic";
import { chatManifests } from "@corekg/chat";
import { NamespacePluginService } from "../src/application/plugin-service.js";
import { createNamespacePluginGate } from "../src/application/gate.js";
import { PostgresNamespacePluginRepository } from "../src/infrastructure/postgres-plugin.repository.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `turn_off_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");
const pid = (): string => randomBytes(6).toString("hex");

const builtInManifests: PluginManifest[] = [
  processingWorkflowManifest,
  parserRouterManifest,
  ...parserPluginManifests,
  ...mediaTransformManifests,
  passageIndexManifest,
  ...chunkerStrategyManifests,
  passagePublishManifest,
  ...sourceManifests,
  ...documentManifests,
  retrievalLexiconManifest,
  elasticsearchRetrieverManifest,
  semanticGraphManifest,
  ...chatManifests,
];

// Locks the plugin inventory: adding a manifest without extending this matrix fails here.
const expectedKeys = [
  "chat.agent",
  "chat.forest_agent",
  "chat.qa",
  "chunker.heading-v1",
  "chunker.v1",
  "chunker.v2",
  "chunker.v3",
  "chunker.window-v1",
  "document.excel",
  "document.qa",
  "document.tags",
  "parser-router",
  "parser.audio",
  "parser.doc",
  "parser.docx",
  "parser.excel",
  "parser.html",
  "parser.image",
  "parser.mineru",
  "parser.plaintext",
  "parser.ppt",
  "parser.pptx",
  "parser.video",
  "parser.xls",
  "passage.index",
  "passage.publish",
  "processing.workflow",
  "retrieval.lexicon",
  "retriever.es",
  "semantic.graph",
  "source.api",
  "source.business_record",
  "source.confluence",
  "source.database",
  "source.file",
  "source.gmail",
  "source.google_drive",
  "source.manual",
  "source.slack",
  "source.web",
  "tool.web_fetch",
  "tool.web_search",
  "transform.asr",
  "transform.multimodal",
];

describe("built-in manifest aggregation", () => {
  it("collects unique keys matching the expected inventory", () => {
    const keys = builtInManifests.map((m) => m.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect([...keys].sort()).toEqual([...expectedKeys].sort());
  });
});

describe.skipIf(!url)("turn-off matrix", () => {
  let db: Db;
  let service: NamespacePluginService;
  let gate: ReturnType<typeof createNamespacePluginGate>;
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
    const catalog = createPluginCatalog(builtInManifests);
    service = new NamespacePluginService({
      db,
      repository: new PostgresNamespacePluginRepository(db),
      catalog,
      outbox: new PostgresOutboxWriter(),
    });
    gate = createNamespacePluginGate({ db, catalog });
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const admin = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  it("lists every built-in key in catalog order with default state", async () => {
    const listed = await service.list(orgId, ns1);
    expect(listed.map((p) => p.key)).toEqual(builtInManifests.map((m) => m.key));
    expect(listed.map((p) => p.enabled)).toEqual(
      builtInManifests.map((m) => m.defaultEnabled ?? true),
    );
  });

  // One test per key keeps failures readable; each test restores ns1 to the
  // default state, so order across keys does not matter.
  for (const manifest of builtInManifests) {
    it(`disabling ${manifest.key} gates ns1 only and restores on re-enable`, async () => {
      const key = manifest.key;
      const baseline = manifest.defaultEnabled ?? true;
      if (!(await gate.isEnabled(ns1, key))) {
        await service.update({ orgId, namespaceId: ns1, actorId: 1, key, enabled: true });
      }
      expect(await gate.isEnabled(ns1, key)).toBe(true);
      await service.update({ orgId, namespaceId: ns1, actorId: 1, key, enabled: false });
      expect(await gate.isEnabled(ns1, key)).toBe(false);
      await expect(gate.requireEnabled(ns1, key)).rejects.toMatchObject({
        status: 409,
        code: "plugin_disabled",
        message: `plugin_disabled:${key}`,
      });
      expect(await gate.isEnabled(ns2, key)).toBe(baseline);
      await service.update({ orgId, namespaceId: ns1, actorId: 1, key, enabled: true });
      expect(await gate.isEnabled(ns1, key)).toBe(true);
      await expect(gate.requireEnabled(ns1, key)).resolves.toBeUndefined();
      await service.update({ orgId, namespaceId: ns1, actorId: 1, key, enabled: baseline });
      expect(await gate.isEnabled(ns1, key)).toBe(baseline);
    });
  }
});
