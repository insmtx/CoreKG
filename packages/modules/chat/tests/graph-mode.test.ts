import { describe, expect, it } from "vitest";
import type { GraphChatPort } from "../src/application/ports.js";
import { isModeAvailable } from "../src/index.js";
import { FakeChatModel } from "./support/fake-model.js";
import { serviceWith } from "./support/chat-fixture.js";
import { graphWith } from "./support/fake-graph.js";

describe("graph chat mode", () => {
  it("is available and answers with grounded graph context and evidence references", async () => {
    expect(isModeAvailable("graph")).toBe(true);
    const calls: Parameters<GraphChatPort["collect"]>[0][] = [];
    const inner = graphWith();
    const port: GraphChatPort = {
      async collect(input) {
        calls.push(input);
        return inner.collect(input);
      },
    };
    const model = new FakeChatModel({ reply: "14 天无理由退货[1]" });
    const { service } = serviceWith(model, undefined, undefined, port);
    const session = await service.createSession({
      orgId: 1,
      userId: 2,
      namespaceIds: [10],
      mode: "graph",
    });
    const { answer } = await service.ask({
      orgId: 1,
      userId: 2,
      sessionId: session.id,
      question: "退货政策？",
    });

    expect(calls).toEqual([
      {
        orgId: 1,
        namespaceIds: [10],
        subject: { type: "user", id: 2 },
        question: "退货政策？",
      },
    ]);
    expect(answer.content).toBe("14 天无理由退货[1]");
    expect(answer.status).toBe("completed");
    expect(answer.references).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ refPublicId: "n1", type: "graph_entity" }),
        expect.objectContaining({ refPublicId: "r1", type: "graph_relation" }),
        expect.objectContaining({
          refPublicId: "ev1",
          type: "graph_evidence",
          page: 2,
        }),
      ]),
    );
    const systemPrompt = model.chatCalls[0]!.messages[0]!.content;
    expect(systemPrompt).toContain("14 天无理由退货");
    expect(systemPrompt).toContain("退货政策");
    expect(model.chatCalls[0]!.messages[1]).toEqual({
      role: "user",
      content: "退货政策？",
    });
  });

  it("streams graph answers as one delta followed by references and done", async () => {
    const model = new FakeChatModel({ reply: "answer[1]" });
    const { service } = serviceWith(model, undefined, undefined, graphWith());
    const session = await service.createSession({
      orgId: 1,
      userId: 2,
      namespaceIds: [10],
      mode: "graph",
    });
    const events = [];
    for await (const event of service.askStream({
      orgId: 1,
      userId: 2,
      sessionId: session.id,
      question: "退货政策？",
    })) {
      events.push(event);
    }

    expect(events.map((event) => event.type)).toEqual([
      "message",
      "delta",
      "references",
      "done",
    ]);
    expect(events[1]).toMatchObject({ type: "delta", content: "answer[1]" });
    expect(events[2]).toMatchObject({
      type: "references",
      references: expect.arrayContaining([
        expect.objectContaining({ refPublicId: "ev1", type: "graph_evidence" }),
      ]),
    });
  });
});
