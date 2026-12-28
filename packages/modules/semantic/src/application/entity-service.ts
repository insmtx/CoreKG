import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { AuthorizedGraphReadContext, GraphReadContextAuthority } from "@corekg/permission";
import {
  normalizeEntityName,
  type AliasSource,
  type Entity,
  type EntityAlias,
} from "../domain/entity.js";
import type { KnowledgeStatus, Visibility } from "../domain/status.js";
import { entityCreatedEvent, entityDeletedEvent, entityUpdatedEvent } from "./knowledge-events.js";
import { assertNoRuleViolations } from "./ontology-validation.js";
import type { EntitySnapshot } from "./graph-object-snapshot.js";
import type { PublishRecordActorType } from "./knowledge-transactions.js";
import type {
  ClassRef,
  EntityRepository,
  EntityTransactions,
  EntityWriteScope,
  FactRepository,
  OntologyPort,
  Page,
  RelationRepository,
  ValidationResult,
} from "./ports.js";

export interface CreateEntityInput {
  orgId: Id;
  namespaceId: Id;
  /** Ontology class name; resolved to an internal id when `classId` is absent. */
  class?: string;
  /** Internal class id, used by graph routes that already scoped the tag. */
  classId?: Id;
  name: string;
  properties?: Record<string, unknown>;
  visibility?: Visibility;
  confidence?: number;
  createdBy: Id;
  /** Manual graph edits publish immediately; extraction leaves the default. */
  status?: KnowledgeStatus;
  /** Created with the entity in one transaction; conflicts roll everything back. */
  aliases?: string[];
}

export interface AddAliasInput {
  orgId: Id;
  namespaceId: Id;
  publicId: string;
  alias: string;
  source?: AliasSource;
  updatedBy?: Id;
  actorType?: PublishRecordActorType;
}

/** One object a class change would break; reasons are human-readable (Task 3.1). */
export interface ClassChangeAffected {
  targetType: "entity" | "relation" | "fact";
  publicId: string;
  reasons: string[];
}

export class EntityService {
  constructor(
    private readonly repo: EntityRepository,
    private readonly ontology: OntologyPort,
    private readonly authority: GraphReadContextAuthority,
    private readonly transactions: EntityTransactions,
    /** Write-side lookups for the class-change compatibility precheck. */
    private readonly classPrecheck?: { relations: RelationRepository; facts: FactRepository },
  ) {}

  async create(input: CreateEntityInput): Promise<Entity> {
    return this.transactions.run(async (scope) => {
      const { entity, created } = await this.createIn(scope.entities, input);
      const changed =
        input.aliases === undefined || input.aliases.length === 0
          ? false
          : await this.addAliasesIn(scope, entity, input.aliases, "manual");
      // A natural-key dedupe hit is not a creation; new aliases on the existing
      // entity still notify readers (their content hash changed).
      if (created) await scope.publish(entityCreatedEvent(entity));
      else if (changed) await scope.publish(entityUpdatedEvent(entity));
      return entity;
    });
  }

