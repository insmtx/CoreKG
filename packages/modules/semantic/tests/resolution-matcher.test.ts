import { describe, expect, it, vi } from "vitest";
import { ConsumerRegistry, type NamespacePluginGate } from "@corekg/framework";
import type { EventEnvelope } from "@corekg/contracts";
import type { Id } from "@corekg/shared";
import {
  ResolutionMatcher,
  type ResolutionEmbeddingLookup,
  type ResolutionLlmDeps,
  type ResolutionMatchDataPort,
} from "../src/application/resolution-matcher.js";
import { ResolutionGenerationService } from "../src/application/resolution-generation.js";
import { registerResolutionConsumers } from "../src/application/resolution-consumers.js";
import type { OntologyResolverPort } from "../src/application/ontology-resolver.js";
import type {
  ResolutionRepository,
  ResolutionScope,
  ResolutionTransactions,
  UpsertCandidateInput,
} from "../src/application/resolution-ports.js";
import type { EntityRepository } from "../src/application/ports.js";
import type { GraphDirectory } from "../src/infrastructure/graph-directory.js";
import {
  applyLlmJudgment,
  bestLayer,
  canonicalJson,
  cosineSimilarity,
  decideCandidateUpsert,
  matchInputHash,
  roundScore,
  type CandidateExplanation,
  type MatchEntitySnapshot,
  type NeighborRef,
} from "../src/domain/resolution-match.js";
import type { ResolvedOntologyView } from "../src/domain/ontology-resolution.js";
import { fakeAliasMethods } from "./support/entity-repo.js";

const source = { layer: "platform" as const, familyId: null, ontologyVersionId: 1, version: 1 };

const view: ResolvedOntologyView = {
  schemaVersion: 2,
  classes: [
    {
      key: "person",
      name: "Person",
      description: "",
      parentKey: null,
      inherited: false,
      deprecated: false,
      source,
      properties: [
        { key: "email", name: "email", type: "string", required: false, enumValues: null, isIdentifier: true, source },
        { key: "city", name: "city", type: "string", required: false, enumValues: null, isIdentifier: false, source },
        { key: "note", name: "note", type: "string", required: false, enumValues: null, isIdentifier: false, source },
      ],
    },
  ],
  relations: [
    { key: "employed_by", name: "EMPLOYED_BY", subjectClassKey: null, objectClassKey: null, matchWeight: 2, excludesMatching: false, source, inherited: false },
    { key: "knows", name: "KNOWS", subjectClassKey: null, objectClassKey: null, matchWeight: 1, excludesMatching: false, source, inherited: false },
    { key: "blocked", name: "BLOCKED", subjectClassKey: null, objectClassKey: null, matchWeight: 1, excludesMatching: true, source, inherited: false },
  ],
  rules: [],
  members: [],
};

function snapshot(id: number, overrides: Partial<MatchEntitySnapshot> = {}): MatchEntitySnapshot {
  return {
    id,
    classId: 10,
    classKey: "person",
    canonicalName: `e${id}`,
    normalizedName: `e${id}`,
    aliases: [],
    properties: {},
    status: "published",
    mergedInto: null,
    description: "",
    ...overrides,
  };
}

function ontologyStub(resolved: ResolvedOntologyView | undefined = view): OntologyResolverPort {
  return {
    resolveEffective: async () => {
      if (resolved === undefined) throw new Error("graph has no ontology binding");
      return { eovId: 1, contentHash: "eov-content-hash", resolvedView: resolved };
    },
    resolveClass: async () => undefined,
    resolveProperty: async () => undefined,
    resolveRelation: async () => undefined,
    validateClassValue: async () => ({ ok: true, errors: [] }),
  };
}

interface FakeData extends ResolutionMatchDataPort {
  entities: Map<Id, MatchEntitySnapshot>;
  neighbors: Map<Id, NeighborRef[]>;
}

