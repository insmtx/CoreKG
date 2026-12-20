import { createHash } from "node:crypto";
import { sql } from "kysely";
import { beforeAll, expect, it } from "vitest";
import { AppError, createId, type Job } from "@corekg/framework";
import type { Agent, AgentDirectory } from "@corekg/chat";
import type { PermissionService, SensitivityGate, SensitivityLevel } from "@corekg/permission";
import {
  createMemoryEmbeddingGateway,
  createMemoryReembedHandler,
  MemoryEmbeddingService,
  MemoryRecallService,
  MemoryWriteService,
  MEMORY_REEMBED_JOB_TYPE,
  PostgresMemoryRepository,
  PostgresMemorySearch,
  PostgresMemoryVectorRepository,
  type MemoryActor,
  type MemoryEmbeddingGateway,
  type MemoryNamespaceAccess,
  type MemoryVectorRepository,
  type MemoryWriteServiceDeps,
  type ModelGatewayEmbeddingSource,
} from "../src/index.js";
import { describeDb, useTestDb } from "./support/db.js";

const sha256 = (value: string): string =>
  createHash("sha256").update(value, "utf8").digest("hex");

const DIMS = 1024;
/** One-hot vector: cosine similarity is 1 for equal indexes, 0 otherwise. */
const basis = (index: number): number[] =>
  Array.from({ length: DIMS }, (_, i) => (i === index ? 1 : 0));

const allow: MemoryNamespaceAccess = { require: async () => true };

function fakeDirectory(): AgentDirectory {
  return {
    async findByPublicId() {
      return undefined;
    },
    async exists() {
      return true;
    },
    async get(_orgId, agentId) {
      return { id: agentId, status: "active" } as Agent;
    },
  };
}

function fakeGate(): SensitivityGate {
  return {
    async requireRead() {
      /* row-level checks are not used by the read service */
    },
    async readScope() {
      return { levels: ["public", "internal"] as SensitivityLevel[], restrictedAllowIds: [] };
    },
  };
}

function fakePermission(readable: number[]): PermissionService {
  return {
    async readableNamespaceIds() {
      return readable;
    },
  } as unknown as PermissionService;
}

/** Deterministic embedding stub: content -> preset vector, optional hard failure. */
class FakeGateway implements MemoryEmbeddingGateway {
  vectors = new Map<string, number[]>();
  embedCalls: Array<{ orgId: number; texts: string[]; profileId?: number }> = [];
  primary: { id: number; dimensions: number } | undefined;
  fail = false;

  async primaryProfile(): Promise<{ id: number; dimensions: number } | undefined> {
    return this.primary;
  }

  async embed(orgId: number, texts: string[], profileId?: number): Promise<number[][]> {
    this.embedCalls.push({ orgId, texts, ...(profileId === undefined ? {} : { profileId }) });
    if (this.fail) throw new Error("gateway_down");
    return texts.map((text) => this.vectors.get(text) ?? basis(0));
  }
}

