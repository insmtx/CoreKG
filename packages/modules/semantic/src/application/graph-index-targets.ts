import type { Id } from "@corekg/shared";
import { entityContentHash, entityEmbeddingText } from "../domain/entity.js";
import {
  eventContentHash,
  eventEmbeddingText,
  factContentHash,
  factEmbeddingText,
  relationContentHash,
  relationEmbeddingText,
} from "../domain/graph-search-content.js";
import type { EntityRepository, EventRepository, FactRepository, RelationRepository } from "./ports.js";
import type { GraphSearchKind } from "./graph-search-port.js";

export interface GraphTargetRepositories {
  entities: EntityRepository;
  relations: RelationRepository;
  facts: FactRepository;
  events: EventRepository;
}

/**
 * Authoritative content snapshot for one index/search target. Hash and
 * embedding text are computed here (application), never in SQL, so index
 * writes, search verification and the verify job share one definition.
 */
export interface GraphTargetSnapshot {
  publicId: string;
  live: boolean;
  version: number;
  hash: string;
  text: string;
  title: string;
  content: string;
  /** as_of lower bound: entity created_at, relation/fact valid_from, event occurred_at. */
  from: Date;
  /** as_of upper bound (half-open); null = open-ended. */
  to: Date | null;
}

const DEAD_ENTITY_STATUSES = new Set(["merged", "deprecated", "rejected"]);

export async function loadTargetSnapshot(
  repos: GraphTargetRepositories,
  orgId: Id,
  namespaceId: Id,
  kind: GraphSearchKind,
  id: Id,
): Promise<GraphTargetSnapshot | undefined> {
  const inScope = (row: { orgId: Id; namespaceId: Id } | undefined) =>
    row !== undefined && row.orgId === orgId && row.namespaceId === namespaceId;
  const subjectName = async (subjectId: Id): Promise<string> =>
    (await repos.entities.findById(subjectId))?.canonicalName ?? "";

  if (kind === "entity") {
    const entity = await repos.entities.findById(id);
    if (!inScope(entity) || entity === undefined) return undefined;
    const aliases = (await repos.entities.listAliases(id)).map((alias) => alias.normalizedAlias);
    const text = entityEmbeddingText(entity.canonicalName, aliases);
    return {
      publicId: entity.publicId,
      live: entity.mergedInto === null && !DEAD_ENTITY_STATUSES.has(entity.status),
      version: entity.version,
      hash: entityContentHash({
        canonicalName: entity.canonicalName,
        normalizedName: entity.normalizedName,
        classId: entity.classId,
        classKey: entity.classKey,
        properties: entity.properties,
        aliases,
      }),
      text,
      title: entity.canonicalName,
      content: text,
      from: entity.createdAt ?? new Date(0),
      to: null,
    };
  }

  if (kind === "relation") {
    const relation = await repos.relations.findById(id);
    if (!inScope(relation) || relation === undefined) return undefined;
    const [subject, object] = await Promise.all([
      repos.entities.findById(relation.subjectId),
      repos.entities.findById(relation.objectId),
    ]);
    const subjectNameValue = subject?.canonicalName ?? "";
    const objectName = object?.canonicalName ?? "";
    const text = relationEmbeddingText({
      subjectName: subjectNameValue,
      relationTypeName: relation.relationTypeName,
      objectName,
      properties: relation.properties,
    });
    return {
      publicId: relation.publicId,
      live: relation.status === "published",
      version: relation.version,
      hash: relationContentHash({
        relationTypeId: relation.relationTypeId,
        relationTypeName: relation.relationTypeName,
        subjectId: relation.subjectId,
        subjectName: subjectNameValue,
        objectId: relation.objectId,
        objectName,
        properties: relation.properties,
        validFrom: relation.validFrom,
        validTo: relation.validTo,
        visibility: relation.visibility,
      }),
      text,
      title: `${subjectNameValue} ${relation.relationTypeName} ${objectName}`.trim(),
      content: text,
      from: relation.validFrom,
      to: relation.validTo,
    };
  }

  if (kind === "fact") {
    const fact = await repos.facts.findById(id);
    if (!inScope(fact) || fact === undefined) return undefined;
    const name = await subjectName(fact.subjectId);
    const text = factEmbeddingText({ subjectName: name, predicate: fact.predicate, value: fact.value });
    return {
      publicId: fact.publicId,
      live: fact.status === "published",
      version: fact.version,
      hash: factContentHash({
        subjectId: fact.subjectId,
        subjectName: name,
        predicate: fact.predicate,
        propertyKey: fact.propertyKey,
        value: fact.value,
        validFrom: fact.validFrom,
        validTo: fact.validTo,
        visibility: fact.visibility,
      }),
      text,
      title: `${name} ${fact.predicate}`.trim(),
      content: text,
      from: fact.validFrom,
      to: fact.validTo,
    };
  }

  const event = await repos.events.findById(id);
  if (!inScope(event) || event === undefined) return undefined;
  const name = await subjectName(event.subjectId);
  const text = eventEmbeddingText({
    subjectName: name,
    eventType: event.eventType,
    properties: event.properties,
  });
  return {
    publicId: event.publicId,
    live: event.status === "published",
    version: event.version,
    hash: eventContentHash({
      subjectId: event.subjectId,
      subjectName: name,
      eventType: event.eventType,
      occurredAt: event.occurredAt,
      properties: event.properties,
      visibility: event.visibility,
    }),
    text,
    title: `${name} ${event.eventType}`.trim(),
    content: text,
    from: event.occurredAt,
    to: null,
  };
}
