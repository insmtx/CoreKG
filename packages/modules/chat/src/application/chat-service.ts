import { AppError } from "@corekg/framework";
import type { ChatMessage } from "../domain/message.js";
import { isModeAvailable } from "../domain/mode.js";
import type { ChatMode, ChatSession } from "../domain/session.js";
import type { AnswerResult, AnswerService } from "./answer-service.js";
import type { ChatRepository } from "./ports.js";

export const TITLE_MAX_LENGTH = 30;

export interface ChatServiceDeps {
  repository: ChatRepository;
  answers: AnswerService;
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

    const answerInput = {
      orgId: input.orgId,
      spaceIds: session.spaceIds,
      subject: { type: "user" as const, id: input.userId },
      question: input.question,
    };
    let result: AnswerResult;
    try {
      result =
        mode === "direct"
          ? await this.deps.answers.direct(answerInput)
          : await this.deps.answers.forest(answerInput);
    } catch (error) {
      await this.deps.repository.appendMessage({
        orgId: input.orgId,
        sessionId: session.id,
        role: "assistant",
        content: "",
        status: "failed",
        mode,
        error: messageOf(error),
      });
      throw error;
    }

    const answer = await this.deps.repository.appendMessage({
      orgId: input.orgId,
      sessionId: session.id,
      role: "assistant",
      content: result.content,
      status: "completed",
      mode,
      references: result.references,
      degraded: result.degraded,
      tokensIn: result.tokensIn,
      tokensOut: result.tokensOut,
    });
    return { userMessage, answer };
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
