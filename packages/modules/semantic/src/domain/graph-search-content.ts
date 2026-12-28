import { createHash } from "node:crypto";
import type { Id } from "@corekg/shared";
import { canonicalJson } from "./resolution-match.js";
import { formatFactValue, type FactValue } from "./fact.js";
import type { Visibility } from "./status.js";

/** Embedding inputs are bounded; long property dumps must not blow the model context. */
const MAX_TEXT_CHARS = 2000;
const clip = (text: string): string => text.slice(0, MAX_TEXT_CHARS);
const iso = (date: Date | null): string | null => (date === null ? null : date.toISOString());
const hashOf = (content: unknown): string =>
  createHash("sha256").update(canonicalJson(content)).digest("hex");

export interface RelationContent {
  relationTypeId: Id;
  relationTypeName: string;
  subjectId: Id;
  subjectName: string;
  objectId: Id;
  objectName: string;
  properties: Record<string, unknown>;
  validFrom: Date;
  validTo: Date | null;
  visibility: Visibility;
}

/** Deterministic SHA-256 over the projected relation content (same rule as entities). */
export function relationContentHash(content: RelationContent): string {
  return hashOf({
    relationTypeId: content.relationTypeId,
    relationTypeName: content.relationTypeName,
    subjectId: content.subjectId,
    subjectName: content.subjectName,
    objectId: content.objectId,
    objectName: content.objectName,
    properties: content.properties,
    validFrom: iso(content.validFrom),
    validTo: iso(content.validTo),
    visibility: content.visibility,
  });
}

export function relationEmbeddingText(input: {
  subjectName: string;
  relationTypeName: string;
  objectName: string;
  properties: Record<string, unknown>;
}): string {
  const props = canonicalJson(input.properties);
  return clip(`${input.subjectName} ${input.relationTypeName} ${input.objectName} ${props}`);
}

export interface FactContent {
  subjectId: Id;
  subjectName: string;
  predicate: string;
  propertyKey: string | null;
  value: FactValue;
  validFrom: Date;
  validTo: Date | null;
  visibility: Visibility;
}

export function factContentHash(content: FactContent): string {
  return hashOf({
    subjectId: content.subjectId,
    subjectName: content.subjectName,
    predicate: content.predicate,
    propertyKey: content.propertyKey,
    value: formatFactValue(content.value),
    validFrom: iso(content.validFrom),
    validTo: iso(content.validTo),
    visibility: content.visibility,
  });
}

export function factEmbeddingText(input: {
  subjectName: string;
  predicate: string;
  value: FactValue;
}): string {
  return clip(`${input.subjectName} ${input.predicate} ${formatFactValue(input.value)}`);
}

export interface EventContent {
  subjectId: Id;
  subjectName: string;
  eventType: string;
  occurredAt: Date;
  properties: Record<string, unknown>;
  visibility: Visibility;
}

export function eventContentHash(content: EventContent): string {
  return hashOf({
    subjectId: content.subjectId,
    subjectName: content.subjectName,
    eventType: content.eventType,
    occurredAt: iso(content.occurredAt),
    properties: content.properties,
    visibility: content.visibility,
  });
}

export function eventEmbeddingText(input: {
  subjectName: string;
  eventType: string;
  properties: Record<string, unknown>;
}): string {
  return clip(`${input.subjectName} ${input.eventType} ${canonicalJson(input.properties)}`);
}