describeDb("memory embedding projection", () => {
  const db = useTestDb();
  let vectorReady = false;

  beforeAll(async () => {
    vectorReady = await new PostgresMemoryVectorRepository(db()).vectorAvailable();
  });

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
    const ns = await sql<{ id: string; public_id: string }>`
      insert into namespaces (public_id, org_id, name)
      values (${createId()}, ${orgId}, 'alpha') returning id, public_id
    `.execute(db());
    const nsId = Number(ns.rows[0]?.id);
    const provider = await sql<{ id: string }>`
      insert into model_providers (public_id, org_id, name, base_url)
      values (${createId()}, ${orgId}, ${`prov-${createId()}`}, 'http://embed.test') returning id
    `.execute(db());
    const providerId = Number(provider.rows[0]?.id);
    const profiles = await sql<{ id: string }>`
      insert into model_profiles (public_id, org_id, provider_id, scene, model, dimensions, is_primary)
      values
        (${createId()}, ${orgId}, ${providerId}, 'embedding', 'embed-a', ${DIMS}, true),
        (${createId()}, ${orgId}, ${providerId}, 'embedding', 'embed-b', ${DIMS}, false)
      returning id
    `.execute(db());
    const profileA = Number(profiles.rows[0]?.id);
    const profileB = Number(profiles.rows[1]?.id);

    /** Item + version chain; the last version is active and current. */
    const insertMemory = async (o: {
      content: string;
      status?: "active" | "superseded" | "archived" | "forgotten";
      staleVersions?: string[];
      userId?: number;
    }): Promise<{ itemId: number; versionId: number }> => {
      const publicId = createId();
      const items = await sql<{ id: string }>`
        insert into memory_items (
          public_id, org_id, namespace_id, scope_type, subject_user_id,
          memory_type, content, content_hash, sensitivity, status, retention_class, created_by
        ) values (
          ${publicId}, ${orgId}, 0, 'user', ${o.userId ?? userId}, 'semantic',
          ${o.content}, ${sha256(publicId)}, 'internal', ${o.status ?? "active"},
          'memory_semantic', ${userId}
        ) returning id
      `.execute(db());
      const itemId = Number(items.rows[0]?.id);
      const contents = [...(o.staleVersions ?? []), o.content];
      let currentVersionId = 0;
      for (const [index, content] of contents.entries()) {
        const versionPublicId = createId();
        const isCurrent = index === contents.length - 1;
        const rows = await sql<{ id: string }>`
          insert into memory_versions (public_id, memory_id, version_no, content, content_hash, status)
          values (${versionPublicId}, ${itemId}, ${index + 1}, ${content}, ${sha256(versionPublicId)},
            ${isCurrent ? "active" : "superseded"})
          returning id
        `.execute(db());
        if (isCurrent) currentVersionId = Number(rows.rows[0]?.id);
      }
      await sql`
        update memory_items set current_version_id = ${currentVersionId} where id = ${itemId}
      `.execute(db());
      return { itemId, versionId: currentVersionId };
    };

    const vectorRows = async (where: string): Promise<Array<Record<string, string>>> => {
      const rows = await sql<Record<string, string>>`
        select memory_id::text, memory_version_id::text, profile_id::text, embedding::text
        from memory_vectors
        where ${sql.raw(where)}
      `.execute(db());
      return rows.rows;
    };

    const gateway = new FakeGateway();
    gateway.primary = { id: profileA, dimensions: DIMS };
    const repository = new PostgresMemoryVectorRepository(db());
    const embedding = new MemoryEmbeddingService({ gateway, repository });
    const actor: MemoryActor = {
      orgId,
      namespaceId: nsId,
      userId,
      namespacePublicId: ns.rows[0]?.public_id ?? "ns",
    };
    const makeWrite = (overrides: Partial<MemoryWriteServiceDeps> = {}): MemoryWriteService =>
      new MemoryWriteService({
        db: db(),
        repository: new PostgresMemoryRepository(db()),
        namespaceAccess: allow,
        agentDirectory: fakeDirectory(),
        ...overrides,
      });

    return {
      orgId,
      userId,
      otherUserId,
      nsId,
      actor,
      profileA,
      profileB,
      gateway,
      repository,
      embedding,
      insertMemory,
      vectorRows,
      makeWrite,
      ready: async (): Promise<boolean> => vectorReady && (await repository.vectorAvailable()),
    };
  }

  // ------------------------------------------------------------- writeVectors

  it("writeVectors keeps one row per profile and is idempotent", async () => {
    const f = await fixture();
    if (!(await f.ready())) return; // pgvector unavailable in this environment
    const { itemId, versionId } = await f.insertMemory({ content: "dark mode" });
    const first = await f.embedding.writeVectors({
      orgId: f.orgId,
      memoryId: itemId,
      memoryVersionId: versionId,
      profileId: f.profileA,
      embedding: basis(0),
    });
    expect(first).toEqual({ written: true, skipped: false });
    await f.embedding.writeVectors({
      orgId: f.orgId,
      memoryId: itemId,
      memoryVersionId: versionId,
      profileId: f.profileB,
      embedding: basis(1),
    });
    const both = await f.vectorRows(`memory_id = ${itemId}`);
    expect(both).toHaveLength(2);
    expect(new Set(both.map((row) => row["profile_id"]))).toEqual(
      new Set([String(f.profileA), String(f.profileB)]),
    );
    // same (memory, version, profile) overwrites instead of duplicating
    await f.embedding.writeVectors({
      orgId: f.orgId,
      memoryId: itemId,
      memoryVersionId: versionId,
      profileId: f.profileA,
      embedding: basis(2),
    });
    const after = await f.vectorRows(`memory_id = ${itemId} and profile_id = ${f.profileA}`);
    expect(after).toHaveLength(1);
    await expect(
      f.embedding.writeVectors({
        orgId: f.orgId,
        memoryId: itemId,
        memoryVersionId: versionId,
        profileId: f.profileA,
        embedding: [Number.NaN],
      }),
    ).rejects.toMatchObject({ code: "invalid_argument" });
    await expect(
      f.embedding.writeVectors({
        orgId: f.orgId,
        memoryId: 0,
        memoryVersionId: versionId,
        profileId: f.profileA,
        embedding: basis(0),
      }),
    ).rejects.toMatchObject({ code: "invalid_argument" });
  });

  // ------------------------------------------------------------- recallVector

  it("recallVector defaults to the primary profile and isolates other profiles", async () => {
    const f = await fixture();
    if (!(await f.ready())) return;
    const own = await f.insertMemory({ content: "shared query text" });
    const other = await f.insertMemory({ content: "other profile only" });
    await f.embedding.writeVectors({
      orgId: f.orgId,
      memoryId: own.itemId,
      memoryVersionId: own.versionId,
      profileId: f.profileA,
      embedding: basis(3),
    });
    await f.embedding.writeVectors({
      orgId: f.orgId,
      memoryId: other.itemId,
      memoryVersionId: other.versionId,
      profileId: f.profileB,
      embedding: basis(0),
    });
    f.gateway.vectors.set("query", basis(0));
    const candidates = await f.embedding.recallVector({ actor: { orgId: f.orgId }, query: "query" });
    // profile B holds the closest vector but must not leak into an A-profile query
    expect(candidates?.map((candidate) => candidate.memoryId)).toEqual([own.itemId]);
    // explicit profile B finds its own row
    const explicit = await f.embedding.recallVector({
      actor: { orgId: f.orgId },
      query: "query",
      profileId: f.profileB,
    });
    expect(explicit?.map((candidate) => candidate.memoryId)).toEqual([other.itemId]);
    expect(explicit?.[0]?.similarity).toBeCloseTo(1, 6);
    // unknown profile: null, not an error
    expect(
      await f.embedding.recallVector({ actor: { orgId: f.orgId }, query: "query", profileId: 999_999 }),
    ).toBeNull();
    // no primary profile configured -> lexical-only (null)
    f.gateway.primary = undefined;
    expect(await f.embedding.recallVector({ actor: { orgId: f.orgId }, query: "query" })).toBeNull();
    await expect(f.embedding.recallVector({ actor: { orgId: f.orgId }, query: "" })).rejects.toThrow();
  });

  // ------------------------------------------------------------- rebuild

  it("rebuild covers active current versions only and is idempotent", async () => {
    const f = await fixture();
    if (!(await f.ready())) return;
    const a = await f.insertMemory({ content: "alpha fact" });
    const b = await f.insertMemory({ content: "beta fact" });
    const forgotten = await f.insertMemory({ content: "forgotten fact", status: "forgotten" });
    const archived = await f.insertMemory({ content: "archived fact", status: "archived" });
    const superseded = await f.insertMemory({ content: "dead item", status: "superseded" });
    const corrected = await f.insertMemory({ content: "new content", staleVersions: ["old content"] });
    f.gateway.vectors
      .set("alpha fact", basis(1))
      .set("beta fact", basis(2))
      .set("forgotten fact", basis(3))
      .set("archived fact", basis(4))
      .set("dead item", basis(5))
      .set("new content", basis(6))
      .set("old content", basis(7));

    const first = await f.embedding.rebuild({ orgId: f.orgId, profileId: f.profileA, batchSize: 2 });
    expect(first.embedded).toBe(2);
    expect(first.done).toBe(false);
    const rest = await f.embedding.rebuild({ orgId: f.orgId, profileId: f.profileA, batchSize: 100 });
    expect(rest.embedded).toBe(1);
    expect(rest.done).toBe(true);
    const rows = await f.vectorRows(`profile_id = ${f.profileA}`);
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map((row) => row["memory_id"]))).toEqual(
      new Set([String(a.itemId), String(b.itemId), String(corrected.itemId)]),
    );
    const versionIds = new Set(rows.map((row) => row["memory_version_id"]));
    expect(versionIds).toContain(String(corrected.versionId));
    // forgotten/archived/superseded items and superseded old versions are never (re)embedded
    expect(versionIds).not.toContain(String(forgotten.versionId));
    expect(versionIds).not.toContain(String(archived.versionId));
    expect(versionIds).not.toContain(String(superseded.versionId));
    const staleVersion = await sql<{ id: string }>`
      select id::text from memory_versions
      where memory_id = ${corrected.itemId} and status = 'superseded'
    `.execute(db());
    expect(versionIds).not.toContain(staleVersion.rows[0]?.id ?? "");

    const second = await f.embedding.rebuild({ orgId: f.orgId, profileId: f.profileA });
    expect(second).toEqual({ embedded: 0, skipped: 0, done: true });
    expect(await f.vectorRows(`profile_id = ${f.profileA}`)).toHaveLength(3);

    // rebuilding a new profile does not touch the old profile's rows
    const beforeA = await f.vectorRows(`profile_id = ${f.profileA}`);
    const forB = await f.embedding.rebuild({ orgId: f.orgId, profileId: f.profileB });
    expect(forB.done).toBe(true);
    expect(forB.embedded).toBe(3);
    const afterA = await f.vectorRows(`profile_id = ${f.profileA}`);
    expect(afterA).toEqual(beforeA);
  });

  it("rebuild counts invalid vectors as skipped without crashing", async () => {
    const f = await fixture();
    if (!(await f.ready())) return;
    await f.insertMemory({ content: "bad one" });
    await f.insertMemory({ content: "bad two" });
    // one over-long vector with a NaN entry, one empty result row
    const broken: MemoryEmbeddingGateway = {
      primaryProfile: () => f.gateway.primaryProfile(),
      embed: async () => [[...basis(1), Number.NaN], []],
    };
    const service = new MemoryEmbeddingService({ gateway: broken, repository: f.repository });
    const result = await service.rebuild({ orgId: f.orgId, profileId: f.profileA, batchSize: 2 });
    expect(result).toEqual({ embedded: 0, skipped: 2, done: false });
    expect(await f.vectorRows(`profile_id = ${f.profileA}`)).toHaveLength(0);
  });

  // ------------------------------------------------------------- write hook

  it("write hook indexes new items and versions but never fails the write", async () => {
    const f = await fixture();
    if (!(await f.ready())) return;
    const warnings: unknown[] = [];
    const write = f.makeWrite({
      embedding: f.embedding,
      logger: { warn: (obj: unknown) => warnings.push(obj) },
    });
    f.gateway.vectors.set("first content", basis(1));
    const result = await write.write(f.actor, {
      scope: { scopeType: "user" },
      memoryType: "semantic",
      content: "first content",
    });
    if ("skipped" in result || result.deduplicated !== false) throw new Error("expected fresh write");
    const vectors = await f.vectorRows(`memory_id = ${result.item.id}`);
    expect(vectors).toHaveLength(1);
    expect(vectors[0]?.["profile_id"]).toBe(String(f.profileA));
    expect(vectors[0]?.["memory_version_id"]).toBe(String(result.item.currentVersionId));

    f.gateway.vectors.set("second content", basis(2));
    const corrected = await write.correct(f.actor, result.item.publicId, { content: "second content" });
    const afterCorrect = await f.vectorRows(`memory_id = ${result.item.id}`);
    expect(afterCorrect).toHaveLength(2);
    expect(new Set(afterCorrect.map((row) => row["memory_version_id"]))).toEqual(
      new Set([String(result.item.currentVersionId), String(corrected.currentVersionId)]),
    );

    // hash-dedupe path (current content re-hit) must not trigger a new embedding call
    const callsBefore = f.gateway.embedCalls.length;
    const dupe = await write.write(f.actor, {
      scope: { scopeType: "user" },
      memoryType: "semantic",
      content: "second content",
    });
    if ("skipped" in dupe || dupe.deduplicated !== true) throw new Error("expected dedupe");
    expect(f.gateway.embedCalls.length).toBe(callsBefore);

    // gateway failure degrades silently; a write with no logger also passes
    f.gateway.fail = true;
    const degraded = await write.write(f.actor, {
      scope: { scopeType: "user" },
      memoryType: "semantic",
      content: "unembedded content",
    });
    if ("skipped" in degraded || degraded.deduplicated !== false) throw new Error("expected fresh write");
    expect(warnings).toHaveLength(1);
    expect(await f.vectorRows(`memory_id = ${degraded.item.id}`)).toHaveLength(0);

    const quiet = f.makeWrite({ embedding: f.embedding });
    const quietResult = await quiet.write(f.actor, {
      scope: { scopeType: "user" },
      memoryType: "semantic",
      content: "quiet content",
    });
    if ("skipped" in quietResult || quietResult.deduplicated !== false) {
      throw new Error("expected fresh write");
    }

    // no embedding dep at all: writes behave exactly as before
    const plain = f.makeWrite();
    const plainResult = await plain.write(f.actor, {
      scope: { scopeType: "user" },
      memoryType: "semantic",
      content: "plain content",
    });
    if ("skipped" in plainResult || plainResult.deduplicated !== false) {
      throw new Error("expected fresh write");
    }
  });

  // ------------------------------------------------------------- recall blend

  it("recall blends vector candidates through the scoped rejoin", async () => {
    const f = await fixture();
    if (!(await f.ready())) return;
    const visible = await f.insertMemory({ content: "visible memory" });
    const hidden = await f.insertMemory({ content: "hidden memory", userId: f.otherUserId });
    await f.embedding.writeVectors({
      orgId: f.orgId,
      memoryId: visible.itemId,
      memoryVersionId: visible.versionId,
      profileId: f.profileA,
      embedding: basis(3),
    });
    await f.embedding.writeVectors({
      orgId: f.orgId,
      memoryId: hidden.itemId,
      memoryVersionId: hidden.versionId,
      profileId: f.profileA,
      embedding: basis(0),
    });
    // query embeds to basis(0): the hidden (other-user) row is the nearest candidate
    f.gateway.vectors.set("query words", basis(0));
    const recall = new MemoryRecallService({
      db: db(),
      search: new PostgresMemorySearch(db()),
      namespaceAccess: allow,
      sensitivity: fakeGate(),
      permission: fakePermission([f.nsId]),
      agentDirectory: fakeDirectory(),
      vector: f.embedding,
    });
    const outcome = await recall.recall(f.actor, { query: "query words", topK: 5 });
    expect(outcome.vectorUsed).toBe(true);
    expect(outcome.degraded).toEqual([]);
    const ids = outcome.items.map((entry) => entry.item.id);
    expect(ids).toContain(visible.itemId);
    expect(ids).not.toContain(hidden.itemId);
    // candidates({orgId, query, limit}) adapts MemoryVectorRecallPort onto recallVector
    const candidates = await f.embedding.candidates({ orgId: f.orgId, query: "query words", limit: 5 });
    expect(candidates?.map((candidate) => candidate.memoryId)).toEqual([hidden.itemId, visible.itemId]);
  });

  // ------------------------------------------------------------- unavailable

  it("writeVectors/rebuild/recallVector degrade when vectors are unavailable", async () => {
    const f = await fixture();
    const calls: string[] = [];
    const deadRepo: MemoryVectorRepository = {
      vectorAvailable: async () => false,
      profileExists: async () => {
        calls.push("profileExists");
        return false;
      },
      upsertVector: async () => {
        calls.push("upsertVector");
      },
      findMissingForProfile: async () => {
        calls.push("findMissing");
        return [];
      },
      nearestForProfile: async () => {
        calls.push("nearest");
        return [];
      },
    };
    const service = new MemoryEmbeddingService({ gateway: f.gateway, repository: deadRepo });
    const write = await service.writeVectors({
      orgId: f.orgId,
      memoryId: 1,
      memoryVersionId: 1,
      profileId: f.profileA,
      embedding: basis(0),
    });
    expect(write).toEqual({ written: false, skipped: true, reason: "vector_unavailable" });
    expect(await service.rebuild({ orgId: f.orgId, profileId: f.profileA })).toEqual({
      embedded: 0,
      skipped: 0,
      done: true,
      reason: "vector_unavailable",
    });
    expect(await service.recallVector({ actor: { orgId: f.orgId }, query: "anything" })).toBeNull();
    expect(await service.candidates({ orgId: f.orgId, query: "anything", limit: 5 })).toBeNull();
    await service.indexItem({
      orgId: f.orgId,
      item: { id: 1, currentVersionId: 1, content: "x" } as never,
    });
    expect(calls).toEqual([]);
  });

  // ------------------------------------------------------------- handler

  it("reembed handler validates payloads and loops rebuild until done", async () => {
    expect(MEMORY_REEMBED_JOB_TYPE).toBe("memory_reembed");
    const inputs: Array<{ orgId: number; profileId: number; batchSize?: number }> = [];
    const results = [
      { embedded: 10, skipped: 0, done: false },
      { embedded: 4, skipped: 0, done: false },
    ];
    const handler = createMemoryReembedHandler({
      service: {
        async rebuild(input) {
          inputs.push(input);
          return results.shift() ?? { embedded: 0, skipped: 0, done: true };
        },
      },
    });
    await handler({ payload: { orgId: 5, profileId: 9, batchSize: 10 } } as Job);
    expect(inputs).toEqual([
      { orgId: 5, profileId: 9, batchSize: 10 },
      { orgId: 5, profileId: 9, batchSize: 10 },
      { orgId: 5, profileId: 9, batchSize: 10 },
    ]);

    // a non-progressing org (permanently skipped rows) stays bounded at 20 passes
    const stalled: number[] = [];
    await createMemoryReembedHandler({
      service: {
        async rebuild() {
          stalled.push(1);
          return { embedded: 0, skipped: 1, done: false };
        },
      },
    })({ payload: { orgId: 1, profileId: 1 } } as Job);
    expect(stalled).toHaveLength(20);

    for (const payload of [
      {},
      { orgId: 1 },
      { orgId: 0, profileId: 1 },
      { orgId: 1, profileId: 1, batchSize: -3 },
      { orgId: "5", profileId: 1 },
    ]) {
      await expect(
        createMemoryReembedHandler({
          service: { rebuild: async () => ({ embedded: 0, skipped: 0, done: true }) },
        })({ payload } as Job),
      ).rejects.toThrow();
    }
  });

  // ------------------------------------------------------------- adapter

  it("createMemoryEmbeddingGateway maps the model gateway and rejects bad vectors", async () => {
    const scenes: unknown[] = [];
    const embeds: Array<{ orgId: number; profileId: number; texts: string[] }> = [];
    const vectorsFor: Array<Array<number[] | null>> = [];
    const source: ModelGatewayEmbeddingSource = {
      async primaryProfile(_orgId, scene) {
        scenes.push(scene);
        return { id: 7, dimensions: 1024 };
      },
      async embed(request) {
        embeds.push(request);
        return { vectors: vectorsFor.shift() ?? request.texts.map(() => basis(0)), failedIndices: [] };
      },
    };
    const gateway = createMemoryEmbeddingGateway(source);
    expect(await gateway.primaryProfile(1)).toEqual({ id: 7, dimensions: 1024 });
    expect(scenes).toEqual(["embedding"]);
    expect(await gateway.embed(1, ["a", "b"])).toEqual([basis(0), basis(0)]);
    expect(embeds[0]).toEqual({ orgId: 1, profileId: 7, texts: ["a", "b"] });
    vectorsFor.push([basis(0), basis(1)]);
    expect(await gateway.embed(1, ["a", "b"], 8)).toEqual([basis(0), basis(1)]);
    expect(embeds[1]).toEqual({ orgId: 1, profileId: 8, texts: ["a", "b"] });

    vectorsFor.push([[1, 2], basis(1)]);
    await expect(gateway.embed(1, ["a", "b"])).rejects.toMatchObject({
      code: "embedding_dimension_mismatch",
    });
    vectorsFor.push([null, basis(1)]);
    await expect(gateway.embed(1, ["a", "b"])).rejects.toMatchObject({ code: "embedding_failed" });

    const bare: ModelGatewayEmbeddingSource = {
      async primaryProfile() {
        return undefined;
      },
      async embed(request) {
        return { vectors: request.texts.map(() => basis(0)), failedIndices: [] };
      },
    };
    const bareGateway = createMemoryEmbeddingGateway(bare);
    expect(await bareGateway.primaryProfile(1)).toBeUndefined();
    await expect(bareGateway.embed(1, ["a"])).rejects.toBeInstanceOf(AppError);
    // explicit profile still embeds without a primary
    expect(await bareGateway.embed(1, ["a"], 4)).toEqual([basis(0)]);
  });
});
