import { describe, expect, it } from "vitest";
import type { GraphImportItem } from "@corekg/contracts";
import type { ImportModelGateway } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type {
  EntityRepository,
  OntologyRepository,
  RelationRepository,
} from "../src/application/ports.js";
import type {
  GraphRepository,
  GraphScope,
  GraphTransactions,
} from "../src/application/graph-ports.js";
import type { EovBindingRepository } from "../src/application/graph-binding-ports.js";
import { GraphImportService } from "../src/application/graph-import-service.js";
import { normalizeEntityName, type Entity } from "../src/domain/entity.js";
import type { KnowledgeGraph } from "../src/domain/graph.js";
import type { OntologyClass, OntologyRelation } from "../src/domain/ontology.js";
import { mergeOntologyLayers } from "../src/domain/ontology-resolution.js";
import type { ResolvedRule } from "../src/domain/ontology-rules.js";
import type { Relation } from "../src/domain/relation.js";
import { parseGraphExtraction } from "../src/domain/graph-import.js";
import { fakeAliasMethods, fakeEntityWriteMethods } from "./support/entity-repo.js";

const graphRow: KnowledgeGraph = {
  id: 1,
  publicId: "g1",
  orgId: 1,
  namespaceId: 2,
  namespacePublicId: "ns1",
  ontologyId: 3,
  ontologyPublicId: "o1",
  ontologyVersion: 1,
  name: "demo",
  description: "",
  status: "active",
  preventSelfReview: false,
  requireReviewerRole: "manager",
  createdBy: 9,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-01T00:00:00Z"),
};

const classes: OntologyClass[] = [
  { id: 10, ontologyId: 3, parentId: null, name: "Person", description: "" },
  { id: 11, ontologyId: 3, parentId: null, name: "Organization", description: "" },
];

const ontologyRelations: OntologyRelation[] = [
  { id: 20, ontologyId: 3, name: "works_at", subjectClassId: 10, objectClassId: 11 },
  { id: 21, ontologyId: 3, name: "knows", subjectClassId: null, objectClassId: null },
];

/** The bound EOV view the import catalog is built from (local layer, version 3). */
const boundView = mergeOntologyLayers([
  {
    source: { layer: "customer", familyId: null, ontologyVersionId: 3, version: 1 },
    classes: [
      { key: "person", name: "Person", description: "", properties: [] },
      { key: "organization", name: "Organization", description: "", properties: [] },
    ],
    relations: [
      { key: "works_at", name: "works_at", subjectClassKey: "person", objectClassKey: "organization", matchWeight: 1, excludesMatching: false },
      { key: "knows", name: "knows", subjectClassKey: null, objectClassKey: null, matchWeight: 1, excludesMatching: false },
    ],
  },
]);

function makeEntity(patch: Partial<Entity> & Pick<Entity, "id" | "publicId" | "classId" | "canonicalName">): Entity {
  return {
    orgId: 1,
    namespaceId: 2,
    classKey: null,
    className: classes.find((item) => item.id === patch.classId)?.name ?? "",
    normalizedName: normalizeEntityName(patch.canonicalName),
    properties: {},
    visibility: "space",
    mergedInto: null,
    mergedIntoPublicId: null,
    version: 1,
    status: "published",
    confidence: null,
    ...patch,
  };
}

function makeRelation(
  patch: Partial<Relation> &
    Pick<Relation, "id" | "publicId" | "subjectId" | "relationTypeId" | "objectId">,
): Relation {
  return {
    orgId: 1,
    namespaceId: 2,
    subjectPublicId: `ent-${patch.subjectId}`,
    relationTypeName: ontologyRelations.find((item) => item.id === patch.relationTypeId)?.name ?? "",
    objectPublicId: `ent-${patch.objectId}`,
    properties: {},
    validFrom: new Date("2026-01-01T00:00:00Z"),
    validTo: null,
    visibility: "space",
    version: 1,
    status: "published",
    ...patch,
  };
}

const alice = makeEntity({ id: 100, publicId: "ent-alice", classId: 10, canonicalName: "Alice" });
const acme = makeEntity({ id: 101, publicId: "ent-acme", classId: 11, canonicalName: "Acme" });

interface FakeState {
  entities: Entity[];
  relations: Relation[];
}

