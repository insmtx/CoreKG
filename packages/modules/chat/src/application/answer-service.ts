import type { ChatReference } from "../domain/message.js";
import type { ChatModelPort, ContextItem, ContextPort, PromptMessage } from "./ports.js";
import { buildSystemPrompt } from "./prompt.js";

function refPublicIdOf(item: ContextItem): string {
  return item.kind === "qa" ? item.qaPublicId : item.passagePublicId;
}

/** Maps a context item to its citation snapshot without optional-field guessing. */
export function chatReferenceOf(item: ContextItem): ChatReference {
  if (item.kind === "qa") {
    return {
      kind: "qa",
      refPublicId: item.qaPublicId,
      type: "qa_pair",
      page: null,
      blockId: "",
      quote: item.content,
      ...(item.sourceDocumentPublicId === undefined
        ? {}
        : { sourceDocumentPublicId: item.sourceDocumentPublicId }),
      ...(item.sourceSheetPublicId === undefined
        ? {}
        : { sourceSheetPublicId: item.sourceSheetPublicId }),
      ...(item.sourceRow === undefined ? {} : { sourceRow: item.sourceRow }),
    };
  }
  const evidence = item.evidence[0];
  return {
    kind: "passage",
    refPublicId: item.passagePublicId,
    passagePublicId: item.passagePublicId,
    documentPublicId: item.documentPublicId,
    documentVersionPublicId: item.documentVersionPublicId,
    type: evidence?.type ?? "document_passage",
    page: evidence?.page ?? null,
    blockId: evidence?.blockId ?? "",
    ...(item.headingPath === undefined ? {} : { headingPath: item.headingPath }),
    quote: item.content,
  };
}

/** Formats one context item for the grounded prompt; QA pairs keep their question. */
function contextLineOf(item: ContextItem, label: number): string {
  if (item.kind === "qa") {
    return `[${label}] 标准问答对 问题：${item.question} 答案：${item.content}`;
  }
  const headingPath = item.headingPath;
  const heading =
    headingPath === undefined || headingPath.length === 0
      ? ""
      : ` 标题：${headingPath.join(" / ")}`;
  return `[${label}]${heading} ${item.content}`;
}

export interface AnswerDeps {
  context: ContextPort;
  model: ChatModelPort;
}

export interface AnswerInput {
  orgId: number;
  namespaceId: number;
  subject: { type: "user" | "api_key"; id: number };
  question: string;
}

/** Prompt and citations ready for either the streaming or the blocking call. */
export interface PreparedAnswer {
  messages: PromptMessage[];
  references: ChatReference[];
  degraded: string[];
  temperature?: number;
  maxTokens?: number;
}

export interface AnswerResult {
  content: string;
  tokensIn: number;
  tokensOut: number;
  references: ChatReference[];
  degraded: string[];
}

const MAX_CONTEXT_TOKENS = 8_000;
/** Top reranked passages for grounded QA; keeps prefill latency and citation count bounded. */
const FOREST_CONTEXT_TOP_K = 12;
const FOREST_MAX_TOKENS = 1_200;
const DIRECT_MAX_TOKENS = 600;
export const DIRECT_SYSTEM_PROMPT = [
  "你是通用对话助手。回答要简洁：先给结论，再用不超过 5 条要点说明；",
  "总字数控制在 300 字以内，除非用户明确要求详细展开。",
  "不要输出与问题无关的内容，也不要复述问题。",
].join("\n");

/** Grounded answer; citations come from the context package, never from the model. */
export class AnswerService {
  constructor(private readonly deps: AnswerDeps) {}

  async prepareForest(input: AnswerInput): Promise<PreparedAnswer> {
    const context = await this.deps.context.resolve({
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      subject: input.subject,
      task: { type: "qa", subjects: [{ type: "question", name: input.question }] },
      topK: FOREST_CONTEXT_TOP_K,
      maxTokens: MAX_CONTEXT_TOKENS,
    });

    const references: ChatReference[] = [];
    const lines = context.items.map((item, index) => {
      references.push(chatReferenceOf(item));
      return contextLineOf(item, index + 1);
    });

    return {
      messages: [
        { role: "system", content: buildSystemPrompt(lines.join("\n\n")) },
        { role: "user", content: input.question },
      ],
      references,
      degraded: context.degraded,
      temperature: 0,
      maxTokens: FOREST_MAX_TOKENS,
    };
  }

  async prepareDirect(input: AnswerInput): Promise<PreparedAnswer> {
    return {
      messages: [
        { role: "system", content: DIRECT_SYSTEM_PROMPT },
        { role: "user", content: input.question },
      ],
      references: [],
      degraded: [],
      temperature: 0.2,
      maxTokens: DIRECT_MAX_TOKENS,
    };
  }

