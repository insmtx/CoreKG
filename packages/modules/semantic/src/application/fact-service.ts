import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { AuthorizedGraphReadContext, GraphReadContextAuthority } from "@corekg/permission";
import { formatFactValue, type Fact, type FactValue } from "../domain/fact.js";
import type { Visibility } from "../domain/status.js";
import type { EntityRepository, FactConflict, FactRepository, Page } from "./ports.js";

export interface CreateFactInput {
  orgId: Id;
  namespaceId: Id;
  subjectId: Id;
  predicate: string;
  value: FactValue;
  validFrom?: Date;
  validTo?: Date | null;
  visibility?: Visibility;
  confidence?: number;
  createdBy: Id;
}

export class FactService {
  constructor(
    private readonly repo: FactRepository,
    private readonly entities: EntityRepository,
    private readonly authority: GraphReadContextAuthority,
  ) {}

  async create(input: CreateFactInput): Promise<Fact> {
    const validFrom = input.validFrom ?? new Date();
    const validTo = input.validTo ?? null;
    if (validTo !== null && validTo.getTime() <= validFrom.getTime()) {
      throw new AppError("invalid_argument", 400, "valid_to must be after valid_from");
    }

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
      subjectId: input.subjectId,
      predicate: input.predicate,
      value: input.value,
      objectValue: formatFactValue(input.value),
      validFrom,
      validTo,
      recordedAt: new Date(),
      visibility: input.visibility ?? "space",
      confidence: input.confidence ?? null,
      createdBy: input.createdBy,
      status: "proposed",
    });
  }

  async list(
    ctx: AuthorizedGraphReadContext,
    input: { subjectId?: Id; predicate?: string; asOf?: Date; cursor?: string; limit?: number },
  ): Promise<Page<Fact>> {
    const readFilter = this.authority.verify(ctx, {
      orgId: ctx?.orgId ?? 0,
      namespaceId: ctx?.namespaceId ?? 0,
    });
    return this.repo.list({
      orgId: ctx.orgId,
      namespaceId: ctx.namespaceId,
      subjectId: input.subjectId,
      predicate: input.predicate,
      asOf: input.asOf,
      cursor: input.cursor,
      limit: clamp(input.limit),
      readFilter,
      caller: ctx.caller,
    });
  }

  async conflicts(
    ctx: AuthorizedGraphReadContext,
    input: { subjectId?: Id; limit?: number },
  ): Promise<FactConflict[]> {
    const readFilter = this.authority.verify(ctx, {
      orgId: ctx?.orgId ?? 0,
      namespaceId: ctx?.namespaceId ?? 0,
    });
    return this.repo.listConflicts({
      orgId: ctx.orgId,
      namespaceId: ctx.namespaceId,
      subjectId: input.subjectId,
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
