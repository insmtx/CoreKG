import { createHash } from "node:crypto";
import { sql } from "kysely";
import { expect, it } from "vitest";
import { createId, AppError } from "@corekg/framework";
import type { CatalogAsset, CatalogAssetInput, CatalogServicePort } from "@corekg/catalog";
import type { Agent, AgentDirectory } from "@corekg/chat";
import {
  MemoryWriteService,
  PostgresMemoryRepository,
  type MemoryActor,
  type MemoryNamespaceAccess,
  type MemoryWriteServiceDeps,
  type MemoryWriteResult,
  type WriteMemoryInput,
} from "../src/index.js";
import { describeDb, useTestDb } from "./support/db.js";

const sha256 = (value: string): string =>
  createHash("sha256").update(value, "utf8").digest("hex");

const SIMILAR_A = "The user prefers dark mode in all editors";
const SIMILAR_B = "The user prefers dark mode in all editors and themes";
const LOW_CONFIDENCE = "The user might like meteor showers sometimes";

const dims = (count: number): string => `[${Array.from({ length: count }, () => 0.01).join(",")}]`;

describeDb("memory write service", () => {
  const db = useTestDb();

  const allow: MemoryNamespaceAccess = { require: async () => true };
  const deny: MemoryNamespaceAccess = { require: async () => false };

  function directoryFor(agents: Array<{ id: number; status: "active" | "archived" }>): AgentDirectory {
    return {
      async findByPublicId() {
        return undefined;
      },
      async exists(_orgId, agentId) {
        return agents.some((agent) => agent.id === agentId);
      },
      async get(_orgId, agentId) {
        const found = agents.find((agent) => agent.id === agentId);
        return found === undefined ? undefined : ({ id: found.id, status: found.status } as Agent);
      },
    };
  }

  function fakeCatalog(): { calls: CatalogAssetInput[]; port: CatalogServicePort } {
    const calls: CatalogAssetInput[] = [];
    const port = {
      async registerAsset(input: CatalogAssetInput): Promise<CatalogAsset> {
        calls.push(input);
        return { id: 1, publicId: createId(), ...input } as unknown as CatalogAsset;
      },
    } as unknown as CatalogServicePort;
    return { calls, port };
  }

  async function fixture() {
    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${createId()}, 'Acme') returning id
    `.execute(db());
    const orgId = Number(org.rows[0]?.id);
    const users = await sql<{ id: string }>`
      insert into users (public_id, org_id, email)
      values (${createId()}, ${orgId}, ${`${createId()}@a.test`}), (${createId()}, ${orgId}, ${`${createId()}@b.test`})
      returning id
    `.execute(db());
    const userId = Number(users.rows[0]?.id);
    const otherUserId = Number(users.rows[1]?.id);
    const namespaces = await sql<{ id: string; public_id: string }>`
      insert into namespaces (public_id, org_id, name)
      values (${createId()}, ${orgId}, 'alpha'), (${createId()}, ${orgId}, 'beta')
      returning id, public_id
    `.execute(db());
    const nsId = Number(namespaces.rows[0]?.id);
    const nsPublicId = namespaces.rows[0]?.public_id ?? "ns-public";
    const otherNsId = Number(namespaces.rows[1]?.id);
    const agents = await sql<{ id: string }>`
      insert into agents (public_id, org_id, namespace_id, name, status, created_by)
      values
        (${createId()}, ${orgId}, ${nsId}, 'active-agent', 'active', ${userId}),
        (${createId()}, ${orgId}, ${nsId}, 'archived-agent', 'archived', ${userId})
      returning id
    `.execute(db());
    const agentId = Number(agents.rows[0]?.id);
    const archivedAgentId = Number(agents.rows[1]?.id);

    const directory = directoryFor([
      { id: agentId, status: "active" },
      { id: archivedAgentId, status: "archived" },
    ]);

    const makeService = (overrides: Partial<MemoryWriteServiceDeps> = {}): MemoryWriteService =>
      new MemoryWriteService({
        db: db(),
        repository: new PostgresMemoryRepository(db()),
        namespaceAccess: allow,
        agentDirectory: directory,
        ...overrides,
      });

    const actor: MemoryActor = { orgId, namespaceId: nsId, userId, agentId, namespacePublicId: nsPublicId };
    const write = (
      overrides: Partial<WriteMemoryInput> = {},
      serviceOverrides: Partial<MemoryWriteServiceDeps> = {},
      who: MemoryActor = actor,
    ): Promise<MemoryWriteResult> =>
      makeService(serviceOverrides).write(who, {
        scope: { scopeType: "user" },
        memoryType: "semantic",
        content: SIMILAR_A,
        ...overrides,
      });

    /** Counts scoped to this fixture's org so shared-schema tests never cross-talk. */
    const count = async (table: string, where: string): Promise<number> => {
      const rows = await sql<{ n: string }>`
        select count(*)::text as n from ${sql.id(table)}
        where org_id = ${orgId} and ${sql.raw(where)}
      `.execute(db());
      return Number(rows.rows[0]?.n);
    };
    /** memory_versions has no org_id; join through the owning item. */
    const countVersions = async (where = "true"): Promise<number> => {
      const rows = await sql<{ n: string }>`
        select count(*)::text as n from memory_versions v
        where ${sql.raw(where)}
          and exists (select 1 from memory_items m where m.id = v.memory_id and m.org_id = ${orgId})
      `.execute(db());
      return Number(rows.rows[0]?.n);
    };
    const itemRow = async (publicId: string) => {
      const rows = await sql<Record<string, string>>`
        select * from memory_items where org_id = ${orgId} and public_id = ${publicId}
      `.execute(db());
      return rows.rows[0];
    };
    return {
      orgId, userId, otherUserId, nsId, nsPublicId, otherNsId, agentId, archivedAgentId,
      directory, makeService, actor, write, count, countVersions, itemRow,
    };
  }

  async function expectForbidden(promise: Promise<unknown>): Promise<void> {
    await expect(promise).rejects.toSatisfy(
      (error: AppError) => error instanceof AppError && error.status === 403,
    );
  }

  // ---------------------------------------------------------------- Step 1 cases

  it("creates memory for all four scopes with derived subjects", async () => {
    const f = await fixture();
    const user = await f.write();
    const userAgent = await f.write({ scope: { scopeType: "user_agent" } });
    const agent = await f.write({ scope: { scopeType: "agent" } });
    const shared = await f.write({ scope: { scopeType: "namespace" } });
    expect("item" in user && "item" in userAgent && "item" in agent && "item" in shared).toBe(true);
    if (!("item" in user) || !("item" in shared)) return;

    const userRow = await f.itemRow(user.item.publicId);
    expect(userRow).toMatchObject({
      namespace_id: "0",
      scope_type: "user",
      subject_user_id: String(f.userId),
      memory_type: "semantic",
      content_hash: sha256(SIMILAR_A),
      sensitivity: "internal",
      confidence: "0.5000",
      retention_class: "memory_semantic",
      status: "active",
    });
    expect(userRow?.subject_agent_id).toBeNull();
    const userAgentRow = await f.itemRow((userAgent as { item: { publicId: string } }).item.publicId);
    expect(userAgentRow).toMatchObject({ namespace_id: "0", subject_user_id: String(f.userId), subject_agent_id: String(f.agentId) });
    const agentRow = await f.itemRow((agent as { item: { publicId: string } }).item.publicId);
    expect(agentRow).toMatchObject({ namespace_id: "0", subject_user_id: null, subject_agent_id: String(f.agentId) });
    const sharedRow = await f.itemRow(shared.item.publicId);
    expect(sharedRow).toMatchObject({ namespace_id: String(f.nsId), subject_user_id: null, retention_class: "memory_shared" });
    expect(sharedRow?.subject_agent_id).toBeNull();

    // version 1 active + one outbox event per write, current_version_id wired
    expect(await f.countVersions("v.status = 'active' and v.version_no = 1")).toBe(4);
    expect(await f.count("outbox_events", "event_type = 'memory.item.written'")).toBe(4);
    const version = await sql<{ memory_id: string }>`
      select v.memory_id from memory_versions v
      join memory_items m on m.id = v.memory_id
      where m.org_id = ${f.orgId} and m.public_id = ${user.item.publicId}
        and m.current_version_id = v.id
    `.execute(db());
    expect(version.rows).toHaveLength(1);
  });

  it("rejects cross-subject scope requests", async () => {
    const f = await fixture();
    await expectForbidden(f.write({ scope: { scopeType: "user", userId: f.otherUserId } }));
    await expectForbidden(f.write({ scope: { scopeType: "user_agent" } }, {}, { orgId: f.orgId, namespaceId: f.nsId, userId: f.userId }));
    await expectForbidden(f.write({ scope: { scopeType: "agent" } }, {}, { orgId: f.orgId, namespaceId: f.nsId, userId: f.userId }));
    await expectForbidden(f.write({ scope: { scopeType: "namespace", namespaceId: f.otherNsId } }));
    expect(await f.count("memory_items", "true")).toBe(0);
  });

  it("denies writes without namespace access (fail closed)", async () => {
    const f = await fixture();
    await expectForbidden(f.write({}, { namespaceAccess: deny }));
    const bare = new MemoryWriteService({
      db: db(),
      repository: new PostgresMemoryRepository(db()),
      agentDirectory: f.directory,
    });
    await expectForbidden(bare.write(f.actor, { scope: { scopeType: "user" }, memoryType: "semantic", content: SIMILAR_A }));
    expect(await f.count("memory_items", "true")).toBe(0);
  });

  it("rejects archived agents and a missing agent directory", async () => {
    const f = await fixture();
    const archivedActor: MemoryActor = { ...f.actor, agentId: f.archivedAgentId };
    await expectForbidden(f.write({ scope: { scopeType: "agent" } }, {}, archivedActor));
    await expectForbidden(f.write({ scope: { scopeType: "user_agent" } }, {}, archivedActor));
    // fail closed without a directory even for an active agent id
    const noDirectory = new MemoryWriteService({
      db: db(),
      repository: new PostgresMemoryRepository(db()),
      namespaceAccess: allow,
    });
    await expectForbidden(noDirectory.write(f.actor, { scope: { scopeType: "agent" }, memoryType: "semantic", content: SIMILAR_A }));
    expect(await f.count("memory_items", "true")).toBe(0);
  });

  it("skips low-confidence writes with a metadata-only audit", async () => {
    const f = await fixture();
    const result = await f.write({ confidence: 0.2, content: LOW_CONFIDENCE });
    expect(result).toEqual({ skipped: "low_confidence" });
    expect(await f.count("memory_items", "true")).toBe(0);
    expect(await f.countVersions()).toBe(0);
    expect(await f.count("outbox_events", "true")).toBe(0);
    const audits = await sql<{ after: string }>`
      select "after"::text as after from audit_logs
      where org_id = ${f.orgId} and action = 'memory.write.skipped'
    `.execute(db());
    expect(audits.rows).toHaveLength(1);
    const after = audits.rows[0]?.after ?? "";
    expect(after).toContain("low_confidence");
    expect(after).toContain(sha256(LOW_CONFIDENCE));
    expect(after).not.toContain(LOW_CONFIDENCE);
  });

  it("dedupes exact duplicate content without a new version", async () => {
    const f = await fixture();
    const first = await f.write({ content: SIMILAR_A });
    const second = await f.write({ content: SIMILAR_A });
    if (!("item" in first) || !("deduplicated" in second)) throw new Error("unexpected result");
    expect(second.deduplicated).toBe(true);
    expect(second.item.publicId).toBe(first.item.publicId);
    expect(await f.count("memory_items", "true")).toBe(1);
    expect(await f.countVersions()).toBe(1);
    expect(await f.count("outbox_events", "event_type = 'memory.item.written'")).toBe(1);
  });

  it("supersedes similar content with a new version (trigram >= 0.75)", async () => {
    const f = await fixture();
    const first = await f.write({ content: SIMILAR_A });
    const second = await f.write({ content: SIMILAR_B });
    if (!("item" in first) || !("conflict" in second)) throw new Error("unexpected result");
    expect(second.deduplicated).toBe(false);
    expect(second.conflict).toBe(true);
    expect(second.versionNo).toBe(2);
    expect(second.item.publicId).toBe(first.item.publicId);
    expect(second.item.content).toBe(SIMILAR_B);
    expect(second.item.contentHash).toBe(sha256(SIMILAR_B));
    const versions = await sql<{ version_no: number; status: string }>`
      select v.version_no, v.status from memory_versions v
      join memory_items m on m.id = v.memory_id
      where m.org_id = ${f.orgId} and m.public_id = ${first.item.publicId}
      order by v.version_no
    `.execute(db());
    expect(versions.rows.map((row) => [row.version_no, row.status])).toEqual([
      [1, "superseded"],
      [2, "active"],
    ]);
    expect(await f.count("memory_items", "status = 'active'")).toBe(1);
    // other memory_type never conflicts
    const other = await f.write({ content: SIMILAR_B, memoryType: "episodic" });
    expect("item" in other).toBe(true);
  });

  it("inherits the highest sensitivity from provenance markers", async () => {
    const f = await fixture();
    const viaSource = await f.write({
      content: "Alpha report deadline moved to Friday",
      provenance: { source_sensitivity: "confidential" },
    });
    const viaSources = await f.write({
      content: "Beta report deadline moved to Friday",
      sensitivity: "internal",
      provenance: { sources: [{ sensitivity: "restricted" }, { sensitivity: "banana" }] },
    });
    const invalidOnly = await f.write({
      content: "Gamma report deadline moved to Friday",
      provenance: { sensitivity: "banana", source_sensitivities: [42] },
    });
    const viaList = await f.write({
      content: "Delta report deadline moved to Friday",
      sensitivity: "confidential",
      provenance: { source_sensitivities: ["confidential", "internal"] },
    });
    const level = async (result: MemoryWriteResult): Promise<string> =>
      "item" in result ? result.item.sensitivity : "missing";
    expect(await level(viaSource)).toBe("confidential");
    expect(await level(viaSources)).toBe("restricted");
    expect(await level(invalidOnly)).toBe("internal");
    expect(await level(viaList)).toBe("confidential");
  });

  it("correct appends a version, rehashes and re-authorizes", async () => {
    const f = await fixture();
    const created = await f.write({ content: SIMILAR_A });
    if (!("item" in created)) throw new Error("unexpected result");
    const service = f.makeService();
    const corrected = await service.correct(f.actor, created.item.publicId, {
      content: "The user prefers dark mode in all IDEs",
      sensitivity: "confidential",
    });
    expect(corrected.content).toBe("The user prefers dark mode in all IDEs");
    expect(corrected.contentHash).toBe(sha256("The user prefers dark mode in all IDEs"));
    expect(corrected.sensitivity).toBe("confidential");
    const versions = await sql<{ version_no: number; status: string }>`
      select version_no, status from memory_versions
      where memory_id = ${corrected.id} order by version_no
    `.execute(db());
    expect(versions.rows.map((row) => [row.version_no, row.status])).toEqual([
      [1, "superseded"],
      [2, "active"],
    ]);
    expect(await f.count("outbox_events", "event_type = 'memory.item.corrected'")).toBe(1);
    // other actor cannot correct
    const otherActor: MemoryActor = {
      orgId: f.orgId,
      namespaceId: f.nsId,
      userId: f.otherUserId,
      namespacePublicId: f.nsPublicId,
    };
    await expectForbidden(service.correct(otherActor, created.item.publicId, { content: "hijacked" }));
    // unknown / forgotten ids are 404
    await expect(
      service.correct(f.actor, "nonexistent0", { content: "ghost content" }),
    ).rejects.toSatisfy((error: AppError) => error instanceof AppError && error.status === 404);
  });

  it("forgets items: tombstone, vector projection deleted, versions kept, no content in audit", async () => {
    const f = await fixture();
    const created = await f.write({ content: SIMILAR_A, scope: { scopeType: "namespace" } });
    if (!("item" in created)) throw new Error("unexpected result");
    const itemId = created.item.id;

    // seed a vector projection row for the current version
    const currentVersionId = Number(created.item.currentVersionId);
    expect(Number.isInteger(currentVersionId) && currentVersionId > 0).toBe(true);
    const profile = await sql<{ id: string }>`
      with provider as (
        insert into model_providers (public_id, org_id, name, base_url)
        values (${createId()}, ${f.orgId}, 'p', 'http://x') returning id
      )
      insert into model_profiles (public_id, org_id, provider_id, scene, model, dimensions)
      select ${createId()}, ${f.orgId}, provider.id, 'embedding', 'embed-m', 1024
      from provider returning id
    `.execute(db());
    await sql`
      insert into memory_vectors (memory_id, memory_version_id, profile_id, embedding)
      values (${itemId}, ${currentVersionId}, ${Number(profile.rows[0]?.id)}, ${dims(1024)}::vector)
    `.execute(db());

    const service = f.makeService();
    await service.forget(f.actor, created.item.publicId);

    const row = await f.itemRow(created.item.publicId);
    expect(row?.status).toBe("forgotten");
    expect(await f.countVersions()).toBe(1); // versions retained
    const vectors = await sql<{ one: number }>`select 1 as one from memory_vectors where memory_id = ${itemId}`.execute(db());
    expect(vectors.rows).toHaveLength(0); // projection deleted
    expect(await f.count("outbox_events", "event_type = 'memory.item.forgotten'")).toBe(1);
    // forgotten payload carries only the registered schema fields: no version row
    // id masquerading as version_no, no stale pre-forget status
    const forgottenEvent = await sql<{ payload: Record<string, unknown> }>`
      select payload from outbox_events
      where org_id = ${f.orgId} and event_type = 'memory.item.forgotten'
    `.execute(db());
    expect(Object.keys(forgottenEvent.rows[0]?.payload ?? {}).sort()).toEqual([
      "memory_id",
      "memory_type",
      "scope_type",
    ]);
    const audits = await sql<{ action: string; before: string; after: string }>`
      select action, "before"::text as before, "after"::text as after from audit_logs
      where org_id = ${f.orgId} and resource_type = 'memory_item' and action = 'memory.item.forgotten'
    `.execute(db());
    expect(audits.rows).toHaveLength(1);
    const serialized = `${audits.rows[0]?.before ?? ""}${audits.rows[0]?.after ?? ""}`;
    expect(serialized).not.toContain(SIMILAR_A);

    // unreadable after forget: list/recall exclude it, correct/forget 404
    const repository = new PostgresMemoryRepository(db());
    const listed = await repository.list(db(), {
      orgId: f.orgId,
      scopes: [{ scopeType: "namespace", subjectUserId: null, subjectAgentId: null, namespaceId: f.nsId }],
      limit: 10,
      offset: 0,
    });
    expect(listed.map((item) => item.publicId)).not.toContain(created.item.publicId);
    const recalled = await repository.recall(db(), {
      orgId: f.orgId,
      scopes: [{ scopeType: "namespace", subjectUserId: null, subjectAgentId: null, namespaceId: f.nsId }],
      query: "dark mode",
      limit: 10,
    });
    expect(recalled.map((entry) => entry.item.publicId)).not.toContain(created.item.publicId);
    await expect(service.forget(f.actor, created.item.publicId)).rejects.toSatisfy(
      (error: AppError) => error instanceof AppError && error.status === 404,
    );
    await expect(service.correct(f.actor, created.item.publicId, { content: SIMILAR_B })).rejects.toSatisfy(
      (error: AppError) => error instanceof AppError && error.status === 404,
    );
  });

  it("concurrent identical writes leave exactly one active item and version", async () => {
    const f = await fixture();
    const service = f.makeService();
    const input: WriteMemoryInput = { scope: { scopeType: "user" }, memoryType: "semantic", content: SIMILAR_A };
    const results = await Promise.all([service.write(f.actor, input), service.write(f.actor, input)]);
    expect(results.filter((r) => "deduplicated" in r && r.deduplicated)).toHaveLength(1);
    expect(results.filter((r) => "item" in r && !("deduplicated" in r && r.deduplicated))).toHaveLength(1);
    expect(await f.count("memory_items", "status = 'active'")).toBe(1);
    expect(await f.countVersions()).toBe(1);
  });

  it("concurrent correct calls append distinct versions (row lock precedes max+1)", async () => {
    const f = await fixture();
    const service = f.makeService();
    const created = await service.write(f.actor, {
      scope: { scopeType: "user" },
      memoryType: "semantic",
      content: SIMILAR_A,
    });
    if (!("item" in created)) throw new Error("unexpected result");
    const [first, second] = await Promise.all([
      service.correct(f.actor, created.item.publicId, { content: "Revision one of the editors note" }),
      service.correct(f.actor, created.item.publicId, { content: "Revision two of the editors note" }),
    ]);
    const versions = await sql<{ version_no: number; status: string }>`
      select version_no, status from memory_versions
      where memory_id = ${created.item.id} order by version_no
    `.execute(db());
    expect(versions.rows.map((row) => row.version_no)).toEqual([1, 2, 3]);
    expect(versions.rows.filter((row) => row.status === "active")).toHaveLength(1);
    expect(first.status).toBe("active");
    expect(second.status).toBe("active");
  });

  it("registers a catalog memory_space for namespace scope only, after commit", async () => {
    const f = await fixture();
    const catalog = fakeCatalog();
    const created = await f.write({ scope: { scopeType: "namespace" } }, { catalog: catalog.port });
    expect(catalog.calls).toHaveLength(1);
    expect(catalog.calls[0]).toMatchObject({
      orgId: f.orgId,
      namespaceId: f.nsId,
      assetType: "memory_space",
      ownerModule: "memory",
      ownerKey: f.nsPublicId,
      retentionClass: "memory_shared",
      sensitivity: "internal",
      createdBy: f.userId,
    });
    // dedupe re-hits re-register (idempotent) so a registerAsset that failed
    // after a previous commit recovers on retry; user scope never registers
    await f.write({ scope: { scopeType: "namespace" }, content: SIMILAR_A }, { catalog: catalog.port });
    expect(catalog.calls).toHaveLength(2);
    await f.write({ content: "personal note about lunch" }, { catalog: catalog.port });
    expect(catalog.calls).toHaveLength(2);
    // without a catalog the write still succeeds
    const noCatalog = await f.write({ scope: { scopeType: "namespace" }, content: SIMILAR_B });
    expect("item" in noCatalog).toBe(true);
    if (!("item" in created) || !("item" in noCatalog)) return;
  });

  it("lists and recalls active memories for readable scopes", async () => {
    const f = await fixture();
    const created = await f.write({ content: SIMILAR_A });
    if (!("item" in created)) throw new Error("unexpected result");
    const repository = new PostgresMemoryRepository(db());
    const scopes = [
      { scopeType: "user" as const, subjectUserId: f.userId, subjectAgentId: null, namespaceId: 0 },
      { scopeType: "namespace" as const, subjectUserId: null, subjectAgentId: null, namespaceId: f.nsId },
    ];
    const listed = await repository.list(db(), { orgId: f.orgId, scopes, limit: 10, offset: 0 });
    expect(listed.map((item) => item.publicId)).toContain(created.item.publicId);
    const recalled = await repository.recall(db(), { orgId: f.orgId, scopes, query: "dark mode editors", limit: 10 });
    expect(recalled.length).toBeGreaterThanOrEqual(1);
    expect(recalled[0]?.item.publicId).toBe(created.item.publicId);
    expect(recalled[0]?.score).toBeGreaterThan(0);
    // an unrelated user cannot list it
    const stranger = await repository.list(db(), {
      orgId: f.orgId,
      scopes: [{ scopeType: "user", subjectUserId: f.otherUserId, subjectAgentId: null, namespaceId: 0 }],
      limit: 10,
      offset: 0,
    });
    expect(stranger.map((item) => item.publicId)).not.toContain(created.item.publicId);
    // listExpirable only returns rows past expires_at
    expect(await repository.listExpirable(db(), new Date(), 10)).toHaveLength(0);
    await sql`update memory_items set expires_at = now() - interval '1 hour' where id = ${created.item.id}`.execute(db());
    const expirable = await repository.listExpirable(db(), new Date(), 10);
    expect(expirable.map((item) => item.publicId)).toContain(created.item.publicId);
  });
});