function setup(options: {
  entities?: Entity[];
  relations?: Relation[];
  failRelationAt?: number;
  rules?: ResolvedRule[];
} = {}) {
  const state: FakeState = {
    entities: (options.entities ?? [alice, acme]).map((item) => ({ ...item })),
    relations: (options.relations ?? []).map((item) => ({ ...item })),
  };
  const operations: string[] = [];
  const relationInputs: Parameters<RelationRepository["insert"]>[0][] = [];
  let nextEntityId = Math.max(0, ...state.entities.map((item) => item.id), ...state.relations.map((item) => item.subjectId), ...state.relations.map((item) => item.objectId)) + 1;
  let nextRelationId = Math.max(0, ...state.relations.map((item) => item.id)) + 1;
  let relationInsertCount = 0;
  let transactionRuns = 0;

  const repositories = () => {
    const entities: EntityRepository = {
      async findByNaturalKey({ namespaceId, classId, normalizedName }) {
        return state.entities.find(
          (item) =>
            item.mergedInto === null &&
            item.namespaceId === namespaceId &&
            item.classId === classId &&
            item.normalizedName === normalizedName,
        );
      },
      async findById(id) {
        return state.entities.find((item) => item.id === id);
      },
      async findByPublicId(_orgId, publicId) {
        return state.entities.find((item) => item.publicId === publicId);
      },
      async insert(input) {
        const entity: Entity = {
          id: nextEntityId++,
          publicId: `ent-new-${nextEntityId - 1}`,
          orgId: input.orgId,
          namespaceId: input.namespaceId,
          classId: input.classId,
          classKey: input.classKey,
          className: classes.find((item) => item.id === input.classId)?.name ?? "",
          canonicalName: input.canonicalName,
          normalizedName: input.normalizedName,
          properties: input.properties,
          visibility: input.visibility,
          mergedInto: null,
          mergedIntoPublicId: null,
          version: 1,
          status: input.status,
          confidence: input.confidence,
        };
        state.entities.push(entity);
        operations.push(`entity:${entity.canonicalName}`);
        return entity;
      },
      async update() {
        return undefined;
      },
      async list() {
        return { items: state.entities, nextCursor: null };
      },
      ...fakeAliasMethods(),
      ...fakeEntityWriteMethods(),
    } as EntityRepository;

    const relations: RelationRepository = {
      async insert(input) {
        relationInsertCount += 1;
        relationInputs.push(input);
        if (
          options.failRelationAt !== undefined &&
          relationInsertCount === options.failRelationAt
        ) {
          operations.push("relation:fail");
          throw new Error("relation insert failed");
        }
        const subject = state.entities.find((item) => item.id === input.subjectId);
        const object = state.entities.find((item) => item.id === input.objectId);
        const relation: Relation = {
          id: nextRelationId++,
          publicId: `rel-new-${nextRelationId - 1}`,
          orgId: input.orgId,
          namespaceId: input.namespaceId,
          subjectId: input.subjectId,
          subjectPublicId: subject?.publicId ?? "",
          relationTypeId: input.relationTypeId,
          relationTypeName:
            ontologyRelations.find((item) => item.id === input.relationTypeId)?.name ?? "",
          objectId: input.objectId,
          objectPublicId: object?.publicId ?? "",
          properties: input.properties,
          validFrom: input.validFrom,
          validTo: input.validTo,
          visibility: input.visibility,
          version: 1,
          status: input.status,
        };
        state.relations.push(relation);
        operations.push(`relation:${relation.relationTypeName}`);
        return relation;
      },
      async findByPublicId() {
        return undefined;
      },
      async findById(id) {
        return state.relations.find((item) => item.id === id);
      },
      async update() {
        return undefined;
      },
      async setStatus() {
        return undefined;
      },
      async listTouching() {
        return [];
      },
      async list() {
        return { items: state.relations, nextCursor: null };
      },
      async existsTriple(input) {
        return state.relations.some(
          (item) =>
            item.namespaceId === input.namespaceId &&
            item.relationTypeId === input.relationTypeId &&
            item.subjectId === input.subjectId &&
            item.objectId === input.objectId,
        );
      },
      async lockByPublicId() {
        return undefined;
      },
      async delete() {
        return false;
      },
    } as RelationRepository;

    const graphs = {
      async findByPublicId(orgId: Id, publicId: string) {
        return orgId === graphRow.orgId && publicId === graphRow.publicId ? graphRow : undefined;
      },
    } as GraphRepository;

    const ontologies = {
      async listClasses(ontologyId: Id) {
        return ontologyId === graphRow.ontologyId ? classes : [];
      },
      async listRelations(ontologyId: Id) {
        return ontologyId === graphRow.ontologyId ? ontologyRelations : [];
      },
      async classIdByKey(ontologyVersionId: Id, classKey: string) {
        if (ontologyVersionId !== 3) return undefined;
        return classKey === "person" ? 10 : classKey === "organization" ? 11 : undefined;
      },
      async relationIdByKey(ontologyVersionId: Id, relationKey: string) {
        if (ontologyVersionId !== 3) return undefined;
        return relationKey === "works_at" ? 20 : relationKey === "knows" ? 21 : undefined;
      },
      async relationCardinalityFacts(input) {
        const typeId = input.relationKey === "works_at" ? 20 : input.relationKey === "knows" ? 21 : -1;
        const classKeyOf = (entityId: Id): string | null => {
          const entity = state.entities.find((item) => item.id === entityId);
          if (entity === undefined) return null;
          return entity.classKey ?? classes.find((item) => item.id === entity.classId)?.name.toLowerCase() ?? null;
        };
        const edges = state.relations.filter(
          (item) =>
            item.namespaceId === input.namespaceId &&
            item.relationTypeId === typeId &&
            item.subjectId === input.subjectId &&
            item.id !== input.excludeRelationId &&
            item.status !== "deprecated" &&
            item.status !== "rejected" &&
            (input.subjectClassKeys === undefined || input.subjectClassKeys.includes(classKeyOf(item.subjectId) ?? "")) &&
            (input.objectClassKeys === undefined || input.objectClassKeys.includes(classKeyOf(item.objectId) ?? "")),
        );
        return {
          subjectEdgeCount: edges.length,
          duplicateExists: edges.some((item) => item.objectId === input.objectId),
        };
      },
    } as OntologyRepository;

    const binding = {
      async currentView() {
        return {
          id: 50,
          publicId: "eov1",
          contentHash: "hash",
          resolvedView: { ...boundView, rules: options.rules ?? boundView.rules },
        };
      },
    } as unknown as EovBindingRepository;

    return { graphs, ontologies, entities, relations, binding } satisfies GraphScope;
  };

  const transactions: GraphTransactions = {
    async run(fn) {
      transactionRuns += 1;
      const snapshot = structuredClone(state);
      try {
        return await fn(repositories());
      } catch (error) {
        state.entities = snapshot.entities;
        state.relations = snapshot.relations;
        throw error;
      }
    },
  };

  return {
    state,
    operations,
    relationInputs,
    transactions,
    transactionRuns: () => transactionRuns,
  };
}

