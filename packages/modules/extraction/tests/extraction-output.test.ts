import { describe, expect, it } from "vitest";
import {
  buildExtractionMessages,
  hashPayload,
  parseExtractionOutput,
} from "../src/application/extraction-output.js";
import { batchPassages } from "../src/application/extraction-runner.js";
import type { OntologyVocabulary, PassageRecord } from "../src/application/ports.js";

const vocabulary: OntologyVocabulary = {
  classes: [
    { id: 1, name: "Person", properties: [{ name: "age", type: "number", required: false }] },
    { id: 2, name: "Organization", properties: [] },
  ],
  relations: [{ id: 10, name: "EMPLOYED_BY", subjectClassId: 1, objectClassId: 2 }],
};

const passages: PassageRecord[] = [
  {
    id: 1,
    publicId: "p1",
    content: "Alice works at Acme. Alice is 30. Ghost appeared.",
    tokenCount: 12,
    pageStart: 1,
    blockRefs: [],
  },
];

const parse = (content: string) =>
  parseExtractionOutput({ vocabulary, content, passages, documentVersionId: "ver1" });

describe("parseExtractionOutput", () => {
  it("keeps entities and relations that match the vocabulary", () => {
    const result = parse(JSON.stringify({
      entities: [
        { name: "Alice", class: "Person", properties: { age: 30 }, confidence: 0.9, quote: "Alice works at Acme" },
        { name: "Acme", class: "organization", quote: "Acme" },
      ],
      relations: [
        { subject: "Alice", type: "employed_by", object: "Acme", confidence: 0.8, quote: "Alice works at Acme" },
      ],
    }));

    expect(result.failures).toEqual([]);
    expect(result.candidates.map((item) => item.targetType)).toEqual(["entity", "entity", "relation"]);
    expect(result.candidates[0]?.payload).toMatchObject({ class: "Person", class_id: 1 });
    expect(result.candidates[0]?.validationErrors).toEqual([]);
    expect(result.candidates[0]?.evidencePassagePublicIds).toEqual(["p1"]);
    const relation = result.candidates[2];
    expect(relation?.payload).toMatchObject({
      type_id: 10,
      subject_name: "Alice",
      object_name: "Acme",
      subject_tag_id: 1,
      object_tag_id: 2,
    });
  });

  it("strips code fences and keeps unknown classes as candidates with errors", () => {
    const result = parse(
      '```json\n{"entities":[{"name":"Ghost","class":"Spirit","quote":"Ghost appeared"}],"relations":[]}\n```',
    );

    expect(result.failures).toEqual([]);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]?.payload).toMatchObject({ class: "Spirit", class_id: null });
    expect(result.candidates[0]?.validationErrors).toEqual([
      { code: "unknown_class", field: "class", object_type: "entity" },
    ]);
  });

  it("rejects output that is not valid JSON", () => {
    const result = parse("not json");
    expect(result.candidates).toEqual([]);
    expect(result.failures).toEqual(["output is not valid JSON"]);
  });

  it("keeps relations whose class pair does not match with a class_mismatch error", () => {
    const result = parse(JSON.stringify({
      entities: [
        { name: "Alice", class: "Person", quote: "Alice" },
        { name: "Acme", class: "Organization", quote: "Acme" },
      ],
      relations: [
        { subject: "Acme", type: "EMPLOYED_BY", object: "Alice", quote: "Alice works at Acme" },
      ],
    }));

    expect(result.failures).toEqual([]);
    const relation = result.candidates[2];
    expect(relation?.validationErrors).toContainEqual({
      code: "class_mismatch",
      field: "subject",
      object_type: "relation",
      message: "relation EMPLOYED_BY class mismatch: Acme -> Alice",
    });
  });
});

describe("hashPayload", () => {
  it("is stable across key order", () => {
    const left = hashPayload("entity", { class: "Person", class_id: 1, name: "Alice", properties: { a: 1, b: 2 } });
    const right = hashPayload("entity", { properties: { b: 2, a: 1 }, name: "Alice", class_id: 1, class: "Person" });
    expect(left).toBe(right);
  });
});

describe("batchPassages", () => {
  const passage = (id: number, tokens: number): PassageRecord => ({
    id,
    publicId: `p${id}`,
    content: "x",
    tokenCount: tokens,
    pageStart: null,
    blockRefs: [],
  });

  it("splits when the next passage exceeds the token budget", () => {
    const batches = batchPassages([passage(1, 3000), passage(2, 3000), passage(3, 500)], 4000);
    expect(batches.map((batch) => batch.map((item) => item.id))).toEqual([[1], [2, 3]]);
  });

  it("keeps a single oversized passage alone", () => {
    const batches = batchPassages([passage(1, 9000)], 4000);
    expect(batches).toHaveLength(1);
  });
});

describe("buildExtractionMessages", () => {
  it("includes the vocabulary and passage body", () => {
    const messages = buildExtractionMessages(vocabulary, [
      { id: 1, publicId: "p1", content: "Alice works at Acme", tokenCount: 5, pageStart: 1, blockRefs: [] },
    ]);
    expect(messages[0]?.content).toContain("Person");
    expect(messages[1]?.content).toContain("[passage:p1]");
    expect(messages[1]?.content).toContain("Alice works at Acme");
  });
});

describe("parseExtractionOutput facts and events", () => {
  it("parses fact and event candidates with subject class tags", () => {
    const result = parse(JSON.stringify({
      entities: [{ name: "Alice", class: "Person", quote: "Alice" }],
      relations: [],
      facts: [
        {
          subject: "Alice",
          predicate: "age",
          value: { type: "number", value: 30 },
          valid_from: "2026-01-01T00:00:00Z",
          confidence: 0.9,
          quote: "Alice is 30",
        },
      ],
      events: [
        {
          event_type: "joined",
          subject: "Alice",
          occurred_at: "2026-02-01T00:00:00Z",
          properties: { team: "core" },
          quote: "Alice works at Acme",
        },
      ],
    }));

    expect(result.failures).toEqual([]);
    expect(result.candidates.map((item) => item.targetType)).toEqual([
      "entity",
      "fact",
      "event",
    ]);
    expect(result.candidates[1]?.payload).toMatchObject({
      subject_name: "Alice",
      subject_tag_id: 1,
      predicate: "age",
      value: { type: "number", value: 30 },
      valid_from: "2026-01-01T00:00:00Z",
    });
    expect(result.candidates[2]?.payload).toMatchObject({
      subject_name: "Alice",
      subject_tag_id: 1,
      event_type: "joined",
      occurred_at: "2026-02-01T00:00:00Z",
      properties: { team: "core" },
    });
  });

  it("keeps unknown subject names unlinked and non-identifier predicates as candidates", () => {
    const unlinked = parse(JSON.stringify({
      entities: [],
      relations: [],
      facts: [
        {
          subject: "Ghost",
          predicate: "age",
          value: { type: "number", value: 1 },
          quote: "Ghost appeared",
        },
      ],
    }));
    expect(unlinked.candidates[0]?.payload).toMatchObject({
      subject_name: "Ghost",
      subject_tag_id: null,
    });

    // Predicate identifier shape is an ontology concern (validator), not syntax.
    const relaxed = parse(JSON.stringify({
      entities: [],
      relations: [],
      facts: [
        { subject: "Ghost", predicate: "1bad", value: { type: "string", value: "x" }, quote: "Ghost appeared" },
      ],
    }));
    expect(relaxed.failures).toEqual([]);
    expect(relaxed.candidates).toHaveLength(1);
    expect(relaxed.candidates[0]?.payload).toMatchObject({ predicate: "1bad" });
  });
});
