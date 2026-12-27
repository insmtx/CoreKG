import { AppError, IMPORT_MAX_ITEMS, parseImportArray } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import { normalizeEntityName } from "./entity.js";
import type { OntologyClass, OntologyRelation } from "./ontology.js";

export interface GraphImportItem {
  subject: string;
  subject_class: string;
  relation: string;
  object: string;
  object_class: string;
}

function invalidExtraction(): never {
  throw new AppError("invalid_argument", 400, "graph_import_extract_invalid");
}

export function parseGraphExtraction(content: string): GraphImportItem[] {
  return parseImportArray(content, {
    maxItems: IMPORT_MAX_ITEMS,
    errorCode: "graph_import_extract_invalid",
  }).map((item) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      invalidExtraction();
    }
    const record = item as Record<string, unknown>;
    if (
      typeof record.subject !== "string" ||
      typeof record.subject_class !== "string" ||
      typeof record.relation !== "string" ||
      typeof record.object !== "string" ||
      typeof record.object_class !== "string"
    ) {
      invalidExtraction();
    }
    return {
      subject: record.subject,
      subject_class: record.subject_class,
      relation: record.relation,
      object: record.object,
      object_class: record.object_class,
    };
  });
}

export function graphImportPrompt(
  classes: OntologyClass[],
  relations: OntologyRelation[],
): string {
  const classNames = new Map(classes.map((item) => [item.id, item.name]));
  const classList = classes.map((item) => item.name).join("、") || "（无）";
  const relationLines =
    relations.length === 0
      ? "- （无）"
      : relations
          .map((item) => {
            const subject =
              item.subjectClassId === null
                ? "任意"
                : classNames.get(item.subjectClassId) ?? "未知";
            const object =
              item.objectClassId === null
                ? "任意"
                : classNames.get(item.objectClassId) ?? "未知";
            return `- ${item.name}: 主体类型 ${subject} -> 客体类型 ${object}`;
          })
          .join("\n");
  return (
    "你是图谱三元组抽取助手。请从用户提供的文本中抽取知识图谱三元组。" +
    "只输出 JSON 数组，不要输出解释或 Markdown 代码块。" +
    '数组元素格式为 [{"subject":"主体","subject_class":"主体类型","relation":"关系","object":"客体","object_class":"客体类型"}]。' +
    "只能使用以下已有的类型与关系，不要发明新的类型或关系。\n" +
    `类型：${classList}\n` +
    `关系：\n${relationLines}\n` +
    "没有可抽取内容时输出 []。"
  );
}

export interface GraphImportResolved {
  item: GraphImportItem;
  subjectClassId: Id;
  objectClassId: Id;
  relationTypeId: Id;
  subjectNormalized: string;
  objectNormalized: string;
}

export type GraphImportBasicResult =
  | { ok: true; resolved: GraphImportResolved }
  | { ok: false; item: GraphImportItem; reason: string };

export function validateGraphImportItem(
  draft: GraphImportItem,
  classes: OntologyClass[],
  relations: OntologyRelation[],
): GraphImportBasicResult {
  const subject = draft.subject.trim();
  const subjectClass = draft.subject_class.trim();
  const relationName = draft.relation.trim();
  const object = draft.object.trim();
  const objectClass = draft.object_class.trim();
  if (
    subject === "" ||
    subject.length > 200 ||
    object === "" ||
    object.length > 200 ||
    subjectClass === "" ||
    subjectClass.length > 64 ||
    relationName === "" ||
    relationName.length > 64 ||
    objectClass === "" ||
    objectClass.length > 64
  ) {
    return { ok: false, item: draft, reason: "graph_import_field_invalid" };
  }
  const trimmed: GraphImportItem = {
    subject,
    subject_class: subjectClass,
    relation: relationName,
    object,
    object_class: objectClass,
  };
  const classByName = new Map(classes.map((item) => [item.name.toLowerCase(), item]));
  const subjectClassRecord = classByName.get(subjectClass.toLowerCase());
  const objectClassRecord = classByName.get(objectClass.toLowerCase());
  if (subjectClassRecord === undefined || objectClassRecord === undefined) {
    return { ok: false, item: trimmed, reason: "graph_class_not_found" };
  }
  const relationRecord = relations.find(
    (item) => item.name.toLowerCase() === relationName.toLowerCase(),
  );
  if (relationRecord === undefined) {
    return { ok: false, item: trimmed, reason: "graph_relation_not_found" };
  }
  const classById = new Map(classes.map((item) => [item.id, item]));
  // A declared endpoint accepts that class or any descendant, matching
  // OntologyService.validateRelation; a null endpoint accepts any class.
  const acceptsEndpoint = (declared: Id | null, actual: Id): boolean => {
    if (declared === null) return true;
    const seen = new Set<Id>();
    let current = classById.get(actual);
    while (current !== undefined && !seen.has(current.id)) {
      if (current.id === declared) return true;
      seen.add(current.id);
      current = current.parentId === null ? undefined : classById.get(current.parentId);
    }
    return false;
  };
  if (
    !acceptsEndpoint(relationRecord.subjectClassId, subjectClassRecord.id) ||
    !acceptsEndpoint(relationRecord.objectClassId, objectClassRecord.id)
  ) {
    return { ok: false, item: trimmed, reason: "graph_relation_class_mismatch" };
  }
  const subjectNormalized = normalizeEntityName(subject);
  const objectNormalized = normalizeEntityName(object);
  if (
    subjectClassRecord.id === objectClassRecord.id &&
    subjectNormalized === objectNormalized
  ) {
    return { ok: false, item: trimmed, reason: "graph_self_relation" };
  }
  return {
    ok: true,
    resolved: {
      item: trimmed,
      subjectClassId: subjectClassRecord.id,
      objectClassId: objectClassRecord.id,
      relationTypeId: relationRecord.id,
      subjectNormalized,
      objectNormalized,
    },
  };
}

export function canonicalTripleKey(resolved: GraphImportResolved): string {
  return [
    resolved.subjectClassId,
    resolved.subjectNormalized,
    resolved.relationTypeId,
    resolved.objectClassId,
    resolved.objectNormalized,
  ].join("\0");
}

/**
 * Structural projection of an export document; the contracts
 * `GraphExportDocument` satisfies it without the domain importing contracts.
 */
export interface GraphExportProjection {
  entities: Array<{ public_id: string; name: string; class: string }>;
  relations: Array<{ subject: string; object: string; type: string }>;
}

/**
 * Round-trip projection (Task 3.1): each exported relation becomes a
 * triple-import item by joining entities on public_id. Triple import only
 * recreates entities/relations — facts, events, aliases, visibility and
 * properties are not restored. A dangling endpoint fails loudly instead of
 * silently dropping knowledge.
 */
export function graphImportItemsFromExport(document: GraphExportProjection): GraphImportItem[] {
  const entities = new Map(document.entities.map((entity) => [entity.public_id, entity]));
  return document.relations.map((relation) => {
    const subject = entities.get(relation.subject);
    const object = entities.get(relation.object);
    if (subject === undefined || object === undefined) {
      throw new AppError("invalid_argument", 400, "export relation references an unknown entity");
    }
    return {
      subject: subject.name,
      subject_class: subject.class,
      relation: relation.type,
      object: object.name,
      object_class: object.class,
    };
  });
}