function gatewayWith(content: string, calls: Array<Parameters<ImportModelGateway["chat"]>[0]> = []): ImportModelGateway {
  return {
    async chat(input) {
      calls.push(input);
      return { content };
    },
  };
}

const item = (patch: Partial<GraphImportItem> = {}): GraphImportItem => ({
  subject: "Bob",
  subject_class: "Person",
  relation: "works_at",
  object: "Beta",
  object_class: "Organization",
  ...patch,
});

describe("parseGraphExtraction", () => {
  it("parses fenced JSON arrays of five string fields", () => {
    const parsed = parseGraphExtraction(
      "```json\n" +
        JSON.stringify([
          {
            subject: "Alice",
            subject_class: "Person",
            relation: "works_at",
            object: "Acme",
            object_class: "Organization",
          },
        ]) +
        "\n```",
    );
    expect(parsed).toEqual([
      {
        subject: "Alice",
        subject_class: "Person",
        relation: "works_at",
        object: "Acme",
        object_class: "Organization",
      },
    ]);
  });

  it("rejects malformed output and non-string fields", () => {
    const malformed = [
      "not json",
      '{"subject":"Alice"}',
      "[1]",
      '[{"subject":"a","subject_class":"Person","relation":"knows","object":"b"}]',
      '[{"subject":"a","subject_class":"Person","relation":"knows","object":"b","object_class":1}]',
      JSON.stringify(
        Array.from({ length: 201 }, (_, index) => item({ object: `o${index}` })),
      ),
    ];
    for (const content of malformed) {
      expect(() => parseGraphExtraction(content)).toThrowError(
        expect.objectContaining({
          code: "invalid_argument",
          status: 400,
          message: "graph_import_extract_invalid",
        }),
      );
    }
  });
});

