import type { NamespacePluginGate } from "@corekg/framework";
import { AgentAnswer, AnswerService, ChatService, PiAgentAnswer } from "../../src/index.js";
import type { ContextPort, GraphChatPort } from "../../src/application/ports.js";
import { fakeExcel } from "./fake-excel.js";
import { FakeChatRepository } from "./fake-chat.repository.js";
import { FakeChatModel } from "./fake-model.js";

export function contextWith(
  items: Array<{ id: string; content: string }> = [{ id: "P1", content: "policy" }],
  degraded: string[] = [],
): ContextPort {
  return {
    async resolve() {
      return {
        degraded,
        items: items.map((item) => ({
          kind: "passage" as const,
          passagePublicId: item.id,
          namespaceId: 10,
          documentPublicId: `D${item.id}`,
          documentVersionPublicId: `V${item.id}`,
          content: item.content,
          evidence: [
            { publicId: `E${item.id}`, type: "document_passage", page: 1, blockId: "b1" },
          ],
        })),
      };
    },
  };
}

export function serviceWith(
  model: FakeChatModel,
  context: ContextPort = contextWith(),
  gate?: NamespacePluginGate,
  graph?: GraphChatPort,
) {
  const repository = new FakeChatRepository();
  return {
    repository,
    model,
    service: new ChatService({
      repository,
      answers: new AnswerService({ context, model }),
      agent: new AgentAnswer({ context, model }),
      piAgent: new PiAgentAnswer({ context, model }),
      model,
      excel: fakeExcel,
      ...(graph === undefined ? {} : { graph }),
      ...(gate === undefined ? {} : { gate }),
    }),
  };
}