  async update(input: {
    orgId: Id;
    namespaceId: Id;
    publicId: string;
    name?: string;
    properties?: Record<string, unknown>;
    /** Desired full alias set; survivors keep their public ids and source. */
    aliases?: string[];
    /** Target class display name or logical key; changes run a compatibility precheck. */
    class?: string;
    visibility?: Visibility;
    updatedBy?: Id;
    actorType?: PublishRecordActorType;
  }): Promise<Entity> {
    return this.transactions.run(async (scope) => {
      const { updated, before } = await this.updateIn(scope, input);
      if (input.aliases !== undefined) {
        await this.replaceAliasesIn(scope, updated, input.aliases);
      }
      const after = await scope.snapshots.entity(input.orgId, updated.id);
      await scope.publishRecord({
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        targetType: "entity",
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
      // The row rewrite bumps the version even when aliases are unchanged.
      await scope.publish(entityUpdatedEvent(updated));
      return updated;
    });
  }

  /** Unfiltered subject lookup for write paths; read routes must use `getForRead`. */
  async get(orgId: Id, publicId: string): Promise<Entity> {
    const entity = await this.repo.findByPublicId(orgId, publicId);
    if (entity === undefined) {
      throw new AppError("not_found", 404, "entity not found");
    }
    return this.resolveEntity(entity.id);
  }

  /** Read-route subject resolution: fail-closed on a forged/stale context. */
  async getForRead(ctx: AuthorizedGraphReadContext, publicId: string): Promise<Entity> {
    const readScope = {
      namespaceId: ctx?.namespaceId ?? 0,
      readFilter: this.authority.verify(ctx, {
        orgId: ctx?.orgId ?? 0,
        namespaceId: ctx?.namespaceId ?? 0,
      }),
      caller: ctx.caller,
    };
    const entity = await this.repo.findByPublicId(ctx.orgId, publicId, readScope);
    if (entity === undefined) {
      throw new AppError("not_found", 404, "entity not found");
    }
    const resolved = await this.resolveEntity(entity.id);
    // A merge redirect must not carry the reader into an unreadable target.
    if (resolved.id !== entity.id) {
      const target = await this.repo.findByPublicId(ctx.orgId, resolved.publicId, readScope);
      if (target === undefined) {
        throw new AppError("not_found", 404, "entity not found");
      }
      return target;
    }
    return resolved;
  }

  async list(
    ctx: AuthorizedGraphReadContext,
    input: { q?: string; cursor?: string; limit?: number },
  ): Promise<Page<Entity>> {
    const readFilter = this.authority.verify(ctx, {
      orgId: ctx?.orgId ?? 0,
      namespaceId: ctx?.namespaceId ?? 0,
    });
    return this.repo.list({
      orgId: ctx.orgId,
      namespaceId: ctx.namespaceId,
      q: input.q,
      cursor: input.cursor,
      limit: clampLimit(input.limit),
      readFilter,
      caller: ctx.caller,
    });
  }

  /** Aliases of the readable entity; a merged public id resolves to the canonical. */
  async listAliases(ctx: AuthorizedGraphReadContext, publicId: string): Promise<EntityAlias[]> {
    const entity = await this.getForRead(ctx, publicId);
    return this.repo.listAliases(entity.id);
  }

  /**
   * Merged public ids resolve to the canonical entity (same convention as
   * `get`), so aliases are never attached to rows queries ignore. Re-adding a
   * normalized alias the entity already holds is an idempotent no-op.
   */
  async addAlias(input: AddAliasInput): Promise<EntityAlias> {
    const entity = await this.writableEntity(input.orgId, input.namespaceId, input.publicId);
    const normalizedAlias = normalizeEntityName(input.alias);
    if (normalizedAlias === "") {
      throw new AppError("invalid_argument", 400, "alias is required");
    }
    return this.transactions.run(async (scope) => {
      const before = await scope.snapshots.entity(input.orgId, entity.id);
      const { alias, created } = await this.insertAliasIn(
        scope, entity, input.alias.trim(), normalizedAlias, input.source ?? "manual",
      );
      if (created) {
        const after = await scope.snapshots.entity(input.orgId, entity.id);
        await this.recordAliasChange(scope, entity, input.updatedBy, input.actorType, before, after);
        await scope.publish(entityUpdatedEvent(entity));
      }
      return alias;
    });
  }

  async removeAlias(input: {
    orgId: Id;
    namespaceId: Id;
    publicId: string;
    aliasPublicId: string;
    updatedBy?: Id;
    actorType?: PublishRecordActorType;
  }): Promise<void> {
    const entity = await this.writableEntity(input.orgId, input.namespaceId, input.publicId);
    await this.transactions.run(async (scope) => {
      const alias = await scope.entities.findAliasByPublicId(input.orgId, input.aliasPublicId);
      if (alias === undefined || alias.entityId !== entity.id) {
        throw new AppError("not_found", 404, "alias not found");
      }
      const before = await scope.snapshots.entity(input.orgId, entity.id);
      const deleted = await scope.entities.deleteAlias(alias.id);
      // A racing delete already removed the row; stay idempotent, emit nothing.
      if (deleted) {
        const after = await scope.snapshots.entity(input.orgId, entity.id);
        await this.recordAliasChange(scope, entity, input.updatedBy, input.actorType, before, after);
        await scope.publish(entityUpdatedEvent(entity));
      }
    });
  }

  /** Alias add/remove is an `update` processing record on the parent entity. */
  private async recordAliasChange(
    scope: EntityWriteScope,
    entity: Entity,
    updatedBy: Id | undefined,
    actorType: PublishRecordActorType | undefined,
    before: EntitySnapshot | null,
    after: EntitySnapshot | null,
  ): Promise<void> {
    await scope.publishRecord({
      orgId: entity.orgId,
      namespaceId: entity.namespaceId,
      targetType: "entity",
      targetId: entity.id,
      targetPublicId: entity.publicId,
      version: entity.version,
      action: "update",
      publishedBy: updatedBy ?? null,
      reason: "",
      snapshotBefore: before,
      snapshotAfter: after,
      actorType,
    });
  }

  async resolve(entityId: Id): Promise<Id> {
    return (await this.resolveEntity(entityId)).id;
  }

  /**
   * Hard delete (Task 2.5). Blocked with a reference summary while any relation,
   * fact, event, merge redirect or resolution/merge/split audit row still points
   * at the row; otherwise aliases + evidence links + the row are removed and a
   * `delete` record + entity.deleted emitted.
   */
  async delete(input: {
    orgId: Id;
    namespaceId: Id;
    publicId: string;
    actorId: Id;
    actorType?: PublishRecordActorType;
    reason?: string;
  }): Promise<void> {
    await this.transactions.run(async (scope) => {
      const entity = await scope.entities.lockByPublicId(input.orgId, input.publicId);
      if (entity === undefined || entity.namespaceId !== input.namespaceId) {
        throw new AppError("not_found", 404, "entity not found");
      }
      const refs = await scope.entities.countReferences(entity.id);
      if (
        refs.relations + refs.facts + refs.events + refs.mergedInto +
        refs.resolutionCandidates + refs.merges + refs.splits > 0
      ) {
        throw new AppError("object_in_use", 409, "entity is still referenced", {
          relations: refs.relations,
          facts: refs.facts,
          events: refs.events,
          merged_into: refs.mergedInto,
          resolution_candidates: refs.resolutionCandidates,
          entity_merges: refs.merges,
          entity_splits: refs.splits,
        });
      }
      const before = await scope.snapshots.entity(input.orgId, entity.id);
      // Written before the row is removed so the bound EOV resolves from it.
      await scope.publishRecord({
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        targetType: "entity",
        targetId: entity.id,
        targetPublicId: entity.publicId,
        version: entity.version,
        action: "delete",
        publishedBy: input.actorId,
        reason: input.reason ?? "",
        snapshotBefore: before,
        snapshotAfter: null,
        actorType: input.actorType,
      });
      await scope.deleteEvidenceLinks("entity", entity.id);
      await scope.entities.delete(entity.id);
      await scope.publish(entityDeletedEvent(entity));
    });
  }

  private async createIn(
    repo: EntityRepository,
    input: CreateEntityInput,
  ): Promise<{ entity: Entity; created: boolean }> {
    const ref =
      input.classId === undefined && input.class === undefined
        ? undefined
        : await this.ontology.resolveClass(input.namespaceId, {
            ...(input.classId === undefined ? {} : { classId: input.classId }),
            ...(input.class === undefined ? {} : { name: input.class }),
          });
    if (ref === undefined) {
      throw new AppError("invalid_argument", 400, "unknown class");
    }
    const normalizedName = normalizeEntityName(input.name);
    if (normalizedName === "") {
      throw new AppError("invalid_argument", 400, "name is required");
    }
    const properties = input.properties ?? {};
    const validation = await this.ontology.validateEntity({
      namespaceId: input.namespaceId,
      classKey: ref.classKey,
      properties,
    });
    assertNoRuleViolations(validation);
    if (!validation.ok) {
      throw new AppError("invalid_argument", 400, "entity failed ontology validation");
    }

    const existing = await repo.findByNaturalKey({
      namespaceId: input.namespaceId,
      classId: ref.classId,
      normalizedName,
    });
    if (existing !== undefined) {
      return { entity: await this.resolveEntity(existing.id, repo), created: false };
    }

    const inserted = await repo.insert({
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      classId: ref.classId,
      classKey: ref.classKey,
      effectiveOntologyVersionId: ref.eovId,
      canonicalName: input.name.trim(),
      normalizedName,
      properties,
      visibility: input.visibility ?? "space",
      confidence: input.confidence ?? null,
      createdBy: input.createdBy,
      status: input.status ?? "proposed",
    });
    return { entity: await this.resolveEntity(inserted.id, repo), created: true };
  }

  private async updateIn(
    scope: EntityWriteScope,
    input: {
      orgId: Id;
      namespaceId: Id;
      publicId: string;
      name?: string;
      properties?: Record<string, unknown>;
      class?: string;
      visibility?: Visibility;
    },
  ): Promise<{ updated: Entity; before: EntitySnapshot | null }> {
    const repo = scope.entities;
    const found = await repo.findByPublicId(input.orgId, input.publicId);
    if (found === undefined || found.namespaceId !== input.namespaceId) {
      throw new AppError("not_found", 404, "entity not found");
    }
    // Merged public ids are edited on the canonical entity (same convention as
    // `get`), so updates and alias replacement never touch a merged row.
    const existing = await this.resolveEntity(found.id, repo);
    const before = await scope.snapshots.entity(input.orgId, existing.id);
    const canonicalName = (input.name ?? existing.canonicalName).trim();
    const normalizedName = normalizeEntityName(canonicalName);
    if (normalizedName === "") {
      throw new AppError("invalid_argument", 400, "name is required");
    }
    const properties = input.properties ?? existing.properties;
    // Edits re-resolve through the current binding and re-stamp its EOV; a
    // class change additionally prechecks every object the new class breaks.
    let ref: ClassRef;
    let classChanged = false;
    if (input.class !== undefined) {
      const target = await this.ontology.resolveClass(input.namespaceId, { name: input.class });
      if (target === undefined) {
        throw new AppError("invalid_argument", 400, "unknown class");
      }
      classChanged = target.classKey !== existing.classKey;
      if (classChanged) {
        const affected = await this.classChangeAffected(existing, target, properties);
        if (affected.length > 0) {
          throw new AppError("class_change_blocked", 409, "class change breaks existing knowledge", {
            affected: affected.map((item) => ({
              target_type: item.targetType,
              public_id: item.publicId,
              reasons: item.reasons,
            })),
          });
        }
      }
      ref = target;
    } else {
      const resolved = await this.ontology.resolveClass(input.namespaceId, { classId: existing.classId });
      if (resolved === undefined) {
        throw new AppError("conflict", 409, "entity class is not in the bound ontology");
      }
      ref = resolved;
    }
    if (!classChanged) {
      // Same-class edits keep the existing validation behavior (422 rules etc.);
      // class changes already aggregated every error in the precheck above.
      const validation = await this.ontology.validateEntity({
        namespaceId: input.namespaceId,
        classKey: ref.classKey,
        properties,
        entityId: existing.id,
      });
      assertNoRuleViolations(validation, existing.publicId);
      if (!validation.ok) {
        throw new AppError("invalid_argument", 400, "entity failed ontology validation");
      }
    }
    const conflict = await repo.findByNaturalKey({
      namespaceId: existing.namespaceId,
      classId: ref.classId,
      normalizedName,
    });
    if (conflict !== undefined && conflict.id !== existing.id) {
      throw new AppError("conflict", 409, "entity name already exists");
    }
    const updated = await repo.update({
      id: existing.id,
      classId: ref.classId,
      classKey: ref.classKey,
      effectiveOntologyVersionId: ref.eovId,
      canonicalName,
      normalizedName,
      properties,
      ...(input.visibility === undefined ? {} : { visibility: input.visibility }),
    });
    if (updated === undefined) {
      throw new AppError("not_found", 404, "entity not found");
    }
    return { updated, before };
  }

  /**
   * Dry-run of the class-change guards for bulk preview (Task 3.1): raw
   * write-side lookup, no merge redirect, no writes. Undefined = executable.
   */
  async checkClassChange(input: {
    orgId: Id;
    namespaceId: Id;
    publicId: string;
    class: string;
  }): Promise<{ code: string; message: string; affected: ClassChangeAffected[] } | undefined> {
    const found = await this.repo.findByPublicId(input.orgId, input.publicId);
    if (found === undefined || found.namespaceId !== input.namespaceId) {
      return { code: "not_found", message: "entity not found", affected: [] };
    }
    if (found.mergedInto !== null) {
      return { code: "conflict_state", message: "entity is merged", affected: [] };
    }
    const target = await this.ontology.resolveClass(input.namespaceId, { name: input.class });
    if (target === undefined) {
      return { code: "invalid_argument", message: "unknown class", affected: [] };
    }
    if (target.classKey !== found.classKey) {
      const affected = await this.classChangeAffected(found, target, found.properties);
      if (affected.length > 0) {
        return { code: "class_change_blocked", message: "class change breaks existing knowledge", affected };
      }
    }
    const conflict = await this.repo.findByNaturalKey({
      namespaceId: found.namespaceId,
      classId: target.classId,
      normalizedName: found.normalizedName,
    });
    if (conflict !== undefined && conflict.id !== found.id) {
      return { code: "conflict", message: "entity name already exists", affected: [] };
    }
    return undefined;
  }

  /**
   * Class-change compatibility precheck under the bound EOV (Task 3.1): the
   * entity itself, every live touching relation with the new classKey
   * substituted, and every live published fact of the entity. All structural
   * and rule errors aggregate; nothing is written here.
   */
  private async classChangeAffected(
    existing: Entity,
    target: ClassRef,
    properties: Record<string, unknown>,
  ): Promise<ClassChangeAffected[]> {
    if (this.classPrecheck === undefined) {
      throw new AppError("internal_error", 500, "class change precheck is not configured");
    }
    const affected: ClassChangeAffected[] = [];
    const reasonsOf = (result: ValidationResult): string[] =>
      result.errors.map((error) => error.message ?? `${error.code} (${error.field})`);
    const entityValidation = await this.ontology.validateEntity({
      namespaceId: existing.namespaceId,
      classKey: target.classKey,
      properties,
      entityId: existing.id,
    });
    if (!entityValidation.ok) {
      affected.push({ targetType: "entity", publicId: existing.publicId, reasons: reasonsOf(entityValidation) });
    }
    const relations = await this.classPrecheck.relations.listTouching({
      namespaceId: existing.namespaceId,
      entityId: existing.id,
    });
    for (const relation of relations) {
      const type = await this.ontology.resolveRelationType(existing.namespaceId, {
        relationTypeId: relation.relationTypeId,
      });
      if (type === undefined) {
        affected.push({
          targetType: "relation",
          publicId: relation.publicId,
          reasons: ["relation type is not in the bound ontology"],
        });
        continue;
      }
      const validation = await this.ontology.validateRelation({
        namespaceId: existing.namespaceId,
        relationKey: type.relationKey,
        subjectClassKey: relation.subjectId === existing.id ? target.classKey : (await this.classKeyOf(relation.subjectId)),
        objectClassKey: relation.objectId === existing.id ? target.classKey : (await this.classKeyOf(relation.objectId)),
        subjectId: relation.subjectId,
        objectId: relation.objectId,
        validFrom: relation.validFrom,
        validTo: relation.validTo,
        excludeRelationId: relation.id,
      });
      if (!validation.ok) {
        affected.push({ targetType: "relation", publicId: relation.publicId, reasons: reasonsOf(validation) });
      }
    }
    const facts = await this.classPrecheck.facts.listBySubject({
      namespaceId: existing.namespaceId,
      subjectId: existing.id,
    });
    for (const fact of facts) {
      const validation = await this.ontology.validateFact({
        namespaceId: existing.namespaceId,
        subjectClassKey: target.classKey,
        predicate: fact.predicate,
        value: fact.value,
        subjectId: existing.id,
        validFrom: fact.validFrom,
        validTo: fact.validTo,
        excludeFactId: fact.id,
      });
      if (!validation.ok) {
        affected.push({ targetType: "fact", publicId: fact.publicId, reasons: reasonsOf(validation) });
      }
    }
    return affected;
  }

  /** Other endpoint's current classKey for the substituted-endpoint precheck. */
  private async classKeyOf(entityId: Id): Promise<string | null> {
    const endpoint = await this.repo.findById(entityId);
    return endpoint?.classKey ?? null;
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
  }): Promise<Entity> {
    return this.transactions.run(async (scope) => {
      const entity = await scope.entities.lockByPublicId(input.orgId, input.publicId);
      if (entity === undefined || entity.namespaceId !== input.namespaceId) {
        throw new AppError("not_found", 404, "entity not found");
      }
      if (entity.mergedInto !== null) {
        throw new AppError("conflict_state", 409, "merged entity cannot be deprecated");
      }
      if (entity.status === "deprecated") return entity;
      const before = await scope.snapshots.entity(input.orgId, entity.id);
      const updated = await scope.entities.setStatus({
        id: entity.id,
        status: "deprecated",
        recordedAt: new Date(),
        updatedBy: input.updatedBy,
      });
      if (updated === undefined) {
        throw new AppError("not_found", 404, "entity not found");
      }
      const after = await scope.snapshots.entity(input.orgId, updated.id);
      await scope.publishRecord({
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        targetType: "entity",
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
      await scope.publish(entityUpdatedEvent(updated));
      return updated;
    });
  }

  /** Write-path subject: org/namespace-scoped, merge chain resolved to the canonical. */
  private async writableEntity(orgId: Id, namespaceId: Id, publicId: string): Promise<Entity> {
    const existing = await this.repo.findByPublicId(orgId, publicId);
    if (existing === undefined || existing.namespaceId !== namespaceId) {
      throw new AppError("not_found", 404, "entity not found");
    }
    return this.resolveEntity(existing.id);
  }

  /** Adds missing aliases; returns whether anything was written. */
  private async addAliasesIn(
    scope: EntityWriteScope,
    entity: Entity,
    aliases: string[],
    source: AliasSource,
  ): Promise<boolean> {
    const current = await scope.entities.listAliases(entity.id);
    let changed = false;
    for (const raw of aliases) {
      const normalizedAlias = normalizeEntityName(raw);
      if (normalizedAlias === "") {
        throw new AppError("invalid_argument", 400, "alias is required");
      }
      if (current.some((a) => a.normalizedAlias === normalizedAlias)) continue;
      const { alias, created } = await this.insertAliasIn(scope, entity, raw.trim(), normalizedAlias, source);
      if (created) {
        current.push(alias);
        changed = true;
      }
    }
    return changed;
  }

  /**
   * Insert the alias or resolve its occupant. When the occupant vanishes
   * between insert and lookup (racing delete), retry the insert once; the
   * requested alias is always satisfied or the write fails loudly.
   */
  private async insertAliasIn(
    scope: EntityWriteScope,
    entity: Entity,
    alias: string,
    normalizedAlias: string,
    source: AliasSource,
  ): Promise<{ alias: EntityAlias; created: boolean }> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const inserted = await scope.entities.insertAlias({
        orgId: entity.orgId,
        namespaceId: entity.namespaceId,
        entityId: entity.id,
        alias,
        normalizedAlias,
        source,
      });
      if (inserted !== undefined) return { alias: inserted, created: true };
      const existing = await scope.entities.findAliasByNormalized(entity.namespaceId, normalizedAlias);
      if (existing !== undefined) {
        if (existing.entityId === entity.id) return { alias: existing, created: false };
        throw await this.aliasConflict(scope, existing);
      }
    }
    throw new AppError("internal_error", 500, "alias conflict vanished");
  }

  /** PATCH aliases[] is the desired full set; missing survivors are deleted. */
  private async replaceAliasesIn(
    scope: EntityWriteScope,
    entity: Entity,
    aliases: string[],
  ): Promise<boolean> {
    const desired = new Map<string, string>();
    for (const raw of aliases) {
      const normalizedAlias = normalizeEntityName(raw);
      if (normalizedAlias === "") {
        throw new AppError("invalid_argument", 400, "alias is required");
      }
      if (!desired.has(normalizedAlias)) desired.set(normalizedAlias, raw);
    }
    const current = await scope.entities.listAliases(entity.id);
    let changed = false;
    for (const alias of current) {
      if (!desired.has(alias.normalizedAlias)) {
        await scope.entities.deleteAlias(alias.id);
        changed = true;
      }
    }
    const added = await this.addAliasesIn(scope, entity, [...desired.values()], "manual");
    return changed || added;
  }

  private async aliasConflict(scope: EntityWriteScope, alias: EntityAlias): Promise<AppError> {
    const occupant = await scope.entities.findById(alias.entityId);
    if (occupant === undefined) {
      throw new AppError("internal_error", 500, "alias occupant is missing");
    }
    return new AppError("alias_conflict", 409, "alias is already used by another entity", {
      occupant_public_id: occupant.publicId,
      alias_public_id: alias.publicId,
    });
  }

  private async resolveEntity(entityId: Id, repo: EntityRepository = this.repo): Promise<Entity> {
    let current = await repo.findById(entityId);
    if (current === undefined) {
      throw new AppError("not_found", 404, "entity not found");
    }
    const visited = new Set<Id>();
    let hops = 0;
    while (current.mergedInto !== null) {
      if (visited.has(current.id) || hops >= 5) {
        throw new AppError("conflict", 409, "merge cycle");
      }
      visited.add(current.id);
      const next = await repo.findById(current.mergedInto);
      if (next === undefined) {
        throw new AppError("conflict", 409, "dangling merge");
      }
      current = next;
      hops += 1;
    }
    return current;
  }
}

export function clampLimit(limit: number | undefined): number {
  if (limit === undefined) return 50;
  return Math.min(Math.max(limit, 1), 200);
}
