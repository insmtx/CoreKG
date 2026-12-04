import type { ChatReference } from "../domain/message.js";
import type { ChatModelPort, ContextPort } from "./ports.js";
import { buildSystemPrompt } from "./prompt.js";

export interface AnswerDeps {
  context: ContextPort;
  model: ChatModelPort;
}

export interface AnswerInput {
  orgId: number;
  spaceIds: number[];
  subject: { type: "user" | "api_key"; id: number };
  question: string;
}

export interface AnswerResult {
  content: string;
  tokensIn: number;
  tokensOut: number;
  references: ChatReference[];
  degraded: string[];
}

const MAX_CONTEXT_TOKENS = 8_000;

/** Grounded answer; citations come from the context package, never from the model. */
export class AnswerService {
  constructor(private readonly deps: AnswerDeps) {}

  async forest(input: AnswerInput): Promise<AnswerResult> {
    const context = await this.deps.context.resolve({
      orgId: input.orgId,
      spaceIds: input.spaceIds,
      subject: input.subject,
      task: { type: "qa", subjects: [{ type: "question", name: input.question }] },
      maxTokens: MAX_CONTEXT_TOKENS,
    });

    const references: ChatReference[] = [];
    const lines = context.items.map((item, index) => {
      const evidence = item.evidence[0];
      if (evidence !== undefined) {
        references.push({
          passagePublicId: item.passagePublicId,
          documentPublicId: item.documentPublicId,
          documentVersionPublicId: item.documentVersionPublicId,
          type: evidence.type,
          page: evidence.page,
          blockId: evidence.blockId,
        });
      }
      return `[${index + 1}] ${item.content}`;
    });

    const result = await this.deps.model.chat({
      orgId: input.orgId,
      scene: "qa",
      messages: [
        { role: "system", content: buildSystemPrompt(lines.join("\n\n")) },
        { role: "user", content: input.question },
      ],
    });
    return { ...result, references, degraded: context.degraded };
  }

  async direct(input: AnswerInput): Promise<AnswerResult> {
    const result = await this.deps.model.chat({
      orgId: input.orgId,
      scene: "qa",
      messages: [{ role: "user", content: input.question }],
    });
    return { ...result, references: [], degraded: [] };
  }
}
