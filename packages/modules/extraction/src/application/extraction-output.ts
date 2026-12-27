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

const timestamp = z
  .string()
  .refine((value) => !Number.isNaN(Date.parse(value)), "invalid timestamp");

const factValueSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("string"), value: z.string() }),
  z.strictObject({ type: z.literal("number"), value: z.number().finite() }),
  z.strictObject({ type: z.literal("time"), value: timestamp }),
  z.strictObject({ type: z.literal("bool"), value: z.boolean() }),
]);

const factSchema = z.strictObject({
  subject: z.string().min(1).max(200),
  predicate: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/),
  value: factValueSchema,
  valid_from: timestamp.optional(),
  valid_to: timestamp.nullish(),
  confidence: z.number().min(0).max(1).optional(),
});

const eventSchema = z.strictObject({
  event_type: z.string().min(1).max(64),
  subject: z.string().min(1).max(200),
  occurred_at: timestamp,
  properties: z.record(z.string(), z.unknown()).optional(),
  confidence: z.number().min(0).max(1).optional(),
});

const outputSchema = z.strictObject({
  entities: z.array(entitySchema).max(200),
  relations: z.array(relationSchema).max(400),
  facts: z.array(factSchema).max(200).optional(),
  events: z.array(eventSchema).max(200).optional(),
});

export interface CandidateDraft {
  targetType: "entity" | "relation" | "fact" | "event";
  payload: CandidatePayload;
  confidence: number | null;
}

export interface ParsedOutput {
  candidates: CandidateDraft[];
  failures: string[];
}

/** Static prompt template (v1); vocabulary is injected at render time. */
export const EXTRACTION_PROMPT_TEMPLATE_V1 = [
  "你是知识图谱抽取器。只输出 JSON，不要解释、不要 Markdown。",
  "实体类型的名称与关系类型的名称必须取自下面给定的词表；无法归类的内容丢弃。",
  "实体类型: {classes}",
  "关系类型: {relations}",
  '输出形状: {"entities":[{"name":"...","class":"实体类型名","properties":{},"confidence":0.0}],',
  '"relations":[{"subject":"实体名","type":"关系类型名","object":"实体名","confidence":0.0}],',
  '"facts":[{"subject":"实体名","predicate":"属性名","value":{"type":"string|number|time|bool","value":...},',
  '"valid_from":"ISO-8601","valid_to":"ISO-8601","confidence":0.0}],',
  '"events":[{"event_type":"事件类型","subject":"实体名","occurred_at":"ISO-8601","properties":{},"confidence":0.0}]}',
  "事实的 predicate 优先使用实体类型上声明的属性名；事实/事件的 subject 必须是已抽取实体名。",
].join("\n");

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
  const system = EXTRACTION_PROMPT_TEMPLATE_V1.replace("{classes}", () => JSON.stringify(classes)).replace(
    "{relations}",
    () => JSON.stringify(relations),
  );
  const body = passages
    .map((passage) => `[passage:${passage.publicId}]\n${passage.content}`)
    .join("\n\n");
  return [
    { role: "system", content: system },
    { role: "user", content: `从下列文本抽取实体、关系、事实与事件。\n\n${body}` },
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

  const seenFacts = new Set<string>();
  for (const fact of parsed.data.facts ?? []) {
    const subjectKey = normalize(fact.subject);
    const key = [
      subjectKey,
      fact.predicate,
      fact.value.type,
      String(fact.value.value),
      fact.valid_from ?? "",
      fact.valid_to ?? "",
    ].join(":");
    if (seenFacts.has(key)) {
      continue;
    }
    seenFacts.add(key);
    const payload: CandidatePayload = {
      subject_name: fact.subject.trim(),
      subject_tag_id: entityClass.get(subjectKey) ?? null,
      predicate: fact.predicate,
      value: fact.value,
      ...(fact.valid_from === undefined ? {} : { valid_from: fact.valid_from }),
      ...(fact.valid_to === undefined ? {} : { valid_to: fact.valid_to }),
    };
    candidates.push({
      targetType: "fact",
      payload,
      confidence: fact.confidence ?? null,
    });
  }

  const seenEvents = new Set<string>();
  for (const event of parsed.data.events ?? []) {
    const subjectKey = normalize(event.subject);
    const key = `${normalize(event.subject)}:${normalize(event.event_type)}:${event.occurred_at}`;
    if (seenEvents.has(key)) {
      continue;
    }
    seenEvents.add(key);
    const payload: CandidatePayload = {
      subject_name: event.subject.trim(),
      subject_tag_id: entityClass.get(subjectKey) ?? null,
      event_type: event.event_type.trim(),
      occurred_at: event.occurred_at,
      properties: event.properties ?? {},
    };
    candidates.push({
      targetType: "event",
      payload,
      confidence: event.confidence ?? null,
    });
  }

  return { candidates, failures };
}

/** Stable JSON hash so replays of the same output dedupe. */
export function hashPayload(targetType: string, payload: CandidatePayload): string {
  return sha256Hex(`${targetType}:${stableStringify(payload)}`);
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Key-order-independent hash of any JSON value (snapshot/input identity). */
export function canonicalHash(value: unknown): string {
  return sha256Hex(stableStringify(value));
}

/** Failure text is persisted and shown to users: strip credentials, cap length. */
export function sanitizeFailureText(text: string): string {
  const redacted = text
    .replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, "Bearer [REDACTED]")
    .replace(
      /(api[_-]?key|token|secret|authorization)(["']?\s*[:=]\s*["']?)[^\s"',;]+/gi,
      "$1$2[REDACTED]",
    );
  return redacted.length > 2000 ? `${redacted.slice(0, 2000)}…` : redacted;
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