  async forest(input: AnswerInput): Promise<AnswerResult> {
    return this.complete(input, await this.prepareForest(input));
  }

  async direct(input: AnswerInput): Promise<AnswerResult> {
    return this.complete(input, await this.prepareDirect(input));
  }

  private async complete(input: AnswerInput, prepared: PreparedAnswer): Promise<AnswerResult> {
    const result = await this.deps.model.chat({
      orgId: input.orgId,
      scene: "qa",
      messages: prepared.messages,
      ...(prepared.temperature === undefined ? {} : { temperature: prepared.temperature }),
      ...(prepared.maxTokens === undefined ? {} : { maxTokens: prepared.maxTokens }),
    });
    return {
      ...result,
      references: prepared.references,
      degraded: prepared.degraded,
    };
  }
}

const AGENT_SYSTEM = [
  "你是知识库检索代理。需要资料时输出 JSON：{\"action\":\"search\",\"query\":\"...\"}；",
  "已有资料足够时输出 JSON：{\"action\":\"answer\",\"content\":\"...\"}。",
  "只输出一个 JSON 对象，不要 Markdown。引用资料时在句末用 [n]。",
].join("\n");

const AGENT_FORCE_ANSWER =
  "不要再检索。直接依据已有资料回答问题，引用用 [n]；资料不足就说明不知道。";

export const AGENT_ROUND_LIMIT = 3;

interface AgentDecision {
  action: "search" | "answer";
  query: string;
  content: string;
}

/** Three model calls at most; the third one is forced to answer. */
export class AgentAnswer {
  constructor(private readonly deps: AnswerDeps) {}

  async run(input: AnswerInput): Promise<AnswerResult> {
    const references = new Map<string, ChatReference>();
    const degraded = new Set<string>();
    let tokensIn = 0;
    let tokensOut = 0;
    const blocks: string[] = [];

    const search = async (query: string): Promise<void> => {
      const context = await this.deps.context.resolve({
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        subject: input.subject,
        task: { type: "qa", subjects: [{ type: "query", name: query }] },
        topK: 10,
      });
      for (const item of context.items) {
        const refPublicId = refPublicIdOf(item);
        if (references.has(refPublicId)) {
          continue;
        }
        references.set(refPublicId, chatReferenceOf(item));
        blocks.push(contextLineOf(item, references.size));
      }
      for (const marker of context.degraded) {
        degraded.add(marker);
      }
    };

    const decide = async (
      question: string,
    ): Promise<{ decision: AgentDecision | undefined; raw: string }> => {
      const result = await this.deps.model.chat({
        orgId: input.orgId,
        scene: "qa",
        messages: [
          { role: "system", content: AGENT_SYSTEM },
          { role: "user", content: buildAgentUser(question, blocks) },
        ],
      });
      tokensIn += result.tokensIn;
      tokensOut += result.tokensOut;
      return { decision: parseDecision(result.content), raw: result.content };
    };

    // shortcut: no wall-clock timeout on the agent rounds; add one when an
    // upstream starts stalling instead of finishing its stream.
    let step = await decide(input.question);
    if (step.decision?.action === "search") {
      await search(step.decision.query);
      step = await decide(input.question);
    }
    if (step.decision?.action === "search") {
      degraded.add("agent_round_limit");
      await search(step.decision.query);
      const forced = await this.deps.model.chat({
        orgId: input.orgId,
        scene: "qa",
        messages: [
          { role: "system", content: AGENT_FORCE_ANSWER },
          { role: "user", content: buildAgentUser(input.question, blocks) },
        ],
      });
      tokensIn += forced.tokensIn;
      tokensOut += forced.tokensOut;
      return {
        content: forced.content,
        tokensIn,
        tokensOut,
        references: [...references.values()],
        degraded: [...degraded],
      };
    }

    return {
      content: step.decision?.action === "answer" ? step.decision.content : step.raw,
      tokensIn,
      tokensOut,
      references: [...references.values()],
      degraded: [...degraded],
    };
  }
}

function buildAgentUser(question: string, blocks: string[]): string {
  if (blocks.length === 0) {
    return `问题: ${question}`;
  }
  return `问题: ${question}\n\n已有资料:\n${blocks.join("\n\n")}`;
}

function parseDecision(raw: string): AgentDecision | undefined {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) {
    return undefined;
  }
  const record = parsed as Record<string, unknown>;
  if (record.action === "search" && typeof record.query === "string" && record.query !== "") {
    return { action: "search", query: record.query, content: "" };
  }
  if (record.action === "answer" && typeof record.content === "string") {
    return { action: "answer", query: "", content: record.content };
  }
  return undefined;
}
