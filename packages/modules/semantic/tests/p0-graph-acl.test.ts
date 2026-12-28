import { describe, expect, it } from "vitest";
import { AppError } from "@corekg/framework";
import type { AuthorizedGraphReadContext } from "@corekg/permission";
import type { AuthenticatedCaller } from "@corekg/shared";
import type { GraphRepository } from "../src/application/graph-ports.js";
import type { GraphQueryRepository } from "../src/application/graph-query-ports.js";
import { GraphQueryService } from "../src/application/graph-query-service.js";
import { GraphChatReader } from "../src/application/graph-chat-reader.js";
import { EntityService } from "../src/application/entity-service.js";
import { RelationService } from "../src/application/relation-service.js";
import { FactService } from "../src/application/fact-service.js";
import { EventService } from "../src/application/event-service.js";
import type {
  EntityRepository,
  EventRepository,
  FactRepository,
  OntologyPort,
  RelationRepository,
} from "../src/application/ports.js";
import type { KnowledgeGraph } from "../src/domain/graph.js";
import { aclCaller, testAuthority } from "./support/acl.js";
import { fakeEntityTransactions } from "./support/entity-repo.js";
import { emptyGraphQuery, memKnowledgeTransactions } from "./support/knowledge.js";

const graph: KnowledgeGraph = {
  id: 1,
  publicId: "g00000000001",
  orgId: 1,
  namespaceId: 2,
  namespacePublicId: "s00000000001",
  ontologyId: 3,
  ontologyPublicId: "o00000000001",
  ontologyVersion: 1,
  name: "demo",
  description: "",
  status: "active",
  preventSelfReview: false,
  requireReviewerRole: "manager",
  createdBy: 9,
  createdAt: new Date(0),
  updatedAt: new Date(0),
};

const graphs = {
  async findByPublicId() {
    return graph;
  },
  async list() {
    return { items: [graph], nextCursor: null };
  },
} as unknown as GraphRepository;

const forged = {
  __brand: "AuthorizedGraphReadContext",
  orgId: 1,
  namespaceId: 2,
  caller: aclCaller,
  resourceTypes: [],
} as unknown as AuthorizedGraphReadContext;

const expect403 = (error: unknown): boolean => {
  expect(error).toBeInstanceOf(AppError);
  expect(error).toMatchObject({ code: "permission_denied", status: 403 });
  return true;
};

/** Captures the ACL the service injects into every repository call. */
function capturingQuery() {
  const calls: Array<{ method: string; input: Record<string, unknown> }> = [];
  const record = (method: string) => (input: Record<string, unknown>) => {
    calls.push({ method, input });
  };
  const query = {
    async listNodes(input: never) {
      record("listNodes")(input);
      return { items: [], nextCursor: null };
    },
    async findNode(...args: unknown[]) {
      calls.push({ method: "findNode", input: { args } });
      return { id: 7, publicId: "n00000000001" };
    },
    async listRelations(input: never) {
      record("listRelations")(input);
      return { items: [], nextCursor: null };
    },
    async relationsForNode(input: never) {
      record("relationsForNode")(input);
      return { outgoing: [], incoming: [] };
    },
    async neighbors(input: never) {
      record("neighbors")(input);
      return { nodes: [], edges: [] };
    },
    async evidenceFor(input: never) {
      record("evidenceFor")(input);
      return [];
    },
  } as unknown as GraphQueryRepository;
  return { query, calls };
}

const listInput = { q: undefined, tagIds: undefined, asOf: undefined, cursor: undefined, limit: 50 };
const relationListInput = {
  subject: undefined,
  object: undefined,
  typeId: undefined,
  q: undefined,
  cursor: undefined,
  limit: 50,
};
const neighborInput = { depth: 1, direction: "both" as const, edgeTypeId: null, asOf: null, limit: 200 };

