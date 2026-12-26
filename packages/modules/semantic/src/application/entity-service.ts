import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { AuthorizedGraphReadContext, GraphReadContextAuthority } from "@corekg/permission";
import { normalizeEntityName, type Entity } from "../domain/entity.js";
import type { KnowledgeStatus, Visibility } from "../domain/status.js";
import type { EntityRepository, OntologyPort, Page } from "./ports.js";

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
}

export class EntityService {
  constructor(
    private readonly repo: EntityRepository,
    private readonly ontology: OntologyPort,
    private readonly authority: GraphReadContextAuthority,
  ) {}

  async create(input: CreateEntityInput): Promise<Entity> {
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

    const existing = await this.repo.findByNaturalKey({
      namespaceId: input.namespaceId,
      classId: ref.classId,
      normalizedName,
    });
    if (existing !== undefined) {
      return this.resolveEntity(existing.id);
    }

    const inserted = await this.repo.insert({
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
    return this.resolveEntity(inserted.id);
  }

  async update(input: {
    orgId: Id;
    namespaceId: Id;
    publicId: string;
    name?: string;
    properties?: Record<string, unknown>;
  }): Promise<Entity> {
    const existing = await this.repo.findByPublicId(input.orgId, input.publicId);
    if (existing === undefined || existing.namespaceId !== input.namespaceId) {
      throw new AppError("not_found", 404, "entity not found");
    }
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
    const conflict = await this.repo.findByNaturalKey({
      namespaceId: existing.namespaceId,
      classId: ref.classId,
      normalizedName,
    });
    if (conflict !== undefined && conflict.id !== existing.id) {
      throw new AppError("conflict", 409, "entity name already exists");
    }
    const updated = await this.repo.update({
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

  async resolve(entityId: Id): Promise<Id> {
    return (await this.resolveEntity(entityId)).id;
  }

  private async resolveEntity(entityId: Id): Promise<Entity> {
    let current = await this.repo.findById(entityId);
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
      const next = await this.repo.findById(current.mergedInto);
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
