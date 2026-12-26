import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { AuthorizedGraphReadContext, GraphReadContextAuthority } from "@corekg/permission";
import type { KnowledgeEvent } from "../domain/event.js";
import type { Visibility } from "../domain/status.js";
import type { EntityRepository, EventRepository, OntologyPort, Page } from "./ports.js";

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
    private readonly ontology: OntologyPort,
    private readonly authority: GraphReadContextAuthority,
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

    // §6.3: events stamp the graph's current bound EOV; unbound fails closed.
    const eovId = await this.ontology.boundEovId(input.namespaceId);

    return this.repo.insert({
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      eventType: input.eventType,
      subjectId: input.subjectId,
      effectiveOntologyVersionId: eovId,
      occurredAt: input.occurredAt,
      properties: input.properties ?? {},
      visibility: input.visibility ?? "space",
      confidence: input.confidence ?? null,
      createdBy: input.createdBy,
      status: "proposed",
    });
  }

  async list(
    ctx: AuthorizedGraphReadContext,
    input: { subjectId?: Id; from?: Date; to?: Date; cursor?: string; limit?: number },
  ): Promise<Page<KnowledgeEvent>> {
    const readFilter = this.authority.verify(ctx, {
      orgId: ctx?.orgId ?? 0,
      namespaceId: ctx?.namespaceId ?? 0,
    });
    return this.repo.list({
      orgId: ctx.orgId,
      namespaceId: ctx.namespaceId,
      subjectId: input.subjectId,
      from: input.from,
      to: input.to,
      cursor: input.cursor,
      limit: clamp(input.limit),
      readFilter,
      caller: ctx.caller,
    });
  }
}

function clamp(limit: number | undefined): number {
  if (limit === undefined) return 50;
  return Math.min(Math.max(limit, 1), 200);
}