describe("graph read surfaces require a genuine issued context", () => {
  it("rejects forged, missing and spread-copied contexts on every query method", async () => {
    const authority = testAuthority();
    const issued = await authority.issue({ caller: aclCaller, namespaceId: 2, resourceTypes: ["space"] });
    const spread = { ...issued } as unknown as AuthorizedGraphReadContext;
    const { query } = capturingQuery();
    const service = new GraphQueryService(graphs, query, authority);
    for (const ctx of [forged, undefined, null, spread]) {
      await expect(service.listNodes(ctx as AuthorizedGraphReadContext, graph.publicId, listInput))
        .rejects.toSatisfy(expect403);
      await expect(service.node(ctx as AuthorizedGraphReadContext, graph.publicId, "n00000000001"))
        .rejects.toSatisfy(expect403);
      await expect(service.listRelations(ctx as AuthorizedGraphReadContext, graph.publicId, relationListInput))
        .rejects.toSatisfy(expect403);
      await expect(
        service.neighbors(ctx as AuthorizedGraphReadContext, graph.publicId, "n00000000001", neighborInput),
      ).rejects.toSatisfy(expect403);
    }
  });

  it("rejects a context issued for another namespace", async () => {
    const authority = testAuthority();
    const other = await authority.issue({ caller: aclCaller, namespaceId: 99, resourceTypes: ["space"] });
    const { query } = capturingQuery();
    const service = new GraphQueryService(graphs, query, authority);
    await expect(service.listNodes(other, graph.publicId, listInput)).rejects.toSatisfy(expect403);
  });

  it("injects the verified ReadFilter and the context caller into repository params", async () => {
    const authority = testAuthority();
    const ctx = await authority.issue({ caller: aclCaller, namespaceId: 2, resourceTypes: ["space"] });
    const expectedFilter = authority.verify(ctx, { orgId: 1, namespaceId: 2 });
    const { query, calls } = capturingQuery();
    const service = new GraphQueryService(graphs, query, authority);

    await service.listNodes(ctx, graph.publicId, listInput);
    await service.listRelations(ctx, graph.publicId, relationListInput);
    await service.neighbors(ctx, graph.publicId, "n00000000001", neighborInput);
    await service.node(ctx, graph.publicId, "n00000000001");

    expect(calls.length).toBeGreaterThanOrEqual(6);
    for (const { method, input } of calls) {
      if (method === "findNode") {
        const acl = (input.args as unknown[])[3] as { readFilter: unknown; caller: AuthenticatedCaller };
        expect(acl.readFilter).toBe(expectedFilter);
        expect(acl.caller).toEqual(aclCaller);
        continue;
      }
      expect(input.readFilter, method).toBe(expectedFilter);
      expect(input.caller, method).toEqual(aclCaller);
      expect(input.orgId, method).toBe(1);
      expect(input.namespaceId, method).toBe(2);
    }
  });

  it("fails closed after revocation is observed on the next issue", async () => {
    let allowed = true;
    const authority = testAuthority({
      require: async () => {
        if (!allowed) throw new AppError("permission_denied", 403, "revoked");
      },
    });
    const ctx = await authority.issue({ caller: aclCaller, namespaceId: 2, resourceTypes: ["space"] });
    allowed = false;
    await expect(
      authority.issue({ caller: aclCaller, namespaceId: 2, resourceTypes: ["space"] }),
    ).rejects.toBeInstanceOf(AppError);
    const { query } = capturingQuery();
    const service = new GraphQueryService(graphs, query, authority);
    await expect(service.listNodes(ctx, graph.publicId, listInput)).rejects.toSatisfy(expect403);
  });

  it("GraphChatReader.collect demands a genuine context", async () => {
    const authority = testAuthority();
    const { query } = capturingQuery();
    const reader = new GraphChatReader(graphs, query, authority);
    await expect(reader.collect({ ctx: forged, question: "anything" })).rejects.toSatisfy(expect403);
    const ctx = await authority.issue({ caller: aclCaller, namespaceId: 2, resourceTypes: ["space"] });
    await expect(reader.collect({ ctx, question: "anything" })).resolves.toBeInstanceOf(Array);
  });
});

function listCaptures<T>() {
  const inputs: Array<Record<string, unknown>> = [];
  const capture = (input: Record<string, unknown>): Promise<T> => {
    inputs.push(input);
    return Promise.resolve({ items: [], nextCursor: null } as T);
  };
  return { inputs, capture };
}

const ontology = {
  resolveClass: async () => 10,
  resolveRelationType: async () => 11,
  validateEntity: async () => ({ ok: true, errors: [] }),
  validateRelation: async () => ({ ok: true, errors: [] }),
  validateFact: async () => ({ ok: true, errors: [] }),
} as unknown as OntologyPort;