function fakeData(snapshots: MatchEntitySnapshot[], neighbors: Array<[Id, NeighborRef[]]> = []): FakeData {
  return {
    entities: new Map(snapshots.map((entity) => [entity.id, entity])),
    neighbors: new Map(neighbors),
    async entitySnapshot({ entityId }) {
      return this.entities.get(entityId);
    },
    async publishedNeighbors({ entityId }) {
      return this.neighbors.get(entityId) ?? [];
    },
    async relationEndpoints() {
      return undefined;
    },
  };
}

function fakeLlm(
  content: string,
  profileId: Id | null = 77,
  actualProfileId?: Id,
): ResolutionLlmDeps & { calls: Array<Record<string, unknown>> } {
  const calls: Array<Record<string, unknown>> = [];
  return {
    calls,
    gateway: {
      async chat(input) {
        calls.push(input as unknown as Record<string, unknown>);
        return { content, ...(actualProfileId === undefined ? {} : { profileId: actualProfileId }) };
      },
    },
    profiles: {
      async primaryProfile() {
        return profileId === null ? undefined : { id: profileId };
      },
    },
  };
}

const llmSame = JSON.stringify({
  decision: "same",
  confidence: 0.9,
  supporting_evidence: ["same city"],
  contradicting_evidence: [],
  reason: "likely the same person",
});

function match(
  data: FakeData,
  options: {
    stage?: "sync" | "async";
    embeddings?: ResolutionEmbeddingLookup;
    llm?: ResolutionLlmDeps;
    ontology?: OntologyResolverPort;
  } = {},
): Promise<CandidateExplanation | undefined> {
  const matcher = new ResolutionMatcher({
    data,
    ontology: options.ontology ?? ontologyStub(),
    ...(options.embeddings === undefined ? {} : { embeddings: options.embeddings }),
    ...(options.llm === undefined ? {} : { llm: options.llm }),
  });
  return matcher.match({
    orgId: 1,
    namespaceId: 2,
    graphId: 5,
    entityAId: 1,
    entityBId: 2,
    stage: options.stage ?? "sync",
  });
}