describe("GraphImportService.preview", () => {
  it("validates drafts against the graph ontology and existing data", async () => {
    const { transactions } = setup({
      relations: [
        makeRelation({
          id: 200,
          publicId: "rel-existing",
          subjectId: 100,
          relationTypeId: 20,
          objectId: 101,
          status: "proposed",
        }),
      ],
    });
    const calls: Array<Parameters<ImportModelGateway["chat"]>[0]> = [];
    const drafts = [
      { subject: " Bob ", subject_class: "person", relation: "WORKS_AT", object: "Beta", object_class: "organization" },
      { subject: "Alice", subject_class: "Person", relation: "knows", object: " alice ", object_class: "Person" },
      { subject: "Bob", subject_class: "Alien", relation: "knows", object: "Beta", object_class: "Person" },
      { subject: "Bob", subject_class: "Person", relation: "owns", object: "Beta", object_class: "Person" },
      { subject: "Acme", subject_class: "Organization", relation: "works_at", object: "Alice", object_class: "Person" },
      { subject: "Alice", subject_class: "Person", relation: "works_at", object: "Acme", object_class: "Organization" },
      { subject: "Bob", subject_class: "Person", relation: "works_at", object: "Beta", object_class: "Organization" },
      { subject: "   ", subject_class: "Person", relation: "knows", object: "Beta", object_class: "Person" },
      { subject: "x".repeat(201), subject_class: "Person", relation: "knows", object: "Beta", object_class: "Person" },
      { subject: "Bob", subject_class: "Person", relation: "knows", object: "Beta", object_class: "Person" },
    ];
    const service = new GraphImportService({
      transactions,
      gateway: gatewayWith("```json\n" + JSON.stringify(drafts) + "\n```", calls),
    });

    const result = await service.preview({
      orgId: 1,
      graphPublicId: "g1",
      text: "Bob works at Beta",
    });

    expect(result).toEqual({
      items: [
        { subject: "Bob", subject_class: "person", relation: "WORKS_AT", object: "Beta", object_class: "organization", status: "ready" },
        { subject: "Alice", subject_class: "Person", relation: "knows", object: "alice", object_class: "Person", status: "invalid", reason: "graph_self_relation" },
        { subject: "Bob", subject_class: "Alien", relation: "knows", object: "Beta", object_class: "Person", status: "invalid", reason: "graph_class_not_found" },
        { subject: "Bob", subject_class: "Person", relation: "owns", object: "Beta", object_class: "Person", status: "invalid", reason: "graph_relation_not_found" },
        { subject: "Acme", subject_class: "Organization", relation: "works_at", object: "Alice", object_class: "Person", status: "invalid", reason: "graph_relation_class_mismatch" },
        { subject: "Alice", subject_class: "Person", relation: "works_at", object: "Acme", object_class: "Organization", status: "duplicate", reason: "graph_relation_exists" },
        { subject: "Bob", subject_class: "Person", relation: "works_at", object: "Beta", object_class: "Organization", status: "duplicate", reason: "graph_relation_exists" },
        { subject: "   ", subject_class: "Person", relation: "knows", object: "Beta", object_class: "Person", status: "invalid", reason: "graph_import_field_invalid" },
        { subject: "x".repeat(201), subject_class: "Person", relation: "knows", object: "Beta", object_class: "Person", status: "invalid", reason: "graph_import_field_invalid" },
        { subject: "Bob", subject_class: "Person", relation: "knows", object: "Beta", object_class: "Person", status: "ready" },
      ],
      total: 10,
    });
    expect(result.items[0]).not.toHaveProperty("reason");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      orgId: 1,
      scene: "qa",
      temperature: 0,
      maxTokens: 4000,
    });
    const system = calls[0]?.messages[0]?.content ?? "";
    expect(system.startsWith("你是图谱三元组抽取助手")).toBe(true);
    expect(system).toContain("Person");
    expect(system).toContain("Organization");
    expect(system).toContain("works_at");
    expect(system).toContain("knows");
    expect(system).toContain("works_at");
    expect(system).toContain("->");
    expect(calls[0]?.messages[1]?.content).toBe("Bob works at Beta");
  });

  it("rejects an empty extraction result", async () => {
    const service = new GraphImportService({
      transactions: setup().transactions,
      gateway: gatewayWith("```json\n[]\n```"),
    });
    await expect(
      service.preview({ orgId: 1, graphPublicId: "g1", text: "nothing" }),
    ).rejects.toMatchObject({
      code: "invalid_argument",
      status: 400,
      message: "graph_import_empty",
    });
  });

  it("rejects malformed extraction output", async () => {
    const service = new GraphImportService({
      transactions: setup().transactions,
      gateway: gatewayWith("not json"),
    });
    await expect(
      service.preview({ orgId: 1, graphPublicId: "g1", text: "text" }),
    ).rejects.toMatchObject({
      code: "invalid_argument",
      status: 400,
      message: "graph_import_extract_invalid",
    });
  });

  it("propagates model gateway errors unchanged", async () => {
    const error = new Error("model down");
    const service = new GraphImportService({
      transactions: setup().transactions,
      gateway: {
        chat: async () => {
          throw error;
        },
      },
    });
    await expect(
      service.preview({ orgId: 1, graphPublicId: "g1", text: "text" }),
    ).rejects.toBe(error);
  });
});

