import type { ChatReference } from "../domain/message.js";
import type { AnswerInput, AnswerResult } from "./answer-service.js";
import type { ChatModelPort, GraphChatPort } from "./ports.js";
import { buildSystemPrompt } from "./prompt.js";

export interface GraphAnswerDeps {
  graph: GraphChatPort;
  model: ChatModelPort;
}

const MAX_GRAPH_ITEMS = 40;

/** Grounded answer over graph context; references snapshot public ids only. */
export class GraphAnswer {
  constructor(private readonly deps: GraphAnswerDeps) {}

  async run(input: AnswerInput): Promise<AnswerResult> {
    const bundles = await this.deps.graph.collect({
      orgId: input.orgId,
      namespaceIds: input.namespaceIds,
      subject: input.subject,
      question: input.question,
    });
    const blocks: string[] = [];
    const references: ChatReference[] = [];
    const seen = new Set<string>();

    const add = (content: string, reference: ChatReference): void => {
      if (blocks.length >= MAX_GRAPH_ITEMS) {
        return;
      }
      const key = `${reference.type}:${reference.refPublicId}`;
      if (seen.has(key)) {
        return;
      }
      seen.add(key);
      blocks.push(content);
      references.push(reference);
    };

    for (const bundle of bundles) {
      for (const node of bundle.nodes) {
        const properties =
          Object.keys(node.properties).length === 0
            ? ""
            : ` 属性 ${JSON.stringify(node.properties)}`;
        add(`(${bundle.graphName}) ${node.className} ${node.name}${properties}`, {
          kind: "external",
          refPublicId: node.publicId,
          type: "graph_entity",
          page: null,
          blockId: "",
        });
      }
      for (const relation of bundle.relations) {
        add(
          `(${bundle.graphName}) ${relation.subjectName} -[${relation.type}]-> ${relation.objectName}`,
          {
            kind: "external",
            refPublicId: relation.publicId,
            type: "graph_relation",
            page: null,
            blockId: "",
          },
        );
      }
      for (const evidence of bundle.evidence) {
        const page = evidence.page === null ? "" : ` 第 ${evidence.page} 页`;
        add(`(${bundle.graphName}) 证据${page}：${evidence.content}`, {
          kind: "external",
          refPublicId: evidence.publicId,
          type: "graph_evidence",
          page: evidence.page,
          blockId: "",
        });
      }
    }

    const context = blocks.map((line, index) => `[${index + 1}] ${line}`).join("\n\n");
    const result = await this.deps.model.chat({
      orgId: input.orgId,
      scene: "qa",
      messages: [
        { role: "system", content: buildSystemPrompt(context) },
        { role: "user", content: input.question },
      ],
    });
    return {
      ...result,
      references,
      degraded: [],
    };
  }
}
