import { describe, expect, it } from "vitest";
import type { GraphRepository } from "../src/application/graph-ports.js";
import { GraphChatReader } from "../src/application/graph-chat-reader.js";
import type {
  GraphQueryRepository,
  NodeListInput,
} from "../src/application/graph-query-ports.js";
import type { KnowledgeGraph } from "../src/domain/graph.js";
import type { Entity } from "../src/domain/entity.js";
import type { Relation } from "../src/domain/relation.js";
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
  name: "Demo",
  description: "",
  status: "active",
  preventSelfReview: false,
  requireReviewerRole: "manager",
  createdBy: 9,
  createdAt: new Date(0),
  updatedAt: new Date(0),
};

const node: Entity = {
  id: 7,
  publicId: "n00000000001",
  orgId: 1,
  namespaceId: 2,
  classId: 3,
  classKey: "policy",
  className: "Policy",
  canonicalName: "退货政策",
  normalizedName: "退货政策",
  properties: { days: 14 },
  visibility: "space",
  mergedInto: null,
  mergedIntoPublicId: null,
  version: 1,
  status: "published",
  confidence: null,
};

const relation: Relation = {
  id: 8,
  publicId: "r00000000001",
  orgId: 1,
  namespaceId: 2,
  subjectId: 7,
  relationTypeId: 4,
  relationTypeName: "包含",
  subjectPublicId: "n00000000001",
  objectPublicId: "n00000000002",
  objectId: 9,
  properties: {},
  validFrom: new Date(0),
  validTo: null,
  visibility: "space",
  version: 1,
  status: "published",
};

describe("GraphChatReader", () => {
  it("finds node names inside the question and returns the node detail with evidence", async () => {
    let listedNamespaces: number[] | undefined;
    const graphs = {
      async list(input: { namespaceIds: number[] }) {
        listedNamespaces = input.namespaceIds;
        return { items: [graph], nextCursor: null };
      },
      async findByPublicId() {
        return graph;
      },
    } as unknown as GraphRepository;
    const nodeListCalls: Array<string | undefined> = [];
    const query = {
      async listNodes(input: NodeListInput) {
        nodeListCalls.push(input.q);
        if (input.q === undefined) {
          return { items: [node], nextCursor: null };
        }
        return { items: [], nextCursor: null };
      },
      async listRelations() {
        return { items: [], nextCursor: null };
      },
      async findNode() {
        return node;
      },
      async relationsForNode() {
        return { outgoing: [relation], incoming: [] };
      },
      async evidenceFor() {
        return [
          {
            publicId: "ev00000000001",
            content: "14 天无理由退货",
            page: 2,
            documentPublicId: "doc0000000001",
            passagePublicId: "psg0000000001",
            targetType: "entity" as const,
            targetPublicId: "n00000000001",
          },
        ];
      },
      async neighbors() {
        return { nodes: [], edges: [] };
      },
    } as unknown as GraphQueryRepository;

    const authority = fakeAuthority();
    const reader = new GraphChatReader(graphs, query, authority);
    const bundles = await reader.collect({
      ctx: await fakeCtx(authority, 2),
      question: "退货政策是什么？",
    });

    expect(listedNamespaces).toEqual([2]);
    expect(nodeListCalls).toEqual(["退货政策是什么？", undefined]);
    expect(bundles).toHaveLength(1);
    expect(bundles[0]).toMatchObject({
      graphPublicId: graph.publicId,
      graphName: "Demo",
      nodes: [
        {
          publicId: "n00000000001",
          name: "退货政策",
          className: "Policy",
          properties: { days: 14 },
        },
      ],
      relations: [
        {
          publicId: "r00000000001",
          type: "包含",
          subjectName: "退货政策",
          objectName: "n00000000002",
        },
      ],
      evidence: [
        {
          publicId: "ev00000000001",
          content: "14 天无理由退货",
          page: 2,
          targetType: "entity",
        },
      ],
    });
  });
});