describe("GraphImportService.bulkCreate", () => {
  const now = new Date("2026-02-03T04:05:06Z");

  it("reuses existing nodes, creates missing nodes and relations, and returns new node ids", async () => {
    const { state, relationInputs, transactions, transactionRuns } = setup();
    const service = new GraphImportService({
      transactions,
      gateway: gatewayWith("[]"),
      now: () => now,
    });

    const result = await service.bulkCreate({
      orgId: 1,
      graphPublicId: "g1",
      actorId: 9,
      items: [
        item({ subject: "Bob", subject_class: "Person", relation: "works_at", object: "Acme", object_class: "Organization" }),
        item({ subject: " bob ", subject_class: "person", relation: "WORKS_AT", object: "Beta", object_class: "organization" }),
        item({ subject: "Alice", subject_class: "Person", relation: "knows", object: "Acme", object_class: "Organization" }),
      ],
    });

    expect(result).toEqual({ created: 3, node_ids: ["ent-new-102", "ent-new-103"] });
    expect(transactionRuns()).toBe(1);
    expect(state.entities).toHaveLength(4);
    const bob = state.entities.find((entity) => entity.canonicalName === "Bob");
    const beta = state.entities.find((entity) => entity.canonicalName === "Beta");
    expect(bob).toMatchObject({
      orgId: 1,
      namespaceId: 2,
      classId: 10,
      normalizedName: "bob",
      status: "published",
      visibility: "space",
      properties: {},
      confidence: null,
    });
    expect(beta).toMatchObject({
      classId: 11,
      normalizedName: "beta",
      status: "published",
      visibility: "space",
      properties: {},
      confidence: null,
    });
    expect(state.relations).toHaveLength(3);
    expect(relationInputs[0]).toMatchObject({
      orgId: 1,
      namespaceId: 2,
      subjectId: bob?.id,
      relationTypeId: 20,
      objectId: 101,
      validFrom: now,
      validTo: null,
      status: "published",
      visibility: "space",
      properties: {},
      confidence: null,
      createdBy: 9,
    });
    expect(state.relations[1]).toMatchObject({
      subjectId: bob?.id,
      relationTypeId: 20,
      objectId: beta?.id,
      validFrom: now,
    });
    expect(state.relations[2]).toMatchObject({
      subjectId: 100,
      relationTypeId: 21,
      objectId: 101,
      validFrom: now,
    });
  });

  it("re-validates duplicates against existing triples and within the batch", async () => {
    const setupExisting = setup({
      relations: [
        makeRelation({
          id: 200,
          publicId: "rel-existing",
          subjectId: 100,
          relationTypeId: 20,
          objectId: 101,
          status: "proposed",
        }),
      ],
    });
    const existingService = new GraphImportService({
      transactions: setupExisting.transactions,
      gateway: gatewayWith("[]"),
      now: () => now,
    });
    await expect(
      existingService.bulkCreate({
        orgId: 1,
        graphPublicId: "g1",
        actorId: 9,
        items: [
          item({ subject: "Alice", subject_class: "Person", relation: "works_at", object: "Acme", object_class: "Organization" }),
        ],
      }),
    ).rejects.toMatchObject({
      code: "conflict",
      status: 409,
      message: "graph_relation_exists",
    });
    expect(setupExisting.state.relations).toHaveLength(1);

    const batch = setup();
    const batchService = new GraphImportService({
      transactions: batch.transactions,
      gateway: gatewayWith("[]"),
      now: () => now,
    });
    await expect(
      batchService.bulkCreate({
        orgId: 1,
        graphPublicId: "g1",
        actorId: 9,
        items: [item(), item()],
      }),
    ).rejects.toMatchObject({
      code: "conflict",
      status: 409,
      message: "graph_relation_exists",
    });
    expect(batch.state.entities).toHaveLength(2);
    expect(batch.state.relations).toHaveLength(0);
  });

  it("rejects invalid items before writing", async () => {
    const { state, transactions } = setup();
    const service = new GraphImportService({
      transactions,
      gateway: gatewayWith("[]"),
      now: () => now,
    });
    await expect(
      service.bulkCreate({
        orgId: 1,
        graphPublicId: "g1",
        actorId: 9,
        items: [item({ subject_class: "Alien" })],
      }),
    ).rejects.toMatchObject({
      code: "invalid_argument",
      status: 400,
      message: "graph_class_not_found",
    });
    await expect(
      service.bulkCreate({
        orgId: 1,
        graphPublicId: "g1",
        actorId: 9,
        items: [item({ subject: "  " })],
      }),
    ).rejects.toMatchObject({
      code: "invalid_argument",
      status: 400,
      message: "graph_import_field_invalid",
    });
    expect(state.entities).toHaveLength(2);
    expect(state.relations).toHaveLength(0);
  });

  it("rolls back all entities and relations when a relation insert fails midway", async () => {
    const { state, operations, transactions } = setup({ failRelationAt: 2 });
    const service = new GraphImportService({
      transactions,
      gateway: gatewayWith("[]"),
      now: () => now,
    });
    await expect(
      service.bulkCreate({
        orgId: 1,
        graphPublicId: "g1",
        actorId: 9,
        items: [
          item({ subject: "Bob", relation: "works_at", object: "Beta", object_class: "Organization" }),
          item({ subject: "Carol", relation: "works_at", object: "Delta", object_class: "Organization" }),
        ],
      }),
    ).rejects.toThrow("relation insert failed");
    expect(operations).toContain("relation:fail");
    expect(state.entities.map((entity) => entity.publicId)).toEqual([
      "ent-alice",
      "ent-acme",
    ]);
    expect(state.relations).toEqual([]);
  });

  it("gates imported relations through shared cardinality rules with transaction-visible edges", async () => {
    const rules: ResolvedRule[] = [
      {
        id: 1,
        severity: "error",
        rule: { schema_version: 1, kind: "relation_cardinality", relation_key: "works_at", max: 1, subject_class_key: "person" },
        source: { layer: "customer", familyId: null, ontologyVersionId: 3, version: 1 },
        inherited: false,
      },
    ];

    // The second works_at edge for Bob counts the first batch-inserted edge.
    const batch = setup({ rules });
    const batchService = new GraphImportService({
      transactions: batch.transactions,
      gateway: gatewayWith("[]"),
      now: () => now,
    });
    await expect(
      batchService.bulkCreate({
        orgId: 1,
        graphPublicId: "g1",
        actorId: 9,
        items: [
          item({ subject: "Bob", relation: "works_at", object: "Acme", object_class: "Organization" }),
          item({ subject: "Bob", relation: "works_at", object: "Beta", object_class: "Organization" }),
        ],
      }),
    ).rejects.toMatchObject({
      code: "graph_import_rule_violation",
      status: 422,
      details: {
        violations: [
          expect.objectContaining({ rule_id: 1, rule_kind: "relation_cardinality", object: { type: "relation" } }),
        ],
      },
    });
    expect(batch.state.entities.map((entity) => entity.publicId)).toEqual(["ent-alice", "ent-acme"]);
    expect(batch.state.relations).toEqual([]);

    // Pre-existing edges count too; unrelated relation keys stay ungated.
    const existing = setup({
      rules,
      relations: [makeRelation({ id: 200, publicId: "rel-existing", subjectId: 100, relationTypeId: 20, objectId: 101 })],
    });
    const existingService = new GraphImportService({
      transactions: existing.transactions,
      gateway: gatewayWith("[]"),
      now: () => now,
    });
    await expect(
      existingService.bulkCreate({
        orgId: 1,
        graphPublicId: "g1",
        actorId: 9,
        items: [item({ subject: "Alice", relation: "works_at", object: "Beta", object_class: "Organization" })],
      }),
    ).rejects.toMatchObject({ code: "graph_import_rule_violation", status: 422 });
    const ok = await existingService.bulkCreate({
      orgId: 1,
      graphPublicId: "g1",
      actorId: 9,
      items: [
        item({ subject: "Bob", relation: "works_at", object: "Acme", object_class: "Organization" }),
        item({ subject: "Bob", relation: "knows", object: "Beta", object_class: "Organization" }),
        item({ subject: "Bob", relation: "knows", object: "Acme", object_class: "Organization" }),
      ],
    });
    expect(ok.created).toBe(3);
  });
});
