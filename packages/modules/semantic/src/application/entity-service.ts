import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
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
  ) {}

  async create(input: CreateEntityInput): Promise<Entity> {
    const classId =
      input.classId ??
      (input.class === undefined
        ? undefined
        : await this.ontology.resolveClass(input.orgId, input.class));
    if (classId === undefined) {
      throw new AppError("invalid_argument", 400, "unknown class");
    }
    const normalizedName = normalizeEntityName(input.name);
    if (normalizedName === "") {
      throw new AppError("invalid_argument", 400, "name is required");
    }

    const existing = await this.repo.findByNaturalKey({
      namespaceId: input.namespaceId,
      classId,
      normalizedName,
    });
    if (existing !== undefined) {
      return this.resolveEntity(existing.id);
    }

    const inserted = await this.repo.insert({
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      classId,
      canonicalName: input.name.trim(),
      normalizedName,
      properties: input.properties ?? {},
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
    const conflict = await this.repo.findByNaturalKey({
      namespaceId: existing.namespaceId,
      classId: existing.classId,
      normalizedName,
    });
    if (conflict !== undefined && conflict.id !== existing.id) {
      throw new AppError("conflict", 409, "entity name already exists");
    }
    const updated = await this.repo.update({
      id: existing.id,
      canonicalName,
      normalizedName,
      properties: input.properties ?? existing.properties,
    });
    if (updated === undefined) {
      throw new AppError("not_found", 404, "entity not found");
    }
    return updated;
  }

  async get(orgId: Id, publicId: string): Promise<Entity> {
    const entity = await this.repo.findByPublicId(orgId, publicId);
    if (entity === undefined) {
      throw new AppError("not_found", 404, "entity not found");
    }
    return this.resolveEntity(entity.id);
  }

  list(input: {
    orgId: Id;
    namespaceId: Id;
    q?: string;
    cursor?: string;
    limit?: number;
  }): Promise<Page<Entity>> {
    return this.repo.list({
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      q: input.q,
      cursor: input.cursor,
      limit: clampLimit(input.limit),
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
