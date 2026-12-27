import type { GraphExportDocument } from "@corekg/contracts";
import type { AuthorizedGraphReadContext, GraphReadContextAuthority } from "@corekg/permission";
import type { FactValue } from "../domain/fact.js";
import type { GraphRepository } from "./graph-ports.js";
import type { GraphExploreRepository, GraphExportData } from "./graph-query-ports.js";
import { requireGraph } from "./graph-service.js";

/**
 * Consistent graph export (Task 3.1). The explore repository reads one
 * repeatable-read read-only snapshot with SQL-pushed ACL; this service shapes
 * the wire document (public ids only, stable orders) and the CSV projection.
 */
export class GraphExportService {
  constructor(
    private readonly graphs: GraphRepository,
    private readonly explore: GraphExploreRepository,
    private readonly authority: GraphReadContextAuthority,
  ) {}

  async document(ctx: AuthorizedGraphReadContext, graphPublicId: string): Promise<GraphExportDocument> {
    const graph = await requireGraph(this.graphs, ctx?.orgId ?? 0, graphPublicId);
    const readFilter = this.authority.verify(ctx, {
      orgId: ctx?.orgId ?? 0,
      namespaceId: ctx?.namespaceId ?? 0,
    });
    const data = await this.explore.export({
      readFilter,
      caller: ctx.caller,
      orgId: ctx.orgId,
      namespaceId: graph.namespaceId,
      graph,
    });
    return exportDocument(data);
  }
}

/**
 * Codepoint (UTF-16 code unit) ordering: deterministic across DB collations
 * and ICU locales, which disagree with codepoint order for mixed-case ids.
 */
function compareCodepoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function exportDocument(data: GraphExportData): GraphExportDocument {
  const byPublicId = <T extends { publicId: string }>(items: T[]): T[] =>
    [...items].sort((a, b) => compareCodepoint(a.publicId, b.publicId));
  const classNames = new Map(data.localTags.map((item) => [item.tag.id, item.tag.name]));
  const tags = [...data.localTags]
    .sort(
      (a, b) =>
        compareCodepoint(tagKey(a.tag), tagKey(b.tag)) || compareCodepoint(a.tag.name, b.tag.name),
    )
    .map((item) => ({
      key: tagKey(item.tag),
      name: item.tag.name,
      description: item.tag.description,
      properties: [...item.properties]
        .sort((a, b) => compareCodepoint(a.name, b.name))
        .map((property) => ({ name: property.name, type: property.type, required: property.required })),
    }));
  const edges = [...data.localEdges]
    .sort((a, b) => compareCodepoint(a.name, b.name))
    .map((edge) => ({
      name: edge.name,
      ...(edge.subjectClassId === null ? {} : { source: classNames.get(edge.subjectClassId) ?? "" }),
      ...(edge.objectClassId === null ? {} : { target: classNames.get(edge.objectClassId) ?? "" }),
    }));
  const entities = [...data.entities].sort((a, b) =>
    compareCodepoint(a.entity.publicId, b.entity.publicId),
  );
  const relations = [...data.relations].sort((a, b) =>
    compareCodepoint(a.relation.publicId, b.relation.publicId),
  );
  return {
    schema_version: 1,
    graph: {
      public_id: data.graph.publicId,
      name: data.graph.name,
      description: data.graph.description,
    },
    ontologies: {
      local: { tags, edges },
      inherited_refs: [...data.inheritedRefs]
        .sort(
          (a, b) =>
            (layerOrder[a.layer] ?? 3) - (layerOrder[b.layer] ?? 3) ||
            compareCodepoint(a.ontologyPublicId, b.ontologyPublicId) ||
            a.version - b.version,
        )
        .map((member) => ({
          layer: member.layer,
          ontology_public_id: member.ontologyPublicId,
          version: member.version,
          family_public_id: member.familyPublicId,
        })),
    },
    entities: entities.map(({ entity, aliases }) => ({
      public_id: entity.publicId,
      class: entity.className,
      class_key: entity.classKey ?? entity.className.toLowerCase(),
      name: entity.canonicalName,
      properties: entity.properties,
      visibility: entity.visibility,
      version: entity.version,
      aliases: [...aliases].sort(),
    })),
    relations: relations.map(({ relation, typeKey }) => ({
      public_id: relation.publicId,
      type: relation.relationTypeName,
      type_key: typeKey,
      subject: relation.subjectPublicId,
      object: relation.objectPublicId,
      properties: relation.properties,
      valid_from: relation.validFrom.toISOString(),
      valid_to: relation.validTo === null ? null : relation.validTo.toISOString(),
      visibility: relation.visibility,
      version: relation.version,
    })),
    facts: byPublicId(data.facts).map((fact) => ({
      public_id: fact.publicId,
      subject: fact.subjectPublicId,
      predicate: fact.predicate,
      value: exportFactValue(fact.value),
      valid_from: fact.validFrom.toISOString(),
      valid_to: fact.validTo === null ? null : fact.validTo.toISOString(),
      visibility: fact.visibility,
      version: fact.version,
    })),
    events: byPublicId(data.events).map((event) => ({
      public_id: event.publicId,
      subject: event.subjectPublicId,
      event_type: event.eventType,
      occurred_at: event.occurredAt.toISOString(),
      properties: event.properties,
      visibility: event.visibility,
      version: event.version,
    })),
  };
}

/** Same hierarchy order the explore repository uses for inherited members. */
const layerOrder: Record<string, number> = { platform: 0, industry: 1, customer: 2 };

function tagKey(tag: { classKey?: string | null; name: string }): string {
  return tag.classKey ?? tag.name.toLowerCase();
}

function exportFactValue(value: FactValue): { type: FactValue["type"]; value: unknown } {
  return {
    type: value.type,
    // Time values may arrive as Date or as the ISO string jsonb stores.
    value: value.type === "time" ? new Date(value.value).toISOString() : value.value,
  };
}

/**
 * CSV projection: one row per exported relation (public_id asc), matching the
 * QuickImport triple parser. RFC4180 escaping only; every row ends with \n.
 */
export function graphExportCsv(document: GraphExportDocument): string {
  const entities = new Map(document.entities.map((entity) => [entity.public_id, entity]));
  const rows = document.relations.flatMap((relation) => {
    const subject = entities.get(relation.subject);
    const object = entities.get(relation.object);
    if (subject === undefined || object === undefined) return [];
    return [[subject.name, subject.class, relation.type, object.name, object.class].map(csvCell).join(",")];
  });
  return ["subject,subject_class,relation,object,object_class", ...rows].map((row) => `${row}\n`).join("");
}

function csvCell(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}
