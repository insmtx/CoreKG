import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import { normalizeEntityName, type Entity } from "../domain/entity.js";
import type { KnowledgeStatus, Visibility } from "../domain/status.js";
import type { EntityRepository, OntologyPort, Page } from "./ports.js";

export interface CreateEntityInput {
  orgId: Id;
  spaceId: Id;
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
      spaceId: input.spaceId,
      classId,
      normalizedName,
    });
    if (existing !== undefined) {
      return this.resolveEntity(existing.id);
    }

    const inserted = await this.repo.insert({
      orgId: input.orgId,
      spaceId: input.spaceId,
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

  async get(orgId: Id, publicId: string): Promise<Entity> {
    const entity = await this.repo.findByPublicId(orgId, publicId);
    if (entity === undefined) {
      throw new AppError("not_found", 404, "entity not found");
    }
    return this.resolveEntity(entity.id);
  }

  list(input: {
    orgId: Id;
    spaceId: Id;
    q?: string;
    cursor?: string;
    limit?: number;
  }): Promise<Page<Entity>> {
    return this.repo.list({
      orgId: input.orgId,
      spaceId: input.spaceId,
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
