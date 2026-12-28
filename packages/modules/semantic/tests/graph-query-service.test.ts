import { describe, expect, it } from "vitest";
import { AppError } from "@corekg/framework";
import type { GraphRepository } from "../src/application/graph-ports.js";
import type { GraphQueryRepository, NeighborInput } from "../src/application/graph-query-ports.js";
import { GraphQueryService } from "../src/application/graph-query-service.js";
import type { KnowledgeGraph } from "../src/domain/graph.js";
import { fakeAuthority, fakeCtx } from "./support/acl.js";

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
} as unknown as GraphRepository;

async function setup(nodeExists = true) {
  let last: NeighborInput | undefined;
  const query = {
    async findNode() {
      return nodeExists ? { id: 7, publicId: "n00000000001" } : undefined;
    },
    async neighbors(input: NeighborInput) {
      last = input;
      return { nodes: [], edges: [] };
    },
  } as unknown as GraphQueryRepository;
  const authority = fakeAuthority();
  const ctx = await fakeCtx(authority, graph.namespaceId);
  return { service: new GraphQueryService(graphs, query, authority), ctx, last: () => last };
}

const base = { edgeTypeId: null, asOf: null };

describe("GraphQueryService.neighbors", () => {
  it("rejects a depth above the limit", async () => {
    const { service, ctx } = await setup();
    await expect(
      service.neighbors(ctx, graph.publicId, "n00000000001", { ...base, depth: 4, direction: "both", limit: 200 }),
    ).rejects.toBeInstanceOf(AppError);
  });

  it("rejects a limit above the traversal cap", async () => {
    const { service, ctx } = await setup();
    await expect(
      service.neighbors(ctx, graph.publicId, "n00000000001", { ...base, depth: 1, direction: "both", limit: 501 }),
    ).rejects.toBeInstanceOf(AppError);
  });

  it("resolves the graph namespace before traversing", async () => {
    const { service, ctx, last } = await setup();
    await service.neighbors(ctx, graph.publicId, "n00000000001", {
      ...base,
      depth: 2,
      direction: "out",
      limit: 10,
    });
    expect(last()?.namespaceId).toBe(graph.namespaceId);
    expect(last()?.depth).toBe(2);
  });

  it("returns 404 when the start node is missing", async () => {
    const { service, ctx } = await setup(false);
    await expect(
      service.neighbors(ctx, graph.publicId, "n00000000001", { ...base, depth: 1, direction: "both", limit: 10 }),
    ).rejects.toMatchObject({ status: 404 });
  });
});
