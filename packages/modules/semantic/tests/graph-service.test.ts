import { describe, expect, it } from "vitest";
import { AppError } from "@corekg/framework";
import type { GraphRepository, GraphTransactions } from "../src/application/graph-ports.js";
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
    createdBy: 9,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...patch,
  };
}

function setup(existing?: KnowledgeGraph) {
  const order: string[] = [];
  let stored = existing;

  const scopeGraphs = {
    async findByOrgName() {
      return existing;
    },
    async findByPublicId() {
      return stored;
    },
    async insert(input: { name: string }) {
      order.push("graph");
      return graph({ name: input.name, status: "draft" });
    },
    async update(input: { status?: string }) {
      stored = { ...(stored ?? graph()), ...(input.status === undefined ? {} : { status: input.status as KnowledgeGraph["status"] }) };
      return stored;
    },
  } as unknown as GraphRepository;

  const ontologies = {
    async insertCustomerOntology() {
      order.push("ontology");
      return { id: 3, publicId: "o00000000001", layer: "customer", orgId: 1, name: "x", version: 1, status: "active" };
    },
  } as unknown as OntologyRepository;

  const namespaces = {
    async create() {
      order.push("namespace");
      return { id: 2, publicId: "n00000000001" };
    },
    async archive() {
      order.push("archive-namespace");
    },
  };

  const transactions: GraphTransactions = {
    run: (fn) => fn({ graphs: scopeGraphs, namespaces, ontologies }),
  };

  const service = new GraphService(scopeGraphs, transactions);
  return { service, order };
}

describe("GraphService.create", () => {
  it("creates namespace, ontology and graph in order", async () => {
    const { service, order } = setup();
    const created = await service.create({
      orgId: 1,
      name: "demo",
      description: "",
      createdBy: 9,
      template: undefined,
    });
    expect(order).toEqual(["namespace", "ontology", "graph"]);
    expect(created.name).toBe("demo");
  });

  it("rejects a duplicate name before creating anything", async () => {
    const { service, order } = setup(graph());
    await expect(
      service.create({
        orgId: 1,
        name: "demo",
        description: "",
        createdBy: 9,
        template: undefined,
      }),
    ).rejects.toBeInstanceOf(AppError);
    expect(order).toEqual([]);
  });
});

describe("GraphService.archive", () => {
  it("archives the graph and its namespace", async () => {
    const { service, order } = setup(graph({ status: "active" }));
    await service.archive(1, "g00000000001");
    expect(order).toEqual(["archive-namespace"]);
  });
});
