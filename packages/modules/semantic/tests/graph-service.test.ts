import { describe, expect, it } from "vitest";
import { AppError } from "@corekg/framework";
import type {
  GraphRepository,
  GraphScope,
  GraphTransactions,
} from "../src/application/graph-ports.js";
import { GraphService } from "../src/application/graph-service.js";
import type { KnowledgeGraph } from "../src/domain/graph.js";
import type { OntologyRepository } from "../src/application/ports.js";

function graph(patch: Partial<KnowledgeGraph> = {}): KnowledgeGraph {
  return {
    id: 1,
    publicId: "g00000000001",
    orgId: 1,
    namespaceId: 2,
    namespacePublicId: "n00000000001",
    ontologyId: 3,
    ontologyPublicId: "o00000000001",
    ontologyVersion: 1,
    name: "demo",
    description: "",
    status: "draft",
    preventSelfReview: false,
    requireReviewerRole: "manager",
    createdBy: 9,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...patch,
  };
}

const input = {
  orgId: 1,
  namespaceId: 2,
  namespacePublicId: "n00000000001",
  name: "demo",
  description: "",
  createdBy: 9,
  template: undefined,
} as const;

function setup(existing?: KnowledgeGraph, existingOnNamespace?: KnowledgeGraph) {
  const order: string[] = [];
  let stored = existing;

  const scopeGraphs = {
    async findByOrgName() {
      return existing;
    },
    async findByNamespaceId() {
      return existingOnNamespace;
    },
    async findByPublicId() {
      return stored;
    },
    async insert(inserted: { name: string; namespaceId: number }) {
      order.push("graph");
      return graph({
        name: inserted.name,
        namespaceId: inserted.namespaceId,
        status: "draft",
      });
    },
    async update(patch: { status?: string }) {
      order.push("update");
      stored = {
        ...(stored ?? graph()),
        ...(patch.status === undefined ? {} : { status: patch.status as KnowledgeGraph["status"] }),
      };
      return stored;
    },
  } as unknown as GraphRepository;

  const ontologies = {
    async insertCustomerOntology() {
      order.push("ontology");
      return { id: 3, publicId: "o00000000001", layer: "customer", orgId: 1, name: "x", version: 1, status: "active" };
    },
  } as unknown as OntologyRepository;

  const binding = {
    async rebind(_graph: KnowledgeGraph, changeKind: string) {
      order.push(`rebind:${changeKind}`);
      return { eovId: 50, eovPublicId: "eov0000000001", bindingEventId: 1 };
    },
  };

  const scope = {
    graphs: scopeGraphs,
    ontologies,
    entities: {},
    relations: {},
    binding,
  } as unknown as GraphScope;
  const transactions: GraphTransactions = {
    run: (fn) => fn(scope),
  };

  const service = new GraphService(scopeGraphs, transactions);
  return { service, order };
}

describe("GraphService.create", () => {
  it("mounts the graph on an existing namespace without creating one", async () => {
    const { service, order } = setup();
    const created = await service.create({ ...input });
    expect(created).toMatchObject({ namespaceId: 2 });
    expect(order).toEqual(["ontology", "graph", "rebind:initial"]);
  });

  it("rejects a second graph on the same namespace with 409", async () => {
    const { service, order } = setup(undefined, graph());
    await expect(service.create({ ...input })).rejects.toMatchObject({
      code: "graph_namespace_conflict",
      status: 409,
    });
    expect(order).toEqual([]);
  });

  it("allows another namespace in the same org to mount its own graph", async () => {
    const { service, order } = setup();
    const created = await service.create({ ...input, namespaceId: 7, namespacePublicId: "n00000000007" });
    expect(created.namespaceId).toBe(7);
    expect(order).toEqual(["ontology", "graph", "rebind:initial"]);
  });

  it("rejects a duplicate name before creating anything", async () => {
    const { service, order } = setup(graph());
    await expect(service.create({ ...input })).rejects.toBeInstanceOf(AppError);
    expect(order).toEqual([]);
  });
});

describe("GraphService.archive", () => {
  it("marks only the graph archived; the namespace stays untouched", async () => {
    const { service, order } = setup(graph({ status: "active" }));
    await service.archive(1, "g00000000001");
    expect(order).toEqual(["update"]);
  });
});