describe("entity/relation/fact/event lists verify the context and push the filter", () => {
  it("EntityService.list and getForRead reject forged contexts and inject the filter", async () => {
    const authority = testAuthority();
    const ctx = await authority.issue({ caller: aclCaller, namespaceId: 2, resourceTypes: ["space"] });
    const expectedFilter = authority.verify(ctx, { orgId: 1, namespaceId: 2 });
    const { inputs, capture } = listCaptures();
    const lookups: Array<Record<string, unknown> | undefined> = [];
    const repo = {
      list: capture,
      async findByPublicId(_orgId: number, _publicId: string, read?: Record<string, unknown>) {
        lookups.push(read);
        return {
          id: 7, publicId: "n00000000001", orgId: 1, namespaceId: 2, mergedInto: null,
        };
      },
      async findById(id: number) {
        return { id, publicId: "n00000000001", orgId: 1, namespaceId: 2, mergedInto: null };
      },
    } as unknown as EntityRepository;
    const entities = new EntityService(repo, ontology, authority, fakeEntityTransactions(repo));

    await expect(entities.list(forged, {})).rejects.toSatisfy(expect403);
    await expect(entities.getForRead(forged, "n00000000001")).rejects.toSatisfy(expect403);

    await entities.list(ctx, {});
    expect(inputs[0]!.readFilter).toBe(expectedFilter);
    expect(inputs[0]!.caller).toEqual(aclCaller);
    expect(inputs[0]!.orgId).toBe(1);
    expect(inputs[0]!.namespaceId).toBe(2);

    await entities.getForRead(ctx, "n00000000001");
    expect(lookups[0]).toMatchObject({ namespaceId: 2, caller: aclCaller });
    expect(lookups[0]!.readFilter).toBe(expectedFilter);
  });

  it("RelationService.list rejects forged contexts and injects the filter", async () => {
    const authority = testAuthority();
    const ctx = await authority.issue({ caller: aclCaller, namespaceId: 2, resourceTypes: ["space"] });
    const expectedFilter = authority.verify(ctx, { orgId: 1, namespaceId: 2 });
    const { inputs, capture } = listCaptures();
    const repo = { list: capture } as unknown as RelationRepository;
    const entities = {} as EntityRepository;
    const relations = new RelationService(repo, entities, ontology, authority, {} as never);
    await expect(relations.list(forged, {})).rejects.toSatisfy(expect403);
    await relations.list(ctx, {});
    expect(inputs[0]!.readFilter).toBe(expectedFilter);
    expect(inputs[0]!.caller).toEqual(aclCaller);
  });

  it("FactService.list and conflicts reject forged contexts and inject the filter", async () => {
    const authority = testAuthority();
    const ctx = await authority.issue({ caller: aclCaller, namespaceId: 2, resourceTypes: ["space"] });
    const expectedFilter = authority.verify(ctx, { orgId: 1, namespaceId: 2 });
    const { inputs, capture } = listCaptures();
    const conflicts: Array<Record<string, unknown>> = [];
    const repo = {
      list: capture,
      async listConflicts(input: Record<string, unknown>) {
        conflicts.push(input);
        return [];
      },
    } as unknown as FactRepository;
    const facts = new FactService(
      repo,
      {} as EntityRepository,
      ontology,
      authority,
      memKnowledgeTransactions(repo),
      emptyGraphQuery(),
    );
    await expect(facts.list(forged, {})).rejects.toSatisfy(expect403);
    await expect(facts.conflicts(forged, {})).rejects.toSatisfy(expect403);
    await facts.list(ctx, {});
    await facts.conflicts(ctx, {});
    expect(inputs[0]!.readFilter).toBe(expectedFilter);
    expect(conflicts[0]!.readFilter).toBe(expectedFilter);
    expect(conflicts[0]!.caller).toEqual(aclCaller);
  });

  it("EventService.list rejects forged contexts and injects the filter", async () => {
    const authority = testAuthority();
    const ctx = await authority.issue({ caller: aclCaller, namespaceId: 2, resourceTypes: ["space"] });
    const expectedFilter = authority.verify(ctx, { orgId: 1, namespaceId: 2 });
    const { inputs, capture } = listCaptures();
    const repo = { list: capture } as unknown as EventRepository;
    const events = new EventService(
      repo,
      {} as EntityRepository,
      ontology,
      authority,
      memKnowledgeTransactions({} as FactRepository, repo),
      emptyGraphQuery(),
    );
    await expect(events.list(forged, {})).rejects.toSatisfy(expect403);
    await events.list(ctx, {});
    expect(inputs[0]!.readFilter).toBe(expectedFilter);
    expect(inputs[0]!.caller).toEqual(aclCaller);
  });
});
