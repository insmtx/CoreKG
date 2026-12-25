import type { Id } from "@corekg/shared";
import type { KnowledgeGraph } from "../domain/graph.js";
import { normalizeEntityName } from "../domain/entity.js";
import type { Relation } from "../domain/relation.js";
import type { GraphRepository } from "./graph-ports.js";
import { GraphQueryService } from "./graph-query-service.js";
import type { GraphQueryRepository } from "./graph-query-ports.js";

export interface GraphChatReaderInput {
  orgId: Id;
  namespaceId: Id;
  question: string;
}

export interface GraphChatNode {
  publicId: string;
  name: string;
  className: string;
  properties: Record<string, unknown>;
}

export interface GraphChatRelation {
  publicId: string;
  type: string;
  subjectPublicId: string;
  objectPublicId: string;
  subjectName: string;
  objectName: string;
}

export interface GraphChatEvidence {
  publicId: string;
  content: string;
  page: number | null;
  targetType: "entity" | "relation";
}

export interface GraphChatBundle {
  graphPublicId: string;
  graphName: string;
  nodes: GraphChatNode[];
  relations: GraphChatRelation[];
  evidence: GraphChatEvidence[];
}

const MAX_GRAPHS = 50;
const MAX_SEEDS = 5;

/**
 * Gathers published graph context for chat: finds seed nodes by question text
 * and returns node details (neighbors + evidence) from the existing query service.
 */
export class GraphChatReader {
  private readonly queryService: GraphQueryService;

  constructor(
    private readonly graphs: GraphRepository,
    query: GraphQueryRepository,
  ) {
    this.queryService = new GraphQueryService(graphs, query);
  }

  async collect(input: GraphChatReaderInput): Promise<GraphChatBundle[]> {
    if (!Number.isInteger(input.namespaceId) || input.namespaceId <= 0) {
      return [];
    }
    const page = await this.graphs.list({
      orgId: input.orgId,
      namespaceIds: [input.namespaceId],
      cursor: undefined,
      limit: MAX_GRAPHS,
    });
    const bundles: GraphChatBundle[] = [];
    for (const graph of page.items) {
      if (graph.status === "archived") {
        continue;
      }
      const bundle = await this.bundleOf(graph, input);
      if (
        bundle.nodes.length > 0 ||
        bundle.relations.length > 0 ||
        bundle.evidence.length > 0
      ) {
        bundles.push(bundle);
      }
    }
    return bundles;
  }

  private async bundleOf(
    graph: KnowledgeGraph,
    input: GraphChatReaderInput,
  ): Promise<GraphChatBundle> {
    const seeds = await this.seedsOf(graph, input);
    const nodes = new Map<string, GraphChatNode>();
    const relations = new Map<string, Relation>();
    const evidence = new Map<string, GraphChatEvidence>();

    for (const publicId of seeds) {
      const detail = await this.queryService.node(input.orgId, graph.publicId, publicId);
      nodes.set(detail.node.publicId, {
        publicId: detail.node.publicId,
        name: detail.node.canonicalName,
        className: detail.node.className,
        properties: detail.node.properties,
      });
      for (const relation of [...detail.outgoing, ...detail.incoming]) {
        relations.set(relation.publicId, relation);
      }
      for (const item of detail.evidence) {
        if (!evidence.has(item.publicId)) {
          evidence.set(item.publicId, {
            publicId: item.publicId,
            content: item.content,
            page: item.page,
            targetType: item.targetType,
          });
        }
      }
    }

    return {
      graphPublicId: graph.publicId,
      graphName: graph.name,
      nodes: [...nodes.values()],
      relations: [...relations.values()].map((relation) => ({
        publicId: relation.publicId,
        type: relation.relationTypeName,
        subjectPublicId: relation.subjectPublicId,
        objectPublicId: relation.objectPublicId,
        subjectName: nodes.get(relation.subjectPublicId)?.name ?? relation.subjectPublicId,
        objectName: nodes.get(relation.objectPublicId)?.name ?? relation.objectPublicId,
      })),
      evidence: [...evidence.values()],
    };
  }

  private async seedsOf(
    graph: KnowledgeGraph,
    input: GraphChatReaderInput,
  ): Promise<string[]> {
    const seeds = new Set<string>();
    const directNodes = await this.queryService.listNodes(input.orgId, graph.publicId, {
      q: input.question,
      tagId: undefined,
      cursor: undefined,
      limit: 10,
    });
    for (const node of directNodes.items) {
      seeds.add(node.publicId);
    }
    const directRelations = await this.queryService.listRelations(
      input.orgId,
      graph.publicId,
      {
        subject: undefined,
        object: undefined,
        typeId: undefined,
        q: input.question,
        cursor: undefined,
        limit: 10,
      },
    );
    for (const relation of directRelations.items) {
      seeds.add(relation.subjectPublicId);
      seeds.add(relation.objectPublicId);
    }

    if (seeds.size === 0) {
      // Question often contains a node name as a substring; scan a bounded page.
      const all = await this.queryService.listNodes(input.orgId, graph.publicId, {
        q: undefined,
        tagId: undefined,
        cursor: undefined,
        limit: 200,
      });
      const normalizedQuestion = normalizeEntityName(input.question);
      for (const node of all.items) {
        if (
          node.normalizedName.length >= 2 &&
          normalizedQuestion.includes(node.normalizedName)
        ) {
          seeds.add(node.publicId);
        }
        if (seeds.size >= MAX_SEEDS) {
          break;
        }
      }
    }

    if (seeds.size === 0) {
      for (const term of termsOf(input.question)) {
        const found = await this.queryService.listNodes(input.orgId, graph.publicId, {
          q: term,
          tagId: undefined,
          cursor: undefined,
          limit: 5,
        });
        for (const node of found.items) {
          seeds.add(node.publicId);
        }
        if (seeds.size >= MAX_SEEDS) {
          break;
        }
      }
    }

    return [...seeds].slice(0, MAX_SEEDS);
  }
}

function termsOf(question: string): string[] {
  return question
    .split(/[\s,，。？?.;；:：!！、'"“”‘’()（）[\]{}]+/)
    .map((term) => term.trim())
    .filter((term) => term.length >= 2);
}
