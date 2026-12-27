import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { AuthorizedGraphReadContext, GraphReadContextAuthority } from "@corekg/permission";
import type { Relation } from "../domain/relation.js";
import type { KnowledgeStatus, Visibility } from "../domain/status.js";
import type {
  EntityRepository,
  OntologyPort,
  Page,
  RelationRepository,
  RelationTransactions,
} from "./ports.js";
import { relationCreatedEvent, relationDeletedEvent, relationUpdatedEvent } from "./knowledge-events.js";
import { assertNoRuleViolations } from "./ontology-validation.js";
import type { PublishRecordActorType } from "./knowledge-transactions.js";

export interface CreateRelationInput {
  orgId: Id;
  namespaceId: Id;
  subjectId: Id;
  /** Ontology relation name; resolved to an internal id when `relationTypeId` is absent. */
  relationType?: string;
  /** Internal relation type id, used by graph routes that already scoped the edge. */
  relationTypeId?: Id;
  objectId: Id;
  properties?: Record<string, unknown>;
  validFrom?: Date;
  validTo?: Date | null;
  visibility?: Visibility;
  confidence?: number;
  createdBy: Id;
  /** Manual graph edits publish immediately; extraction leaves the default. */
  status?: KnowledgeStatus;
}

export class RelationService {
  constructor(
    private readonly repo: RelationRepository,
    private readonly entities: EntityRepository,
    private readonly ontology: OntologyPort,
    private readonly authority: GraphReadContextAuthority,
    private readonly transactions: RelationTransactions,
  ) {}

  async create(input: CreateRelationInput): Promise<Relation> {
    const validFrom = input.validFrom ?? new Date();
    const validTo = input.validTo ?? null;
    if (validTo !== null && validTo.getTime() <= validFrom.getTime()) {
      throw new AppError("invalid_argument", 400, "valid_to must be after valid_from");
    }
    if (input.subjectId === input.objectId) {
      throw new AppError("invalid_argument", 400, "subject and object must differ");
    }

    const [subject, object] = await Promise.all([
      this.entities.findById(input.subjectId),
      this.entities.findById(input.objectId),
    ]);
    if (subject === undefined || object === undefined) {
      throw new AppError("not_found", 404, "entity not found");
    }
    if (subject.orgId !== input.orgId || object.orgId !== input.orgId) {
      throw new AppError("not_found", 404, "entity not found");
    }
    if (subject.namespaceId !== input.namespaceId || object.namespaceId !== input.namespaceId) {
      throw new AppError("invalid_argument", 400, "entities must share the relation's namespace");
    }

    const ref =
      input.relationTypeId === undefined && input.relationType === undefined
        ? undefined
        : await this.ontology.resolveRelationType(input.namespaceId, {
            ...(input.relationTypeId === undefined ? {} : { relationTypeId: input.relationTypeId }),
            ...(input.relationType === undefined ? {} : { name: input.relationType }),
          });
    if (ref === undefined) {
      throw new AppError("invalid_argument", 400, "unknown relation type");
    }

    const validation = await this.ontology.validateRelation({
      namespaceId: input.namespaceId,
      relationKey: ref.relationKey,
      subjectClassKey: subject.classKey,
      objectClassKey: object.classKey,
      subjectId: input.subjectId,
      objectId: input.objectId,
      validFrom,
      validTo,
    });
    assertNoRuleViolations(validation);
    if (!validation.ok) {
      throw new AppError("invalid_argument", 400, "relation failed ontology validation");
    }

    return this.transactions.run(async (scope) => {
      const relation = await scope.relations.insert({
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        subjectId: input.subjectId,
        relationTypeId: ref.relationTypeId,
        relationKey: ref.relationKey,
        effectiveOntologyVersionId: ref.eovId,
        objectId: input.objectId,
        properties: input.properties ?? {},
        validFrom,
        validTo,
        visibility: input.visibility ?? "space",
        confidence: input.confidence ?? null,
        createdBy: input.createdBy,
        status: input.status ?? "proposed",
      });
      await scope.publish(relationCreatedEvent(relation));
      return relation;
    });
  }

  /** Unfiltered subject lookup for write paths; read routes must use ctx reads. */
  async getForWrite(orgId: Id, publicId: string): Promise<Relation> {
    const relation = await this.repo.findByPublicId(orgId, publicId);
    if (relation === undefined) {
      throw new AppError("not_found", 404, "relation not found");
    }
    return relation;
  }

