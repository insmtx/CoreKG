import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import { formatFactValue, type Fact, type FactValue } from "../domain/fact.js";
import type { Visibility } from "../domain/status.js";
import type { EntityRepository, FactRepository, OntologyPort, Page } from "./ports.js";

export interface CreateFactInput {
  orgId: Id;
  spaceId: Id;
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
      subject.spaceId !== input.spaceId
    ) {
      throw new AppError("not_found", 404, "entity not found");
    }

    const validation = await this.ontology.validateFact({
      orgId: input.orgId,
      subjectClassId: subject.classId,
      predicate: input.predicate,
      value: input.value,
    });
    if (!validation.ok) {
      throw new AppError("invalid_argument", 400, "fact failed ontology validation");
    }

    return this.repo.insert({
      orgId: input.orgId,
      spaceId: input.spaceId,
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

  list(input: {
    orgId: Id;
    spaceId: Id;
    subjectId?: Id;
    predicate?: string;
    asOf?: Date;
    cursor?: string;
    limit?: number;
  }): Promise<Page<Fact>> {
    return this.repo.list({
      orgId: input.orgId,
      spaceId: input.spaceId,
      subjectId: input.subjectId,
      predicate: input.predicate,
      asOf: input.asOf,
      cursor: input.cursor,
      limit: clamp(input.limit),
    });
  }
}

function clamp(limit: number | undefined): number {
  if (limit === undefined) return 50;
  return Math.min(Math.max(limit, 1), 200);
}
