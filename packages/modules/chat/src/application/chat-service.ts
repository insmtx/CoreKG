import type { ExcelQaService, ExcelQueryPort, ExcelSheetRef } from "@corekg/context";
import {
  allowAllPluginGate,
  AppError,
  type NamespacePluginGate,
} from "@corekg/framework";
import type { ChatMessage, ChatReference } from "../domain/message.js";
import { isModeAvailable, modePluginKey } from "../domain/mode.js";
import type { ChatMode, ChatSession } from "../domain/session.js";
import type {
  AgentAnswer,
  AnswerResult,
  AnswerService,
  PreparedAnswer,
} from "./answer-service.js";
import { GraphAnswer } from "./graph-answer.js";
import type { PiAgentAnswer } from "./pi-agent.js";
import type { ChatModelPort, ChatRepository, GraphChatPort } from "./ports.js";

export const TITLE_MAX_LENGTH = 30;

export interface ChatServiceDeps {
  repository: ChatRepository;
  answers: AnswerService;
  model: ChatModelPort;
  agent: AgentAnswer;
  piAgent?: PiAgentAnswer;
  excel: { tables: ExcelQueryPort; service: ExcelQaService };
  /** Graph query capability for graph mode; absent only in partial assemblies. */
  graph?: GraphChatPort;
  /** Namespace plugin gate for non-baseline chat modes; defaults to allow-all. */
  gate?: NamespacePluginGate;
  /**
   * Fires after a completed assistant message persists (memory auto-extraction).
   * Called fire-and-forget: never awaited, never allowed to fail the response.
   */
  onTurnCompleted?: (event: TurnCompletedEvent) => Promise<void> | void;
  onTurnCompletedError?: (error: unknown) => void;
}

/** One fully persisted Q/A turn; ids are numeric internal message ids. */
export interface TurnCompletedEvent {
  orgId: number;
  namespaceId: number;
  userId: number;
  sessionId: number;
  userMessageId: number;
  assistantMessageId: number;
  question: string;
  answer: string;
}

export interface CreateSessionInput {
  orgId: number;
  userId: number;
  namespaceId: number;
  mode: ChatMode;
  title?: string;
  projectId?: number | null;
}

export interface AskInput {
  orgId: number;
  userId: number;
  sessionId: number;
  question: string;
  mode?: ChatMode;
  /** Required by excel mode; the route loads and authorizes them first. */
  sheets?: ExcelSheetRef[];
}

export interface AskResult {
  userMessage: ChatMessage;
  answer: ChatMessage;
  /** Only excel mode fills this; it mirrors `/v3/excel/ask`. */
  excel?: { sql: string; columns: string[]; rows: string[][]; sheets: Array<{ id: string; name: string }> };
}

export interface AnswerOnceInput {
  orgId: number;
  /** A user id or an api key id, matching `subject.type`. */
  subjectId: number;
  subjectType: "user" | "api_key";
  namespaceId?: number | undefined;
  question: string;
  mode?: ChatMode;
  sheets?: ExcelSheetRef[];
}

export type AnswerOnceEvent =
  | { type: "delta"; content: string }
  | { type: "references"; references: ChatReference[] }
  | { type: "done"; degraded: string[]; tokensIn: number; tokensOut: number };

export type ChatStreamEvent =
  | { type: "message"; message: ChatMessage }
  | { type: "delta"; content: string }
  | { type: "references"; references: ChatReference[] }
  | {
      type: "done";
      message: ChatMessage;
      usage: { in: number; out: number };
      degraded: string[];
    }
  | { type: "error"; error: unknown };

interface StartedAsk {
  userMessage: ChatMessage;
  assistant: ChatMessage;
  mode: ChatMode;
  sessionId: number;
  namespaceId: number;
  userId: number;
  answerInput: {
    orgId: number;
    namespaceId: number;
    subject: { type: "user" | "api_key"; id: number };
    question: string;
  };
}

export class ChatService {
  constructor(private readonly deps: ChatServiceDeps) {}

  async createSession(input: CreateSessionInput): Promise<ChatSession> {
    if (!Number.isInteger(input.namespaceId) || input.namespaceId <= 0) {
      throw new AppError("invalid_argument", 400, "namespace_id_required");
    }
    await this.requireModeCapability(input.mode, input.namespaceId);
    return this.deps.repository.createSession({
      orgId: input.orgId,
      userId: input.userId,
      namespaceId: input.namespaceId,
      mode: input.mode,
      title: input.title ?? "",
      ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
    });
  }

