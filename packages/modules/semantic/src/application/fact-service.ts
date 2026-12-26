import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { AuthorizedGraphReadContext, GraphReadContextAuthority } from "@corekg/permission";
import { formatFactValue, type Fact, type FactValue } from "../domain/fact.js";
import type { Visibility } from "../domain/status.js";
import type { EntityRepository, FactConflict, FactRepository, OntologyPort, Page } from "./ports.js";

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
    private readonly ontology: OntologyPort,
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

    // §6.3: the predicate must resolve to a property of the subject's class in
    // the bound EOV, and the value must match its type; both fail closed.
    // Legacy rows without a stamped key re-resolve their class through the EOV.
    const classKey =
      subject.classKey ??
      (await this.ontology.resolveClass(input.namespaceId, { classId: subject.classId }))?.classKey;
    if (classKey === undefined) {
      throw new AppError("unknown_predicate", 422, "subject class does not resolve in the bound ontology");
    }
    const property = await this.ontology.resolveFactProperty(
      input.namespaceId,
      classKey,
      input.predicate,
    );
    if (property === undefined) {
      throw new AppError("unknown_predicate", 422, "predicate does not resolve in the bound ontology");
    }
    const validation = await this.ontology.validateFact({
      namespaceId: input.namespaceId,
      subjectClassKey: classKey,
      predicate: input.predicate,
      value: input.value,
    });
    if (!validation.ok) {
      const error = validation.errors[0]!;
      throw new AppError(
        error.code === "type_mismatch" ? "type_mismatch" : "unknown_predicate",
        422,
        `fact rejected: ${error.code} on ${error.field}`,
      );
    }

    return this.repo.insert({
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      subjectId: input.subjectId,
      predicate: input.predicate,
      effectiveOntologyVersionId: property.eovId,
      propertyKey: property.propertyKey,
      propertyId: property.propertyId,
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
