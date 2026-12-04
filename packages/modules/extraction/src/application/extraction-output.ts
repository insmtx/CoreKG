import { createHash } from "node:crypto";
import { z } from "zod";
import type { CandidatePayload } from "../domain/extraction.js";
import type { OntologyVocabulary, PassageRecord } from "./ports.js";

const entitySchema = z.strictObject({
  name: z.string().min(1).max(200),
  class: z.string().min(1).max(64),
  properties: z.record(z.string(), z.unknown()).optional(),
  confidence: z.number().min(0).max(1).optional(),
});

const relationSchema = z.strictObject({
  subject: z.string().min(1).max(200),
  type: z.string().min(1).max(64),
  object: z.string().min(1).max(200),
  confidence: z.number().min(0).max(1).optional(),
});

const outputSchema = z.strictObject({
  entities: z.array(entitySchema).max(200),
  relations: z.array(relationSchema).max(400),
});

export interface CandidateDraft {
  targetType: "entity" | "relation";
  payload: CandidatePayload;
  confidence: number | null;
}

export interface ParsedOutput {
  candidates: CandidateDraft[];
  failures: string[];
}

export function buildExtractionMessages(
  vocabulary: OntologyVocabulary,
  passages: PassageRecord[],
): Array<{ role: "system" | "user"; content: string }> {
  const classes = vocabulary.classes.map((item) => ({
    name: item.name,
    properties: item.properties.map((property) => ({
      name: property.name,
      type: property.type,
      required: property.required,
    })),
  }));
  const relations = vocabulary.relations.map((item) => ({
    name: item.name,
    subject: vocabulary.classes.find((c) => c.id === item.subjectClassId)?.name ?? null,
    object: vocabulary.classes.find((c) => c.id === item.objectClassId)?.name ?? null,
  }));
  const system = [
    "你是知识图谱抽取器。只输出 JSON，不要解释、不要 Markdown。",
    "实体类型的名称与关系类型的名称必须取自下面给定的词表；无法归类的内容丢弃。",
    `实体类型: ${JSON.stringify(classes)}`,
    `关系类型: ${JSON.stringify(relations)}`,
    '输出形状: {"entities":[{"name":"...","class":"实体类型名","properties":{},"confidence":0.0}],',
    '"relations":[{"subject":"实体名","type":"关系类型名","object":"实体名","confidence":0.0}]}',
  ].join("\n");
  const body = passages
    .map((passage) => `[passage:${passage.publicId}]\n${passage.content}`)
    .join("\n\n");
  return [
    { role: "system", content: system },
    { role: "user", content: `从下列文本抽取实体与关系。\n\n${body}` },
  ];
}

export function parseExtractionOutput(input: {
  content: string;
  vocabulary: OntologyVocabulary;
}): ParsedOutput {
  const failures: string[] = [];
  let json: unknown;
  try {
    json = JSON.parse(stripFences(input.content));
  } catch {
    return { candidates: [], failures: ["output is not valid JSON"] };
  }
  const parsed = outputSchema.safeParse(json);
  if (!parsed.success) {
    return { candidates: [], failures: [`output schema mismatch: ${parsed.error.issues[0]?.message ?? "invalid"}`] };
  }

  const classByName = new Map(
    input.vocabulary.classes.map((item) => [normalize(item.name), item]),
  );
  const relationByName = new Map(
    input.vocabulary.relations.map((item) => [normalize(item.name), item]),
  );

  const candidates: CandidateDraft[] = [];
  const seenEntities = new Set<string>();
  const entityClass = new Map<string, number>();

  for (const entity of parsed.data.entities) {
    const cls = classByName.get(normalize(entity.class));
    if (cls === undefined) {
      failures.push(`unknown class: ${entity.class}`);
      continue;
    }
    const key = `${cls.id}:${normalize(entity.name)}`;
    if (seenEntities.has(key)) {
      continue;
    }
    seenEntities.add(key);
    entityClass.set(normalize(entity.name), cls.id);
    candidates.push({
      targetType: "entity",
      payload: {
        class_id: cls.id,
        name: entity.name.trim(),
        properties: entity.properties ?? {},
      },
      confidence: entity.confidence ?? null,
    });
  }

  const seenRelations = new Set<string>();
  for (const relation of parsed.data.relations) {
    const type = relationByName.get(normalize(relation.type));
    if (type === undefined) {
      failures.push(`unknown relation type: ${relation.type}`);
      continue;
    }
    const subjectTagId = entityClass.get(normalize(relation.subject)) ?? null;
    const objectTagId = entityClass.get(normalize(relation.object)) ?? null;
    if (
      (type.subjectClassId !== null && subjectTagId !== null && type.subjectClassId !== subjectTagId) ||
      (type.objectClassId !== null && objectTagId !== null && type.objectClassId !== objectTagId)
    ) {
      failures.push(`relation ${relation.type} class mismatch: ${relation.subject} -> ${relation.object}`);
      continue;
    }
    const key = `${type.id}:${normalize(relation.subject)}:${normalize(relation.object)}`;
    if (seenRelations.has(key)) {
      continue;
    }
    seenRelations.add(key);
    candidates.push({
      targetType: "relation",
      payload: {
        type_id: type.id,
        subject_name: relation.subject.trim(),
        object_name: relation.object.trim(),
        subject_tag_id: subjectTagId,
        object_tag_id: objectTagId,
        properties: {},
      },
      confidence: relation.confidence ?? null,
    });
  }

  return { candidates, failures };
}

/** Stable JSON hash so replays of the same output dedupe. */
export function hashPayload(targetType: string, payload: CandidatePayload): string {
  return createHash("sha256")
    .update(`${targetType}:${stableStringify(payload)}`)
    .digest("hex");
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.keys(value as Record<string, unknown>)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key])}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
}

function stripFences(content: string): string {
  const trimmed = content.trim();
  if (!trimmed.startsWith("```")) {
    return trimmed;
  }
  return trimmed.replace(/^```[a-zA-Z]*\s*/, "").replace(/```$/, "").trim();
}

function normalize(value: string): string {
  return value.normalize("NFKC").trim().toLowerCase();
}