  async update(input: {
    orgId: Id;
    namespaceId: Id;
    publicId: string;
    relationTypeId?: Id;
    properties?: Record<string, unknown>;
    validFrom?: Date;
    validTo?: Date | null;
    visibility?: Visibility;
    updatedBy?: Id;
    actorType?: PublishRecordActorType;
  }): Promise<Relation> {
    const existing = await this.repo.findByPublicId(input.orgId, input.publicId);
    if (existing === undefined || existing.namespaceId !== input.namespaceId) {
      throw new AppError("not_found", 404, "relation not found");
    }
    const ref = await this.ontology.resolveRelationType(input.namespaceId, {
      relationTypeId: input.relationTypeId ?? existing.relationTypeId,
    });
    if (ref === undefined) {
      throw new AppError("conflict", 409, "relation type is not in the bound ontology");
    }
    const validFrom = input.validFrom ?? existing.validFrom;
    const validTo = input.validTo === undefined ? existing.validTo : input.validTo;
    if (validTo !== null && validTo.getTime() <= validFrom.getTime()) {
      throw new AppError("invalid_argument", 400, "valid_to must be after valid_from");
    }
    const [subject, object] = await Promise.all([
      this.entities.findById(existing.subjectId),
      this.entities.findById(existing.objectId),
    ]);
    if (subject === undefined || object === undefined) {
      throw new AppError("not_found", 404, "entity not found");
    }
    const validation = await this.ontology.validateRelation({
      namespaceId: input.namespaceId,
      relationKey: ref.relationKey,
      subjectClassKey: subject.classKey,
      objectClassKey: object.classKey,
      subjectId: existing.subjectId,
      objectId: existing.objectId,
      validFrom,
      validTo,
      excludeRelationId: existing.id,
    });
    assertNoRuleViolations(validation, existing.publicId);
    if (!validation.ok) {
      throw new AppError("invalid_argument", 400, "relation failed ontology validation");
    }
    return this.transactions.run(async (scope) => {
      const before = await scope.snapshots.relation(input.orgId, existing.id);
      const updated = await scope.relations.update({
        id: existing.id,
        relationTypeId: ref.relationTypeId,
        relationKey: ref.relationKey,
        effectiveOntologyVersionId: ref.eovId,
        properties: input.properties ?? existing.properties,
        validFrom,
        validTo,
        ...(input.visibility === undefined ? {} : { visibility: input.visibility }),
      });
      if (updated === undefined) {
        throw new AppError("not_found", 404, "relation not found");
      }
      const after = await scope.snapshots.relation(input.orgId, updated.id);
      await scope.publishRecord({
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        targetType: "relation",
        targetId: updated.id,
        targetPublicId: updated.publicId,
        version: updated.version,
        action: "update",
        publishedBy: input.updatedBy ?? null,
        reason: "",
        snapshotBefore: before,
        snapshotAfter: after,
        actorType: input.actorType,
      });
      await scope.publish(relationUpdatedEvent(updated));
      return updated;
    });
  }

  /**
   * Soft delete for bulk operations (Task 3.1): deprecated status + version
   * bump with a deprecate publish record; idempotent on already-deprecated rows.
   */
  async deprecate(input: {
    orgId: Id;
    namespaceId: Id;
    publicId: string;
    updatedBy: Id;
    actorType?: PublishRecordActorType;
    reason?: string;
  }): Promise<Relation> {
    return this.transactions.run(async (scope) => {
      const relation = await scope.relations.lockByPublicId(input.orgId, input.publicId);
      if (relation === undefined || relation.namespaceId !== input.namespaceId) {
        throw new AppError("not_found", 404, "relation not found");
      }
      if (relation.status === "deprecated") return relation;
      const before = await scope.snapshots.relation(input.orgId, relation.id);
      const updated = await scope.relations.setStatus({
        id: relation.id,
        status: "deprecated",
        recordedAt: new Date(),
        updatedBy: input.updatedBy,
      });
      if (updated === undefined) {
        throw new AppError("not_found", 404, "relation not found");
      }
      const after = await scope.snapshots.relation(input.orgId, updated.id);
      await scope.publishRecord({
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        targetType: "relation",
        targetId: updated.id,
        targetPublicId: updated.publicId,
        version: updated.version,
        action: "deprecate",
        publishedBy: input.updatedBy,
        reason: input.reason ?? "",
        snapshotBefore: before,
        snapshotAfter: after,
        actorType: input.actorType,
      });
      await scope.publish(relationUpdatedEvent(updated));
      return updated;
    });
  }

  /** Hard delete (Task 2.5): delete record + evidence cleanup + relation.deleted. */
  async delete(input: {
    orgId: Id;
    namespaceId: Id;
    publicId: string;
    actorId: Id;
    actorType?: PublishRecordActorType;
    reason?: string;
  }): Promise<void> {
    await this.transactions.run(async (scope) => {
      const relation = await scope.relations.lockByPublicId(input.orgId, input.publicId);
      if (relation === undefined || relation.namespaceId !== input.namespaceId) {
        throw new AppError("not_found", 404, "relation not found");
      }
      const before = await scope.snapshots.relation(input.orgId, relation.id);
      await scope.publishRecord({
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        targetType: "relation",
        targetId: relation.id,
        targetPublicId: relation.publicId,
        version: relation.version,
        action: "delete",
        publishedBy: input.actorId,
        reason: input.reason ?? "",
        snapshotBefore: before,
        snapshotAfter: null,
        actorType: input.actorType,
      });
      await scope.deleteEvidenceLinks("relation", relation.id);
      await scope.relations.delete(relation.id);
      await scope.publish(relationDeletedEvent(relation));
    });
  }

  async list(
    ctx: AuthorizedGraphReadContext,
    input: { subjectId?: Id; asOf?: Date; cursor?: string; limit?: number },
  ): Promise<Page<Relation>> {
    const readFilter = this.authority.verify(ctx, {
      orgId: ctx?.orgId ?? 0,
      namespaceId: ctx?.namespaceId ?? 0,
    });
    return this.repo.list({
      orgId: ctx.orgId,
      namespaceId: ctx.namespaceId,
      subjectId: input.subjectId,
      asOf: input.asOf,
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