  /** Owned session lookup; another owner sees the same 404 as a missing one. */
  async sessionOf(orgId: number, userId: number, sessionId: number): Promise<ChatSession> {
    const session = await this.deps.repository.findSession(orgId, sessionId);
    if (session === undefined || session.userId !== userId) {
      throw new AppError("not_found", 404, "chat_session_not_found");
    }
    return session;
  }

  async ask(input: AskInput): Promise<AskResult> {
    const started = await this.start(input);
    try {
      const result = await this.compute(started, input.sheets);
      const answer = await this.finish(started, result.answer);
      return {
        userMessage: started.userMessage,
        answer,
        ...(result.excel === undefined ? {} : { excel: result.excel }),
      };
    } catch (error) {
      await this.fail(started, error);
      throw error;
    }
  }

  /**
   * Persists both messages before the first event, then streams. An error
   * before the first event is thrown (the caller can still answer 429/503 as
   * plain JSON); after that it becomes an `error` event and no `done` follows.
   */
  async *askStream(input: AskInput & { signal?: AbortSignal }): AsyncGenerator<ChatStreamEvent> {
    const started = await this.start(input);
    if (
      started.mode === "excel" ||
      started.mode === "forest_agent" ||
      started.mode === "agent" ||
      started.mode === "graph"
    ) {
      // Excel, graph and both agent modes are not incremental; one delta keeps the contract.
      let result: AnswerResult;
      try {
        result = (await this.compute(started, input.sheets, input.signal)).answer;
      } catch (error) {
        if (input.signal?.aborted === true) {
          await this.updateMessage(started, { content: "", status: "aborted" });
          return;
        }
        await this.fail(started, error);
        throw error;
      }
      yield { type: "message", message: started.assistant };
      yield { type: "delta", content: result.content };
      yield { type: "references", references: result.references };
      const message = await this.finish(started, result);
      yield {
        type: "done",
        message,
        usage: { in: result.tokensIn, out: result.tokensOut },
        degraded: result.degraded,
      };
      return;
    }

    const prepared = await this.prepareOrFail(started);
    const chunks = this.deps.model.chatStream({
      orgId: input.orgId,
      scene: "qa",
      messages: prepared.messages,
      ...generationOptions(prepared),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    });

    let content = "";
    let tokensOut = 0;
    let announced = false;
    const iterator = chunks[Symbol.asyncIterator]();
    try {
      // Prime before the message event so connect/quota errors stay pre-stream.
      const first = await iterator.next();
      yield { type: "message", message: started.assistant };
      announced = true;

      let next = first;
      while (!next.done) {
        if (next.value.delta !== "") {
          content += next.value.delta;
          yield { type: "delta", content: next.value.delta };
        }
        if (next.value.tokensOut !== null) {
          tokensOut = next.value.tokensOut;
        }
        next = await iterator.next();
      }

      yield { type: "references", references: prepared.references };
      const message = await this.finish(started, {
        content,
        tokensIn: 0,
        tokensOut,
        references: prepared.references,
        degraded: prepared.degraded,
      });
      yield {
        type: "done",
        message,
        usage: { in: 0, out: tokensOut },
        degraded: prepared.degraded,
      };
    } catch (error) {
      if (input.signal?.aborted === true) {
        await this.updateMessage(started, {
          content,
          status: "aborted",
          references: prepared.references,
          degraded: prepared.degraded,
          tokensOut,
        });
        return;
      }
      await this.fail(started, error, content);
      if (!announced) {
        throw error;
      }
      yield { type: "error", error };
    } finally {
      await iterator.return?.(undefined);
    }
  }

  private async start(input: AskInput): Promise<StartedAsk> {
    const session = await this.sessionOf(input.orgId, input.userId, input.sessionId);
    const mode = input.mode ?? session.mode;
    await this.assertModeUsable(mode, session.namespaceId);

    const userMessage = await this.deps.repository.appendMessage({
      orgId: input.orgId,
      sessionId: session.id,
      role: "user",
      content: input.question,
      status: "completed",
      mode,
    });
    if (session.title === "") {
      await this.deps.repository.updateSession(input.orgId, input.userId, session.id, {
        title: input.question.slice(0, TITLE_MAX_LENGTH),
      });
    }
    const assistant = await this.deps.repository.appendMessage({
      orgId: input.orgId,
      sessionId: session.id,
      role: "assistant",
      content: "",
      status: "streaming",
      mode,
    });
    return {
      userMessage,
      assistant,
      mode,
      sessionId: session.id,
      namespaceId: session.namespaceId,
      userId: input.userId,
      answerInput: {
        orgId: input.orgId,
        namespaceId: session.namespaceId,
        subject: { type: "user", id: input.userId },
        question: input.question,
      },
    };
  }

