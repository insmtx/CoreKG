import { describe, expect, it } from "vitest";
import { FakeChatModel } from "./support/fake-model.js";
import { serviceWith } from "./support/chat-fixture.js";

async function agentSession(service: ReturnType<typeof serviceWith>["service"]) {
  return service.createSession({ orgId: 1, userId: 2, namespaceIds: [10], mode: "forest_agent" });
}

describe("forest_agent mode", () => {
  it("searches once and then answers with deduped citations", async () => {
    const model = new FakeChatModel({
      replies: [
        '{"action":"search","query":"退货"}',
        '{"action":"answer","content":"14 天[1]"}',
      ],
    });
    const { service } = serviceWith(model);
    const session = await agentSession(service);
    const { answer } = await service.ask({
      orgId: 1,
      userId: 2,
      sessionId: session.id,
      question: "退货政策？",
    });

    expect(answer.content).toBe("14 天[1]");
    expect(answer.references.map((reference) => reference.refPublicId)).toEqual(["P1"]);
    expect(model.chatCalls).toHaveLength(2);
    expect(answer.degraded).toEqual([]);
  });

  it("treats a non-JSON reply as the final answer", async () => {
    const model = new FakeChatModel({ replies: ["直接回答：不知道"] });
    const { service } = serviceWith(model);
    const session = await agentSession(service);
    const { answer } = await service.ask({
      orgId: 1,
      userId: 2,
      sessionId: session.id,
      question: "hi",
    });
    expect(answer.content).toBe("直接回答：不知道");
    expect(model.chatCalls).toHaveLength(1);
  });

  it("forces an answer on the third call and marks the round limit", async () => {
    const model = new FakeChatModel({
      replies: [
        '{"action":"search","query":"a"}',
        '{"action":"search","query":"b"}',
        "强制答案[1]",
      ],
    });
    const { service } = serviceWith(model);
    const session = await agentSession(service);
    const { answer } = await service.ask({
      orgId: 1,
      userId: 2,
      sessionId: session.id,
      question: "hi",
    });
    expect(answer.content).toBe("强制答案[1]");
    expect(answer.degraded).toContain("agent_round_limit");
    expect(model.chatCalls).toHaveLength(3);
  });
});
