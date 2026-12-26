import { AppError, createId, getRequestContext } from "@corekg/framework";
import type { EventEnvelope } from "@corekg/contracts";
import type { Id } from "@corekg/shared";
import type { AuthorizedGraphReadContext, GraphReadContextAuthority } from "@corekg/permission";
import {
  normalizeEntityName,
  type AliasSource,
  type Entity,
  type EntityAlias,
} from "../domain/entity.js";
import type { KnowledgeStatus, Visibility } from "../domain/status.js";
import type {
  EntityRepository,
  EntityTransactions,
  EntityWriteScope,
  OntologyPort,
  Page,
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
}

export class EntityService {
  constructor(
    private readonly repo: EntityRepository,
    private readonly ontology: OntologyPort,
    private readonly authority: GraphReadContextAuthority,
    private readonly transactions: EntityTransactions,
  ) {}

  async create(input: CreateEntityInput): Promise<Entity> {
    if (input.aliases === undefined || input.aliases.length === 0) {
      return this.createIn(this.repo, input);
    }
    return this.transactions.run(async (scope) => {
      const entity = await this.createIn(scope.entities, input);
      const changed = await this.addAliasesIn(scope, entity, input.aliases ?? [], "manual");
      if (changed) await scope.publish(this.updatedEvent(entity));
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
  }): Promise<Entity> {
    if (input.aliases === undefined) {
      return this.updateIn(this.repo, input);
    }
    return this.transactions.run(async (scope) => {
      const updated = await this.updateIn(scope.entities, input);
      const changed = await this.replaceAliasesIn(scope, updated, input.aliases ?? []);
      if (changed) await scope.publish(this.updatedEvent(updated));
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
      const { alias, created } = await this.insertAliasIn(
        scope, entity, input.alias.trim(), normalizedAlias, input.source ?? "manual",
      );
      if (created) await scope.publish(this.updatedEvent(entity));
      return alias;
    });
  }

  async removeAlias(input: {
    orgId: Id;
    namespaceId: Id;
    publicId: string;
    aliasPublicId: string;
  }): Promise<void> {
    const entity = await this.writableEntity(input.orgId, input.namespaceId, input.publicId);
    await this.transactions.run(async (scope) => {
      const alias = await scope.entities.findAliasByPublicId(input.orgId, input.aliasPublicId);
      if (alias === undefined || alias.entityId !== entity.id) {
        throw new AppError("not_found", 404, "alias not found");
      }
      const deleted = await scope.entities.deleteAlias(alias.id);
      // A racing delete already removed the row; stay idempotent, emit nothing.
      if (deleted) await scope.publish(this.updatedEvent(entity));
    });
  }

  async resolve(entityId: Id): Promise<Id> {
    return (await this.resolveEntity(entityId)).id;
  }

  private async createIn(repo: EntityRepository, input: CreateEntityInput): Promise<Entity> {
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
    if (!validation.ok) {
      throw new AppError("invalid_argument", 400, "entity failed ontology validation");
    }

    const existing = await repo.findByNaturalKey({
      namespaceId: input.namespaceId,
      classId: ref.classId,
      normalizedName,
    });
    if (existing !== undefined) {
      return this.resolveEntity(existing.id, repo);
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
    return this.resolveEntity(inserted.id, repo);
  }

  private async updateIn(
    repo: EntityRepository,
    input: {
      orgId: Id;
      namespaceId: Id;
      publicId: string;
      name?: string;
      properties?: Record<string, unknown>;
    },
  ): Promise<Entity> {
    const found = await repo.findByPublicId(input.orgId, input.publicId);
    if (found === undefined || found.namespaceId !== input.namespaceId) {
      throw new AppError("not_found", 404, "entity not found");
    }
    // Merged public ids are edited on the canonical entity (same convention as
    // `get`), so updates and alias replacement never touch a merged row.
    const existing = await this.resolveEntity(found.id, repo);
    const canonicalName = (input.name ?? existing.canonicalName).trim();
    const normalizedName = normalizeEntityName(canonicalName);
    if (normalizedName === "") {
      throw new AppError("invalid_argument", 400, "name is required");
    }
    // Edits re-resolve through the current binding and re-stamp its EOV.
    const ref = await this.ontology.resolveClass(input.namespaceId, { classId: existing.classId });
    if (ref === undefined) {
      throw new AppError("conflict", 409, "entity class is not in the bound ontology");
    }
    const properties = input.properties ?? existing.properties;
    const validation = await this.ontology.validateEntity({
      namespaceId: input.namespaceId,
      classKey: ref.classKey,
      properties,
    });
    if (!validation.ok) {
      throw new AppError("invalid_argument", 400, "entity failed ontology validation");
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
    });
    if (updated === undefined) {
      throw new AppError("not_found", 404, "entity not found");
    }
    return updated;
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

  /** Alias writes notify through the registered entity.updated schema (§6.6). */
  private updatedEvent(entity: Entity): EventEnvelope {
    return {
      event_id: createId(),
      event_type: "entity.updated",
      event_version: 1,
      aggregate_type: "entity",
      aggregate_id: String(entity.id),
      aggregate_version: entity.version,
      org_id: String(entity.orgId),
      namespace_id: String(entity.namespaceId),
      occurred_at: new Date().toISOString(),
      trace_id: getRequestContext()?.traceId ?? createId(),
      payload: { entity_id: String(entity.id) },
    };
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
