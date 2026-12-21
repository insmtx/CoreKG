import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  DatasetValidationError,
  hashDatasetItems,
  parseEvaluationDataset,
} from "../src/domain/dataset.js";

const fixture = new URL("../eval/datasets/smoke.jsonl", import.meta.url);

describe("parseEvaluationDataset", () => {
  it("parses the checked-in fixture with all required fields", () => {
    const parsed = parseEvaluationDataset(readFileSync(fixture, "utf8"));
    expect(parsed.items).toHaveLength(4);
    expect(parsed.items[0]).toMatchObject({
      query: "报销标准是什么？",
      namespace_ids: ["NsDemo"],
      filters: {},
      gold_ids: ["PpGold1"],
      expected_evidence: ["EvGold1"],
    });
    expect(parsed.items[2]?.forbidden_ids).toEqual(["PpSecret"]);
    expect(parsed.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("skips blank lines and keeps source line numbers in errors", () => {
    const valid = '{"query":"q","namespace_ids":["Ns"],"filters":{},"gold_ids":[],"expected_evidence":[]}\n';
    const parsed = parseEvaluationDataset(`\n${valid}\n`);
    expect(parsed.items).toHaveLength(1);
    expect(() => parseEvaluationDataset(`${valid}\n{bad json}\n`)).toThrowError(
      DatasetValidationError,
    );
    try {
      parseEvaluationDataset(`${valid}\n{bad json}\n`);
    } catch (error) {
      expect(error).toBeInstanceOf(DatasetValidationError);
      expect((error as DatasetValidationError).lineNumber).toBe(3);
      expect((error as DatasetValidationError).message).toContain("line 3");
    }
  });

  it("rejects missing required keys and wrong types with line numbers", () => {
    const missingFilters =
      '{"query":"q","namespace_ids":["Ns"],"gold_ids":[],"expected_evidence":[]}\n';
    expect(() => parseEvaluationDataset(missingFilters)).toThrowError(/line 1:.*filters/);

    const badGold = JSON.stringify({
      query: "q",
      namespace_ids: ["Ns"],
      filters: {},
      gold_ids: "Pp1",
      expected_evidence: [],
    });
    expect(() => parseEvaluationDataset(badGold)).toThrowError(/line 1:.*gold_ids/);

    const badForbidden = JSON.stringify({
      query: "q",
      namespace_ids: ["Ns"],
      filters: {},
      gold_ids: [],
      expected_evidence: [],
      forbidden_ids: [1],
    });
    expect(() => parseEvaluationDataset(badForbidden)).toThrowError(/line 1:.*forbidden_ids/);
  });

  it("rejects an empty dataset", () => {
    expect(() => parseEvaluationDataset("\n\n")).toThrowError(/empty/);
  });

  it("hashes semantically identical datasets independently of whitespace or key order", () => {
    const first = parseEvaluationDataset(
      '{"query":"q","namespace_ids":["Ns"],"filters":{"b":2,"a":1},"gold_ids":[],"expected_evidence":[]}\n',
    );
    const second = parseEvaluationDataset(
      '{"namespace_ids":["Ns"],"filters":{"a":1,"b":2},"query":"q","gold_ids":[],"expected_evidence":[]}\n',
    );
    const changed = parseEvaluationDataset(
      '{"query":"other","namespace_ids":["Ns"],"filters":{"a":1,"b":2},"gold_ids":[],"expected_evidence":[]}\n',
    );
    expect(first.hash).toBe(second.hash);
    expect(first.hash).toBe(hashDatasetItems(first.items));
    expect(changed.hash).not.toBe(first.hash);
  });
});
