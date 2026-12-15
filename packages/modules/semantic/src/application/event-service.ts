import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { KnowledgeEvent } from "../domain/event.js";
import type { Visibility } from "../domain/status.js";
import type { EntityRepository, EventRepository, Page } from "./ports.js";

export interface CreateEventInput {
  orgId: Id;
  namespaceId: Id;
  eventType: string;
  subjectId: Id;
  occurredAt: Date;
  properties?: Record<string, unknown>;
  visibility?: Visibility;
  confidence?: number;
  createdBy: Id;
}

export class EventService {
  constructor(
    private readonly repo: EventRepository,
    private readonly entities: EntityRepository,
  ) {}

  async create(input: CreateEventInput): Promise<KnowledgeEvent> {
    const subject = await this.entities.findById(input.subjectId);
    if (
      subject === undefined ||
      subject.orgId !== input.orgId ||
      subject.namespaceId !== input.namespaceId
    ) {
      throw new AppError("not_found", 404, "entity not found");
    }

    return this.repo.insert({
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      eventType: input.eventType,
      subjectId: input.subjectId,
      occurredAt: input.occurredAt,
      properties: input.properties ?? {},
      visibility: input.visibility ?? "space",
      confidence: input.confidence ?? null,
      createdBy: input.createdBy,
      status: "proposed",
    });
  }

  list(input: {
    orgId: Id;
    namespaceId: Id;
    subjectId?: Id;
    from?: Date;
    to?: Date;
    cursor?: string;
    limit?: number;
  }): Promise<Page<KnowledgeEvent>> {
    return this.repo.list({
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      subjectId: input.subjectId,
      from: input.from,
      to: input.to,
      cursor: input.cursor,
      limit: clamp(input.limit),
    });
  }
}

function clamp(limit: number | undefined): number {
  if (limit === undefined) return 50;
  return Math.min(Math.max(limit, 1), 200);
}
