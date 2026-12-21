import { AppError, type Job, type JobHandler } from "@corekg/framework";
import type { AgentDirectory } from "@corekg/chat";
import type { SensitivityLevel } from "@corekg/permission";
import type { MemoryType } from "../domain/memory.js";
import type { MemoryExtractEvent } from "./memory-enqueuer.js";
import { MemoryWriteService } from "./memory-write-service.js";
import type { MemoryActor, MemoryScopeRef, MemoryWriteResult } from "./ports.js";

const INVALID = (field: string): AppError =>
  new AppError("invalid_argument", 400, `${field} is invalid`);

/** One memory candidate produced from a completed turn. */
export interface ExtractedMemory {
  memoryType: MemoryType;
  content: string;
  confidence?: number;
  importance?: number;
  sensitivity?: SensitivityLevel;
  provenance?: Record<string, unknown>;
  structured?: Record<string, unknown>;
}

export interface ExtractInput {
  orgId: number;
  namespaceId: number;
  userId: number;
  sessionId?: number;
  question: string;
  answer: string;
  userMessageId: number;
  assistantMessageId: number;
}

/** v1 default is ConversationEpisodeExtractor; model extraction is a later adapter. */
export interface MemoryExtractor {
  extract(input: ExtractInput): Promise<ExtractedMemory[]>;
}

export const EPISODE_MAX_CHARS = 2000;

/** Design §10.2.4: one completed turn becomes one episodic memory, no model call. */
export class ConversationEpisodeExtractor implements MemoryExtractor {
  async extract(input: ExtractInput): Promise<ExtractedMemory[]> {
    const raw = `Q: ${input.question}\nA: ${input.answer}`;
    return [
      {
        memoryType: "episodic",
        content: raw.length > EPISODE_MAX_CHARS ? raw.slice(0, EPISODE_MAX_CHARS) : raw,
        confidence: 0.6,
        importance: 0.4,
        sensitivity: "internal",
        provenance: {
          message_ids: [input.userMessageId, input.assistantMessageId],
          ...(input.sessionId === undefined ? {} : { session_id: input.sessionId }),
        },
      },
    ];
  }
}

export interface MemoryExtractionServiceDeps {
  writeService: MemoryWriteService;
  extractor?: MemoryExtractor;
  agentDirectory?: AgentDirectory;
  now?: () => Date;
}

export interface ExtractionSummary {
  written: number;
  deduplicated: number;
  skipped: number;
}

/**
 * Worker-side job body (design §10.2): extract a finished turn and persist it
 * through the authoritative write path. Errors propagate so the queue retries.
 */
export class MemoryExtractionService {
  private readonly extractor: MemoryExtractor;

  constructor(private readonly deps: MemoryExtractionServiceDeps) {
    this.extractor = deps.extractor ?? new ConversationEpisodeExtractor();
  }

  async extractConversation(payload: MemoryExtractEvent): Promise<ExtractionSummary> {
    const orgId = positiveInt(payload.orgId, "orgId");
    const userId = positiveInt(payload.userId, "userId");
    const userMessageId = positiveInt(payload.userMessageId, "userMessageId");
    const assistantMessageId = positiveInt(payload.assistantMessageId, "assistantMessageId");
    if (!Number.isInteger(payload.namespaceId) || payload.namespaceId < 0) {
      throw INVALID("namespaceId");
    }
    if (typeof payload.question !== "string" || typeof payload.answer !== "string") {
      throw INVALID("question/answer");
    }
    const sessionId =
      payload.sessionId === undefined ? undefined : positiveInt(payload.sessionId, "sessionId");

    const memories = await this.extractor.extract({
      orgId,
      namespaceId: payload.namespaceId,
      userId,
      ...(sessionId === undefined ? {} : { sessionId }),
      question: payload.question,
      answer: payload.answer,
      userMessageId,
      assistantMessageId,
    });

    const actor: MemoryActor = { orgId, namespaceId: payload.namespaceId, userId };
    let scope: MemoryScopeRef = { scopeType: "user" };
    // An agent-bound turn upgrades the scope; a stale/archived agent must not
    // fail the job, so it degrades back to the plain user scope instead.
    const agentId = payload.agentId;
    if (
      agentId !== undefined &&
      Number.isInteger(agentId) &&
      agentId > 0 &&
      this.deps.agentDirectory !== undefined
    ) {
      const agent = await this.deps.agentDirectory.get(orgId, agentId);
      if (agent !== undefined && agent.status === "active") {
        actor.agentId = agentId;
        scope = { scopeType: "user_agent" };
      }
    }

    const summary: ExtractionSummary = { written: 0, deduplicated: 0, skipped: 0 };
    for (const memory of memories) {
      const result: MemoryWriteResult = await this.deps.writeService.write(actor, {
        scope,
        memoryType: memory.memoryType,
        content: memory.content,
        ...(memory.confidence === undefined ? {} : { confidence: memory.confidence }),
        ...(memory.importance === undefined ? {} : { importance: memory.importance }),
        ...(memory.sensitivity === undefined ? {} : { sensitivity: memory.sensitivity }),
        ...(memory.provenance === undefined ? {} : { provenance: memory.provenance }),
        ...(memory.structured === undefined ? {} : { structured: memory.structured }),
      });
      if ("skipped" in result) summary.skipped += 1;
      else if (result.deduplicated) summary.deduplicated += 1;
      else summary.written += 1;
    }
    return summary;
  }
}

export function createMemoryExtractHandler(deps: {
  service: MemoryExtractionService;
}): JobHandler {
  return async (job: Job) => {
    const payload = job.payload;
    if (typeof payload !== "object" || payload === null) {
      throw INVALID("payload");
    }
    await deps.service.extractConversation(payload as MemoryExtractEvent);
  };
}

function positiveInt(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw INVALID(field);
  }
  return value;
}