  /**
   * Stateless answer for the OpenAI-compatible endpoint: no session or message
   * rows are written, permissions still come from the injected subject.
   */
  async answerOnce(
    input: AnswerOnceInput,
  ): Promise<AnswerResult & { excel?: AskResult["excel"] }> {
    const namespaceId = input.namespaceId ?? 0;
    const mode = input.mode ?? (namespaceId > 0 ? "forest" : "direct");
    const result = await this.runMode(
      mode,
      {
        orgId: input.orgId,
        namespaceId,
        subject: { type: input.subjectType, id: input.subjectId },
        question: input.question,
      },
      input.sheets,
    );
    return result.excel === undefined
      ? result.answer
      : { ...result.answer, excel: result.excel };
  }

  async *answerOnceStream(
    input: AnswerOnceInput & { signal?: AbortSignal },
  ): AsyncGenerator<AnswerOnceEvent> {
    const namespaceId = input.namespaceId ?? 0;
    const mode = input.mode ?? (namespaceId > 0 ? "forest" : "direct");
    await this.assertModeUsable(mode, namespaceId);
    const answerInput = {
      orgId: input.orgId,
      namespaceId,
      subject: { type: input.subjectType, id: input.subjectId },
      question: input.question,
    };
    if (
      mode === "excel" ||
      mode === "forest_agent" ||
      mode === "agent" ||
      mode === "graph"
    ) {
      const result = await this.executeMode(mode, answerInput, input.sheets, input.signal);
      yield { type: "delta", content: result.answer.content };
      yield { type: "references", references: result.answer.references };
      yield {
        type: "done",
        degraded: result.answer.degraded,
        tokensIn: result.answer.tokensIn,
        tokensOut: result.answer.tokensOut,
      };
      return;
    }

    const prepared =
      mode === "direct"
        ? await this.deps.answers.prepareDirect(answerInput)
        : await this.deps.answers.prepareForest(answerInput);
    let tokensOut = 0;
    for await (const chunk of this.deps.model.chatStream({
      orgId: input.orgId,
      scene: "qa",
      messages: prepared.messages,
      ...generationOptions(prepared),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })) {
      if (chunk.delta !== "") {
        yield { type: "delta", content: chunk.delta };
      }
      if (chunk.tokensOut !== null) {
        tokensOut = chunk.tokensOut;
      }
    }
    yield { type: "references", references: prepared.references };
    yield {
      type: "done",
      degraded: prepared.degraded,
      tokensIn: 0,
      tokensOut,
    };
  }

  private async runMode(
    mode: ChatMode,
    answerInput: StartedAsk["answerInput"],
    sheets: ExcelSheetRef[] | undefined,
    signal?: AbortSignal,
  ): Promise<{ answer: AnswerResult; excel?: AskResult["excel"] }> {
    await this.assertModeUsable(mode, answerInput.namespaceId);
    return this.executeMode(mode, answerInput, sheets, signal);
  }

  /** Routes check this before resolving mode-specific inputs such as sheets. */
  async assertModeEnabled(mode: ChatMode, namespaceId: number): Promise<void> {
    await this.requireModeCapability(mode, namespaceId);
  }

  /** Gate first so a disabled graph capability is explicit 409, not 501. */
  private async assertModeUsable(
    mode: ChatMode,
    namespaceId: number,
  ): Promise<void> {
    await this.requireModeCapability(mode, namespaceId);
    if (!isModeAvailable(mode)) {
      throw new AppError("not_implemented", 501, "capability_unavailable", {
        capability: `chat_mode:${mode}`,
      });
    }
  }

  private async requireModeCapability(
    mode: ChatMode,
    namespaceId: number,
  ): Promise<void> {
    const pluginKey = modePluginKey(mode);
    if (pluginKey === undefined) {
      return;
    }
    if (!Number.isInteger(namespaceId) || namespaceId <= 0) {
      throw new AppError("invalid_argument", 400, "namespace_id_required");
    }
    const gate = this.deps.gate ?? allowAllPluginGate;
    await gate.requireEnabled(namespaceId, pluginKey);
  }

