import { describe, expect, it } from "vitest";
import { evidenceSpanSchema, locateQuote } from "@corekg/contracts";
import { hashPayload, parseExtractionOutput, sha256Hex } from "../src/application/extraction-output.js";
import type { OntologyVocabulary, PassageRecord } from "../src/application/ports.js";
import type { EntityPayload, FactPayload } from "../src/domain/extraction.js";

const vocabulary: OntologyVocabulary = {
  classes: [
    { id: 1, name: "Person", properties: [] },
    { id: 2, name: "Organization", properties: [] },
  ],
  relations: [{ id: 10, name: "EMPLOYED_BY", subjectClassId: 1, objectClassId: 2 }],
};

const passage: PassageRecord = {
  id: 60,
  publicId: "p60",
  content: "Alice 在 Acme 工作😀。",
  tokenCount: 8,
  pageStart: null,
  blockRefs: [],
};

const secondPassage: PassageRecord = {
  id: 61,
  publicId: "p61",
  content: "Bob joined Acme last year.",
  tokenCount: 6,
  pageStart: null,
  blockRefs: [],
};

function parse(content: unknown, passages: PassageRecord[] = [passage]) {
  return parseExtractionOutput({
    content: JSON.stringify(content),
    vocabulary,
    passages,
    documentVersionId: "ver40",
  });
}

describe("candidate evidence verification", () => {
  it("records a verified span with code point offsets and passage hash", () => {
    const result = parse({
      entities: [
        { name: "Alice", class: "Person", quote: "Acme 工作😀", passage_public_id: "p60" },
      ],
      relations: [],
    });
    expect(result.failures).toEqual([]);
    expect(result.candidates).toHaveLength(1);
    const draft = result.candidates[0]!;
    expect(draft.validationErrors).toEqual([]);
    const quote = "Acme 工作😀";
    const start = locateQuote(passage.content, quote)!;
    const span = {
      document_version_id: "ver40",
      passage_public_id: "p60",
      passage_content_hash: sha256Hex(passage.content),
      quote,
      start_offset: start,
      end_offset: start + [...quote].length,
    };
    expect(draft.payload.evidence_spans).toEqual([span]);
    expect(evidenceSpanSchema.safeParse(span).success).toBe(true);
    expect(draft.evidencePassagePublicIds).toEqual(["p60"]);
  });

  it("searches batch passages in order when passage_public_id is omitted", () => {
    const result = parse(
      {
        entities: [{ name: "Bob", class: "Person", quote: "joined Acme" }],
        relations: [],
      },
      [passage, secondPassage],
    );
    const draft = result.candidates[0]!;
    expect(draft.validationErrors).toEqual([]);
    expect(draft.evidencePassagePublicIds).toEqual(["p61"]);
    expect(draft.payload.evidence_spans?.[0]?.passage_public_id).toBe("p61");
  });

  it("flags passage_not_found when the marker is outside the block batch", () => {
    const result = parse({
      entities: [
        { name: "Alice", class: "Person", quote: "Alice", passage_public_id: "p999" },
      ],
      relations: [],
    });
    const draft = result.candidates[0]!;
    expect(draft.validationErrors.map((error) => error.code)).toContain("passage_not_found");
    expect(draft.payload.evidence_spans ?? []).toEqual([]);
    expect(draft.evidencePassagePublicIds).toEqual([]);
  });

  it("flags quote_missing but retains the candidate", () => {
    const result = parse({
      entities: [{ name: "Alice", class: "Person" }],
      relations: [],
    });
    expect(result.failures).toEqual([]);
    const draft = result.candidates[0]!;
    expect(draft.validationErrors.map((error) => error.code)).toEqual(["quote_missing"]);
    expect(draft.evidencePassagePublicIds).toEqual([]);
  });

  it("flags quote_not_found when no batch passage contains the quote", () => {
    const result = parse({
      entities: [{ name: "Alice", class: "Person", quote: "nonexistent text" }],
      relations: [],
    });
    const draft = result.candidates[0]!;
    expect(draft.validationErrors.map((error) => error.code)).toContain("quote_not_found");
  });

  it("keeps unknown classes as candidates with validation_errors, not failures", () => {
    const result = parse({
      entities: [{ name: "Ghost", class: "UnknownClass", quote: "Alice" }],
      relations: [],
    });
    expect(result.failures).toEqual([]);
    const draft = result.candidates[0]!;
    expect(draft.targetType).toBe("entity");
    expect(draft.validationErrors.map((error) => error.code)).toContain("unknown_class");
    expect((draft.payload as EntityPayload).class_id).toBeNull();
  });

  it("keeps unknown relation types and class mismatches as candidates", () => {
    const result = parse({
      entities: [
        { name: "Alice", class: "Person", quote: "Alice" },
        { name: "Acme", class: "Organization", quote: "Acme" },
      ],
      relations: [
        { subject: "Alice", type: "UNKNOWN_REL", object: "Acme", quote: "Alice" },
        { subject: "Acme", type: "EMPLOYED_BY", object: "Alice", quote: "Alice" },
      ],
    });
    expect(result.failures).toEqual([]);
    const relations = result.candidates.filter((draft) => draft.targetType === "relation");
    expect(relations).toHaveLength(2);
    expect(relations[0]!.validationErrors.map((error) => error.code)).toContain(
      "unknown_relation_type",
    );
    expect(relations[1]!.validationErrors.map((error) => error.code)).toContain("class_mismatch");
  });

  it("accepts bounded non-identifier predicates as candidates", () => {
    const result = parse({
      entities: [{ name: "Alice", class: "Person", quote: "Alice" }],
      relations: [],
      facts: [
        {
          subject: "Alice",
          predicate: "works.at",
          value: { type: "string", value: "Acme" },
          quote: "Acme",
        },
      ],
    });
    expect(result.failures).toEqual([]);
    const fact = result.candidates.find((draft) => draft.targetType === "fact")!;
    expect((fact.payload as FactPayload).predicate).toBe("works.at");
  });

  it("hashes evidence_spans into payload_hash", () => {
    const base = { class: "Person", class_id: 1, name: "Alice", properties: {} };
    const withSpan = {
      ...base,
      evidence_spans: [
        {
          document_version_id: "ver40",
          passage_public_id: "p60",
          passage_content_hash: sha256Hex(passage.content),
          quote: "Alice",
          start_offset: 0,
          end_offset: 5,
        },
      ],
    };
    expect(hashPayload("entity", base)).not.toBe(hashPayload("entity", withSpan));
  });
});