describe("resolution cascade (domain + matcher)", () => {
  it("layer 1 exact_name requires both entities live", async () => {
    const alice = { canonicalName: "Alice", normalizedName: "alice" };
    const hit = await match(fakeData([snapshot(1, alice), snapshot(2, alice)]));
    expect(hit).toMatchObject({ method: "exact_name", score: 1 });

    for (const dead of [
      snapshot(2, { ...alice, mergedInto: 1, status: "merged" }),
      snapshot(2, { ...alice, status: "deprecated" }),
      snapshot(2, { ...alice, status: "rejected" }),
    ]) {
      await expect(match(fakeData([snapshot(1, alice), dead]))).resolves.toBeUndefined();
    }
  });

  it("layer 2 alias matches canonical↔alias and alias↔alias, legacy null class allowed", async () => {
    const canonicalAlias = await match(
      fakeData([
        snapshot(1, { canonicalName: "Alice", normalizedName: "alice" }),
        snapshot(2, { canonicalName: "Bob", normalizedName: "bob", aliases: ["alice"] }),
      ]),
    );
    expect(canonicalAlias).toMatchObject({ method: "alias", score: 0.95 });
    expect(canonicalAlias?.layers[1]?.evidence.join(" ")).toContain("alice");

    const aliasAlias = await match(
      fakeData([snapshot(1, { aliases: ["ali"] }), snapshot(2, { aliases: ["ali"] })]),
    );
    expect(aliasAlias).toMatchObject({ method: "alias", score: 0.95 });

    const legacyNull = await match(
      fakeData([
        snapshot(1, { canonicalName: "Alice", normalizedName: "alice" }),
        snapshot(2, { classKey: null, classId: 99, canonicalName: "Bob", normalizedName: "bob", aliases: ["alice"] }),
      ]),
    );
    expect(legacyNull).toMatchObject({ method: "alias" });
  });

  it("identifier property agreement beats normal-property agreement", async () => {
    const identifier = await match(
      fakeData([snapshot(1, { properties: { email: "a@b.c" } }), snapshot(2, { properties: { email: "a@b.c" } })]),
    );
    const normal = await match(
      fakeData([snapshot(1, { properties: { city: "paris" } }), snapshot(2, { properties: { city: "paris" } })]),
    );
    expect(identifier).toMatchObject({ method: "property", score: 0.97 });
    expect(normal).toMatchObject({ method: "property", score: 0.6 });
    expect(identifier!.score).toBeGreaterThan(normal!.score);
  });

  it("normal properties alone never reach high confidence", async () => {
    const result = await match(
      fakeData([
        snapshot(1, { properties: { city: "paris", note: "x", email: "" } }),
        snapshot(2, { properties: { city: "paris", note: "x", email: "" } }),
      ]),
    );
    expect(result!.score).toBeLessThan(0.9);
  });

  it("conflicting property values subtract score and land in negative evidence", async () => {
    const identifierConflict = await match(
      fakeData([
        snapshot(1, { properties: { email: "a@b.c", city: "paris" } }),
        snapshot(2, { properties: { email: "z@b.c", city: "paris" } }),
      ]),
    );
    expect(identifierConflict!.score).toBeLessThan(0.9);
    expect(identifierConflict!.negativeEvidence).toContain("identifier property 'email' conflicts");

    const normalConflict = await match(
      fakeData([
        snapshot(1, { properties: { city: "paris", note: "x" } }),
        snapshot(2, { properties: { city: "paris", note: "y" } }),
      ]),
    );
    // 0.6 base (one agreement) minus 0.15 for the conflict.
    expect(normalConflict!.score).toBe(0.45);
    expect(normalConflict!.negativeEvidence).toContain("property 'note' conflicts");
  });

  it("layer 5 weights neighbors by relation match_weight", async () => {
    const neighbors: Array<[Id, NeighborRef[]]> = [
      [1, [{ relationKey: "employed_by", neighborId: 100 }, { relationKey: "knows", neighborId: 200 }]],
      [2, [{ relationKey: "employed_by", neighborId: 100 }, { relationKey: "knows", neighborId: 300 }]],
    ];
    const weighted = await match(fakeData([snapshot(1), snapshot(2)], neighbors), { stage: "async" });
    // intersection weight 2, union weight 4 -> 0.5 meets the default threshold.
    expect(weighted).toMatchObject({ method: "neighbor", score: 0.5 });

    // Without the weight-2 policy the same sets score 1/3 and miss the threshold.
    const unweighted = await match(fakeData([snapshot(1), snapshot(2)], neighbors), {
      stage: "async",
      ontology: ontologyStub({ ...view, relations: [] }),
    });
    expect(unweighted).toBeUndefined();
  });

  it("excluded relation types are negative evidence, never positive", async () => {
    const neighbors: Array<[Id, NeighborRef[]]> = [
      [1, [{ relationKey: "employed_by", neighborId: 100 }, { relationKey: "blocked", neighborId: 100 }]],
      [2, [{ relationKey: "employed_by", neighborId: 100 }, { relationKey: "blocked", neighborId: 100 }]],
    ];
    const result = await match(fakeData([snapshot(1), snapshot(2)], neighbors), { stage: "async" });
    expect(result).toMatchObject({ method: "neighbor", score: 0.9 });
    expect(result!.negativeEvidence).toContain("excluded relation type 'blocked' present on both entities");

    const onlyExcluded = await match(
      fakeData([snapshot(1), snapshot(2)], [
        [1, [{ relationKey: "blocked", neighborId: 100 }]],
        [2, [{ relationKey: "blocked", neighborId: 100 }]],
      ]),
      { stage: "async" },
    );
    expect(onlyExcluded).toBeUndefined();
  });

  it("layer 4 embedding hits at cosine >= 0.86 and degrades without a lookup", async () => {
    const embeddings: ResolutionEmbeddingLookup = {
      vector: async (entityId) => (entityId === 1 ? [1, 0] : [0.9, 0.1]),
    };
    const hit = await match(fakeData([snapshot(1), snapshot(2)]), { stage: "async", embeddings });
    expect(hit).toMatchObject({ method: "embedding" });
    expect(hit!.score).toBeGreaterThanOrEqual(0.86);

    const low = await match(fakeData([snapshot(1), snapshot(2)]), {
      stage: "async",
      embeddings: { vector: async (entityId) => (entityId === 1 ? [1, 0] : [0, 1]) },
    });
    expect(low).toBeUndefined();

    const degraded = await match(fakeData([snapshot(1, { properties: { city: "paris" } }), snapshot(2, { properties: { city: "paris" } })]), {
      stage: "async",
    });
    expect(degraded).toMatchObject({ method: "property" });
    expect(degraded!.degraded).toContain("embedding_lookup_unavailable");
    expect(degraded!.layers.find((layer) => layer.layer === 4)?.skippedReason).toBe("embedding_lookup_unavailable");
  });

  it("sync stage defers layers 4-6 to the async job", async () => {
    const result = await match(fakeData([snapshot(1, { properties: { city: "paris" } }), snapshot(2, { properties: { city: "paris" } })]));
    for (const layer of [4, 5, 6]) {
      expect(result!.layers.find((item) => item.layer === layer)?.skippedReason).toBe("async_stage");
    }
  });

  it("layer 6 runs only in the 0.60-0.90 band with scene extraction at temperature 0", async () => {
    const llm = fakeLlm(llmSame);
    const data = fakeData([snapshot(1, { properties: { city: "paris" } }), snapshot(2, { properties: { city: "paris" } })]);
    const result = await match(data, { stage: "async", llm });
    expect(llm.calls).toHaveLength(1);
    expect(llm.calls[0]).toMatchObject({ scene: "extraction", temperature: 0, orgId: 1 });
    expect(result).toMatchObject({ method: "llm", score: 0.69, modelProfileId: 77, promptVersion: "v2" });
    expect(result!.llm).toMatchObject({ decision: "same", supportingEvidence: ["same city"] });

    // Alias 0.95 is outside the band: no gateway call.
    const aliasLlm = fakeLlm(llmSame);
    const alias = await match(
      fakeData([snapshot(1, { aliases: ["x"] }), snapshot(2, { aliases: ["x"] })]),
      { stage: "async", llm: aliasLlm },
    );
    expect(aliasLlm.calls).toHaveLength(0);
    expect(alias).toMatchObject({ method: "alias", score: 0.95 });
  });

  it("LLM judgment adjusts the score deterministically", () => {
    const judgment = { decision: "same" as const, confidence: 0.9, supportingEvidence: [], contradictingEvidence: [], reason: "" };
    expect(applyLlmJudgment(0.7, judgment)).toBe(0.79);
    expect(applyLlmJudgment(0.7, { ...judgment, decision: "different" })).toBe(0.07);
    expect(applyLlmJudgment(0.7, { ...judgment, decision: "uncertain" })).toBe(0.7);
  });

  it("malformed LLM output degrades instead of crashing or persisting a judgment", async () => {
    for (const content of ["not json", JSON.stringify({ decision: "same", confidence: 0.9 }), "```json\n{\"decision\":\"maybe\"}\n```"]) {
      const result = await match(
        fakeData([snapshot(1, { properties: { city: "paris" } }), snapshot(2, { properties: { city: "paris" } })]),
        { stage: "async", llm: fakeLlm(content) },
      );
      expect(result).toMatchObject({ method: "property", score: 0.6, modelProfileId: null, promptVersion: null });
      expect(result!.degraded).toContain("llm_output_invalid");
      expect(result!.llm).toBeNull();
    }
  });

  it("missing gateway or profile degrades and keeps deterministic layers", async () => {
    const data = fakeData([snapshot(1, { properties: { city: "paris" } }), snapshot(2, { properties: { city: "paris" } })]);
    const noGateway = await match(data, { stage: "async" });
    expect(noGateway).toMatchObject({ method: "property", score: 0.6 });
    expect(noGateway!.degraded).toContain("llm_gateway_unavailable");

    const noProfile = await match(data, { stage: "async", llm: fakeLlm(llmSame, null) });
    expect(noProfile).toMatchObject({ method: "property", score: 0.6 });
    expect(noProfile!.degraded).toContain("model_not_configured");
  });

  it("gateway failures degrade without crashing", async () => {
    const result = await match(
      fakeData([snapshot(1, { properties: { city: "paris" } }), snapshot(2, { properties: { city: "paris" } })]),
      {
        stage: "async",
        llm: {
          gateway: { chat: async () => { throw new Error("model_not_configured"); } },
          profiles: { primaryProfile: async () => ({ id: 77 }) },
        },
      },
    );
    expect(result).toMatchObject({ method: "property", score: 0.6 });
    expect(result!.degraded).toContain("llm_gateway_error");
  });

  it("persists the actual fallback profile, not the primary lookup", async () => {
    const data = () => fakeData([snapshot(1, { properties: { city: "paris" } }), snapshot(2, { properties: { city: "paris" } })]);
    const fallback = await match(data(), { stage: "async", llm: fakeLlm(llmSame, 77, 88) });
    expect(fallback).toMatchObject({ method: "llm", modelProfileId: 88, promptVersion: "v2" });
    const primary = await match(data(), { stage: "async", llm: fakeLlm(llmSame, 77) });
    expect(primary).toMatchObject({ modelProfileId: 77 });
    expect(fallback!.matchInputHash).not.toBe(primary!.matchInputHash);
  });

  it("snapshot hash reproduces from the same inputs and changes with them", async () => {
    const data = () => fakeData([snapshot(1, { properties: { city: "paris" } }), snapshot(2, { properties: { city: "paris" } })]);
    const first = await match(data(), { stage: "async", llm: fakeLlm(llmSame) });
    const second = await match(data(), { stage: "async", llm: fakeLlm(llmSame) });
    expect(first!.matchInputHash).toBe(second!.matchInputHash);
    expect(first!.matcherVersion).toBe("v1");

    const changed = await match(
      fakeData([
        snapshot(1, { properties: { city: "paris" } }),
        snapshot(2, { properties: { city: "paris" }, description: "a different description" }),
      ]),
      { stage: "async", llm: fakeLlm(llmSame) },
    );
    expect(changed!.matchInputHash).not.toBe(first!.matchInputHash);

    const otherProfile = await match(data(), { stage: "async", llm: fakeLlm(llmSame, 78) });
    expect(otherProfile!.matchInputHash).not.toBe(first!.matchInputHash);

    // Entity order does not change the hash.
    const a = snapshot(1);
    const b = snapshot(2);
    const base = { ontologyContentHash: "h", thresholds: { embedding: 0.86, neighbor: 0.5 } };
    expect(matchInputHash({ entities: [a, b], ...base })).toBe(matchInputHash({ entities: [b, a], ...base }));
  });
});

