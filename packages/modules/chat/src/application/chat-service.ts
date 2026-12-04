import { AppError } from "@corekg/framework";
import type { ChatMessage, ChatReference } from "../domain/message.js";
import { isModeAvailable } from "../domain/mode.js";
import type { ChatMode, ChatSession } from "../domain/session.js";
import type { AnswerResult, AnswerService, PreparedAnswer } from "./answer-service.js";
import type { ChatModelPort, ChatRepository } from "./ports.js";

export const TITLE_MAX_LENGTH = 30;

export interface ChatServiceDeps {
  repository: ChatRepository;
  answers: AnswerService;
  model: ChatModelPort;
}

export interface CreateSessionInput {
  orgId: number;
  userId: number;
  spaceIds: number[];
  mode: ChatMode;
  title?: string;
}

export interface AskInput {
  orgId: number;
  userId: number;
  sessionId: number;
  question: string;
  mode?: ChatMode;
}

export interface AskResult {
  userMessage: ChatMessage;
  answer: ChatMessage;
}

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
  answerInput: {
    orgId: number;
    spaceIds: number[];
    subject: { type: "user"; id: number };
    question: string;
  };
}

export class ChatService {
  constructor(private readonly deps: ChatServiceDeps) {}

  async createSession(input: CreateSessionInput): Promise<ChatSession> {
    if (input.spaceIds.length === 0) {
      throw new AppError("invalid_argument", 400, "space_ids_required");
    }
    return this.deps.repository.createSession({
      orgId: input.orgId,
      userId: input.userId,
      spaceIds: input.spaceIds,
      mode: input.mode,
      title: input.title ?? "",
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
      const prepared = await this.prepare(started);
      const result = await this.deps.model.chat({
        orgId: input.orgId,
        scene: "qa",
        messages: prepared.messages,
      });
      const answer = await this.finish(started, {
        ...result,
        references: prepared.references,
        degraded: prepared.degraded,
      });
      return { userMessage: started.userMessage, answer };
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
    const prepared = await this.prepareOrFail(started);
    const chunks = this.deps.model.chatStream({
      orgId: input.orgId,
      scene: "qa",
      messages: prepared.messages,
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
        await this.updateMessage(started, { content, status: "aborted", tokensOut });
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
    if (!isModeAvailable(mode)) {
      throw new AppError("not_implemented", 501, "capability_unavailable", {
        capability: `chat_mode:${mode}`,
      });
    }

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
      answerInput: {
        orgId: input.orgId,
        spaceIds: session.spaceIds,
        subject: { type: "user", id: input.userId },
        question: input.question,
      },
    };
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
    return updated;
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