  private async executeMode(
    mode: ChatMode,
    answerInput: StartedAsk["answerInput"],
    sheets: ExcelSheetRef[] | undefined,
    signal?: AbortSignal,
  ): Promise<{ answer: AnswerResult; excel?: AskResult["excel"] }> {
    if (mode === "excel") {
      if (sheets === undefined || sheets.length === 0) {
        throw new AppError("invalid_argument", 400, "sheet_ids_required");
      }
      const result = await this.deps.excel.service.ask({
        orgId: answerInput.orgId,
        sheets,
        question: answerInput.question,
      });
      return {
        answer: {
          content: result.answer,
          tokensIn: 0,
          tokensOut: 0,
          degraded: [],
          references: result.sheets.map((sheet) => ({
            kind: "external",
            refPublicId: sheet.id,
            type: "excel_sheet",
            page: null,
            blockId: "",
          })),
        },
        excel: {
          sql: result.sql,
          columns: result.columns,
          rows: result.rows,
          sheets: result.sheets,
        },
      };
    }
    if (mode === "forest_agent") {
      return { answer: await this.deps.agent.run(answerInput) };
    }
    if (mode === "agent") {
      const piAgent = this.deps.piAgent;
      if (piAgent === undefined) {
        throw new AppError("not_implemented", 501, "agent_runtime_unavailable");
      }
      return { answer: await piAgent.run(answerInput, signal) };
    }
    if (mode === "graph") {
      const graph = this.deps.graph;
      if (graph === undefined) {
        throw new AppError("not_implemented", 501, "graph_query_unavailable");
      }
      return { answer: await new GraphAnswer({ graph, model: this.deps.model }).run(answerInput) };
    }
    const prepared =
      mode === "direct"
        ? await this.deps.answers.prepareDirect(answerInput)
        : await this.deps.answers.prepareForest(answerInput);
    const result = await this.deps.model.chat({
      orgId: answerInput.orgId,
      scene: "qa",
      messages: prepared.messages,
      ...generationOptions(prepared),
    });
    return {
      answer: {
        ...result,
        references: prepared.references,
        degraded: prepared.degraded,
      },
    };
  }

  private async compute(
    started: StartedAsk,
    sheets: ExcelSheetRef[] | undefined,
    signal?: AbortSignal,
  ): Promise<{ answer: AnswerResult; excel?: AskResult["excel"] }> {
    return this.executeMode(started.mode, started.answerInput, sheets, signal);
  }

  private async prepareOrFail(started: StartedAsk): Promise<PreparedAnswer> {
    try {
      return await this.prepare(started);
    } catch (error) {
      await this.fail(started, error);
      throw error;
    }
  }

  private prepare(started: StartedAsk): Promise<PreparedAnswer> {
    return started.mode === "direct"
      ? this.deps.answers.prepareDirect(started.answerInput)
      : this.deps.answers.prepareForest(started.answerInput);
  }

  private async finish(started: StartedAsk, result: AnswerResult): Promise<ChatMessage> {
    const updated = await this.updateMessage(started, {
      content: result.content,
      status: "completed",
      references: result.references,
      degraded: result.degraded,
      tokensIn: result.tokensIn,
      tokensOut: result.tokensOut,
    });
    this.emitTurnCompleted(started, updated);
    return updated;
  }

  /** Fire-and-forget: a hook error must never fail or delay the turn. */
  private emitTurnCompleted(started: StartedAsk, updated: ChatMessage): void {
    const hook = this.deps.onTurnCompleted;
    if (hook === undefined) return;
    const report = (error: unknown): void => {
      this.deps.onTurnCompletedError?.(error);
    };
    const event: TurnCompletedEvent = {
      orgId: updated.orgId,
      namespaceId: started.namespaceId,
      userId: started.userId,
      sessionId: started.sessionId,
      userMessageId: started.userMessage.id,
      assistantMessageId: updated.id,
      question: started.answerInput.question,
      answer: updated.content,
    };
    try {
      const pending = hook(event);
      if (pending instanceof Promise) pending.catch(report);
    } catch (error) {
      report(error);
    }
  }

  private async fail(
    started: StartedAsk,
    error: unknown,
    content = "",
  ): Promise<ChatMessage> {
    return this.updateMessage(started, {
      content,
      status: "failed",
      error: messageOf(error),
    });
  }

  private async updateMessage(
    started: StartedAsk,
    patch: Parameters<ChatRepository["updateMessage"]>[2],
  ): Promise<ChatMessage> {
    await this.deps.repository.updateMessage(
      started.assistant.orgId,
      started.assistant.id,
      patch,
    );
    const stored = await this.deps.repository.findMessage(
      started.assistant.orgId,
      started.assistant.id,
    );
    return stored ?? { ...started.assistant, ...patch };
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function generationOptions(prepared: PreparedAnswer): {
  temperature?: number;
  maxTokens?: number;
} {
  return {
    ...(prepared.temperature === undefined ? {} : { temperature: prepared.temperature }),
    ...(prepared.maxTokens === undefined ? {} : { maxTokens: prepared.maxTokens }),
  };
}