describe("pure scoring helpers", () => {
  it("cosine, canonical json and score rounding", () => {
    expect(cosineSimilarity([1, 0], [0, 1])).toBe(0);
    expect(cosineSimilarity([1, 0], [1, 0])).toBe(1);
    expect(cosineSimilarity([], [])).toBe(0);
    expect(canonicalJson({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
    expect(canonicalJson({ z: { b: 1, a: 2 }, a: [3, 1] })).toBe('{"a":[3,1],"z":{"a":2,"b":1}}');
    expect(roundScore(0.12345)).toBe(0.123);
    expect(roundScore(1.2)).toBe(1);
  });

  it("cascade picks the highest score and breaks ties by lower layer", () => {
    expect(
      bestLayer([
        { layer: 3, method: "property", score: 0.7, evidence: [] },
        { layer: 2, method: "alias", score: 0.7, evidence: [] },
        { layer: 5, method: "neighbor", score: 0.9, evidence: [] },
      ]),
    ).toEqual({ method: "neighbor", score: 0.9 });
    expect(
      bestLayer([
        { layer: 3, method: "property", score: 0.7, evidence: [] },
        { layer: 2, method: "alias", score: 0.7, evidence: [] },
      ]),
    ).toEqual({ method: "alias", score: 0.7 });
    expect(bestLayer([{ layer: 1, method: "exact_name", score: null, evidence: [] }])).toBeUndefined();
  });

  it("repeat hits keep the higher score/layer; rejected only revives with force", () => {
    const existing = { score: 0.7, method: "property", status: "proposed" };
    expect(decideCandidateUpsert(undefined, { score: 0.6, method: "property" }, false)).toBe("created");
    expect(decideCandidateUpsert(existing, { score: 0.9, method: "alias" }, false)).toBe("updated");
    expect(decideCandidateUpsert(existing, { score: 0.7, method: "alias" }, false)).toBe("updated");
    expect(decideCandidateUpsert(existing, { score: 0.7, method: "neighbor" }, false)).toBe("skipped");
    expect(decideCandidateUpsert(existing, { score: 0.6, method: "exact_name" }, false)).toBe("skipped");
    const rejected = { ...existing, status: "rejected" };
    expect(decideCandidateUpsert(rejected, { score: 1, method: "exact_name" }, false)).toBe("skipped");
    expect(decideCandidateUpsert(rejected, { score: 1, method: "exact_name" }, true)).toBe("updated");
    // Accepted rows keep their decision and explanation; regeneration never rewrites them.
    const accepted = { ...existing, status: "accepted" };
    expect(decideCandidateUpsert(accepted, { score: 1, method: "exact_name" }, false)).toBe("skipped");
    expect(decideCandidateUpsert(accepted, { score: 1, method: "exact_name" }, true)).toBe("skipped");
  });
});

function envelope(eventType: string, payload: unknown): EventEnvelope {
  return {
    event_id: "evt1",
    event_type: eventType,
    event_version: 1,
    aggregate_type: "entity",
    aggregate_id: "1",
    aggregate_version: 1,
    org_id: "1",
    namespace_id: "2",
    occurred_at: "2026-12-27T00:00:00Z",
    trace_id: "trace1",
    payload,
  };
}

describe("resolution event consumers", () => {
  it("entity/relation events trigger regeneration for the affected entities", async () => {
    const registry = new ConsumerRegistry();
    const entityCalls: Array<{ orgId: number; namespaceId: number; entityId: number }> = [];
    const relationCalls: Array<{ relationId: number }> = [];
    registerResolutionConsumers(registry, {
      trigger: {
        entityChanged: async (input) => { entityCalls.push(input); },
        relationChanged: async (input) => { relationCalls.push(input); },
      },
    });
    const dispatch = async (event: EventEnvelope) => {
      for (const consumer of registry.consumersFor(event.event_type)) {
        await consumer.handler(event);
      }
    };
    await dispatch(envelope("entity.created", { entity_id: "11" }));
    await dispatch(envelope("entity.updated", { entity_id: "12" }));
    await dispatch(envelope("entity.merged", { source_entity_id: "13", target_entity_id: "14" }));
    await dispatch(envelope("relation.created", { relation_id: "21" }));
    await dispatch(envelope("relation.updated", { relation_id: "22" }));
    await dispatch(envelope("relation.deleted", { relation_id: "23" }));
    expect(entityCalls.map((call) => call.entityId)).toEqual([11, 12, 13, 14]);
    expect(entityCalls[0]).toMatchObject({ orgId: 1, namespaceId: 2 });
    expect(relationCalls.map((call) => call.relationId)).toEqual([21, 22, 23]);
  });

  it("respects the semantic.graph gate and fails closed on malformed payloads", async () => {
    const registry = new ConsumerRegistry();
    const trigger = { entityChanged: vi.fn(async () => undefined), relationChanged: vi.fn(async () => undefined) };
    const disabled: NamespacePluginGate = {
      isEnabled: async () => false,
      isAnyEnabled: async () => false,
      requireEnabled: async () => undefined,
    };
    registerResolutionConsumers(registry, { trigger, gate: disabled });
    await registry.consumersFor("entity.created")[0]!.handler(envelope("entity.created", { entity_id: "11" }));
    expect(trigger.entityChanged).not.toHaveBeenCalled();

    const open = new ConsumerRegistry();
    registerResolutionConsumers(open, { trigger });
    await expect(
      open.consumersFor("entity.created")[0]!.handler(envelope("entity.created", {})),
    ).rejects.toThrow();
    await expect(
      open.consumersFor("entity.created")[0]!.handler(envelope("entity.created", { entity_id: "abc" })),
    ).rejects.toThrow();
  });
});

function fakeResolutionRepo(overrides: Partial<ResolutionRepository> = {}): ResolutionRepository & {
  upserts: UpsertCandidateInput[];
  mergedCalls: number;
  pairFilters: Array<Id | undefined>;
} {
  const upserts: UpsertCandidateInput[] = [];
  const pairFilters: Array<Id | undefined> = [];
  const repo = {
    upserts,
    mergedCalls: 0,
    pairFilters,
    listCandidates: async () => [],
    findCandidate: async () => undefined,
    listBlockingPairs: async (_orgId: Id, _namespaceId: Id, entityId?: Id) => {
      pairFilters.push(entityId);
      return [{ entityA: 1, entityB: 2 }];
    },
    upsertCandidate: async (input: UpsertCandidateInput) => {
      upserts.push(input);
      return "created" as const;
    },
    markCandidate: async () => undefined,
    setMergedInto: async () => {
      repo.mergedCalls += 1;
      return true;
    },
    insertMerge: async () => {
      repo.mergedCalls += 1;
    },
    insertSplit: async () => undefined,
    findByName: async () => [],
    ...overrides,
  };
  return repo;
}

function fakeTransactions(repo: ResolutionRepository): ResolutionTransactions {
  const entities = {
    findById: async () => undefined,
    ...fakeAliasMethods(),
  } as unknown as EntityRepository;
  const scope: ResolutionScope = { resolutions: repo, entities };
  return {
    run: (fn) => fn(scope),
    runExclusive: (_namespaceId, fn) => fn(scope),
  };
}

const graphDirectory: GraphDirectory = {
  find: async () => undefined,
  findById: async (id) => ({ id, orgId: 1, namespaceId: 2, ontologyId: 3, status: "active" }),
  findByNamespace: async () => ({ id: 5, orgId: 1, namespaceId: 2, ontologyId: 3, status: "active" }),
  findBySpace: async () => undefined,
};

describe("ResolutionGenerationService", () => {
  it("generates proposed candidates and never merges (stage 1)", async () => {
    const repo = fakeResolutionRepo();
    const enqueued: Array<{ graphId: Id; entityId: Id; namespaceId: Id }> = [];
    const data = fakeData([
      snapshot(1, { canonicalName: "Alice", normalizedName: "alice" }),
      snapshot(2, { canonicalName: "ALICE", normalizedName: "alice" }),
    ]);
    const generation = new ResolutionGenerationService({
      transactions: fakeTransactions(repo),
      matcher: new ResolutionMatcher({ data, ontology: ontologyStub() }),
      graphs: graphDirectory,
      data,
      enqueuer: {
        submit: async (input) => {
          enqueued.push(input);
          return { created: true };
        },
      },
    });

    const result = await generation.generate({ orgId: 1, namespaceId: 2 });
    expect(result).toEqual({ created: 1, updated: 0, skipped: 0, queued: true });
    expect(repo.upserts).toHaveLength(1);
    expect(repo.upserts[0]).toMatchObject({ entityA: 1, entityB: 2, force: false });
    expect(repo.upserts[0]!.explanation.method).toBe("exact_name");
    expect(repo.upserts[0]!.explanation.matcherVersion).toBe("v1");
    // No auto-merge: generation never touches merged_into or merge audits.
    expect(repo.mergedCalls).toBe(0);
    expect(enqueued).toEqual([{ orgId: 1, namespaceId: 2, graphId: 5, entityId: 0 }]);
  });

  it("entityChanged scopes pairs to the entity and enqueues its async stage", async () => {
    const repo = fakeResolutionRepo();
    const enqueued: Array<{ entityId: Id }> = [];
    const data = fakeData([snapshot(1), snapshot(2)]);
    const generation = new ResolutionGenerationService({
      transactions: fakeTransactions(repo),
      matcher: new ResolutionMatcher({ data, ontology: ontologyStub() }),
      graphs: graphDirectory,
      data,
      enqueuer: { submit: async (input) => { enqueued.push(input); return { created: true }; } },
    });
    await generation.entityChanged({ orgId: 1, namespaceId: 2, entityId: 1 });
    expect(repo.pairFilters).toEqual([1]);
    expect(enqueued).toEqual([{ orgId: 1, namespaceId: 2, graphId: 5, entityId: 1 }]);
  });

  it("relationChanged regenerates both endpoints", async () => {
    const repo = fakeResolutionRepo();
    const data = fakeData([snapshot(1), snapshot(2)]);
    data.relationEndpoints = async () => ({ subjectId: 1, objectId: 2 });
    const generation = new ResolutionGenerationService({
      transactions: fakeTransactions(repo),
      matcher: new ResolutionMatcher({ data, ontology: ontologyStub() }),
      graphs: graphDirectory,
      data,
    });
    await generation.relationChanged({ orgId: 1, namespaceId: 2, relationId: 21 });
    expect(repo.pairFilters).toEqual([1, 2]);
  });

  it("matches outside the exclusive lock; only upserts are serialized", async () => {
    const repo = fakeResolutionRepo();
    const order: string[] = [];
    const data = fakeData([
      snapshot(1, { properties: { city: "paris" } }),
      snapshot(2, { properties: { city: "paris" } }),
    ]);
    const llm = fakeLlm(llmSame);
    const chat = llm.gateway.chat.bind(llm.gateway);
    llm.gateway.chat = async (input) => {
      order.push("llm");
      return chat(input);
    };
    const entities = { findById: async () => undefined, ...fakeAliasMethods() } as unknown as EntityRepository;
    const scope: ResolutionScope = { resolutions: repo, entities };
    const generation = new ResolutionGenerationService({
      transactions: {
        run: (fn) => {
          order.push("read");
          return fn(scope);
        },
        runExclusive: (_namespaceId, fn) => {
          order.push("lock");
          return fn(scope);
        },
      },
      matcher: new ResolutionMatcher({ data, ontology: ontologyStub(), llm }),
      graphs: graphDirectory,
      data,
    });
    await generation.runAsync({ orgId: 1, namespaceId: 2, graphId: 5, entityId: 0 });
    expect(order).toEqual(["read", "llm", "lock"]);
    expect(repo.upserts).toHaveLength(1);
  });

  it("runAsync rechecks graph ownership fail-closed", async () => {
    const repo = fakeResolutionRepo();
    const data = fakeData([snapshot(1), snapshot(2)]);
    const generation = new ResolutionGenerationService({
      transactions: fakeTransactions(repo),
      matcher: new ResolutionMatcher({ data, ontology: ontologyStub() }),
      graphs: { ...graphDirectory, findById: async () => undefined },
      data,
    });
    await expect(
      generation.runAsync({ orgId: 1, namespaceId: 2, graphId: 5, entityId: 0 }),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(repo.upserts).toHaveLength(0);
  });

  it("namespaces without a graph are a no-op for event triggers", async () => {
    const repo = fakeResolutionRepo();
    const data = fakeData([snapshot(1), snapshot(2)]);
    const generation = new ResolutionGenerationService({
      transactions: fakeTransactions(repo),
      matcher: new ResolutionMatcher({ data, ontology: ontologyStub() }),
      graphs: { ...graphDirectory, findByNamespace: async () => undefined },
      data,
    });
    await generation.entityChanged({ orgId: 1, namespaceId: 2, entityId: 1 });
    expect(repo.upserts).toHaveLength(0);
  });
});
