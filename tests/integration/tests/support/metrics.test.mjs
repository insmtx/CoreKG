import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import test from "node:test";
import {
  average,
  citationHit,
  containsFact,
  judgeAnswer,
  mrr,
  normalize,
  recallAtK,
  writeReport,
} from "./metrics.mjs";

test("normalizes width, case and punctuation", () => {
  assert.equal(normalize(" ＡＣＭＥ，2024 年。"), "acme2024年");
  assert.equal(normalize("4 小时"), "4小时");
});

test("matches facts across formatting", () => {
  assert.equal(containsFact("成立于 2018 年。", "2018"), true);
  assert.equal(containsFact("价格 99 美元", "99 美元"), true);
  assert.equal(containsFact("价格 98 美元", "99"), false);
});

test("computes recall at k", () => {
  const contents = ["hello 2018", "nothing", "99 美元", "2019 年"];
  assert.equal(recallAtK(["2018", "99 美元"], contents, 5), 1);
  assert.equal(recallAtK(["2018", "200 万元"], contents, 5), 0.5);
  assert.equal(recallAtK(["2018"], contents, 1), 1);
  assert.equal(recallAtK([], contents), 1);
});

test("computes MRR", () => {
  assert.equal(mrr(["b"], ["a", "b"]), 0.5);
  assert.equal(mrr(["a", "c"], ["a", "b", "c"]), (1 + 1 / 3) / 2);
  assert.equal(mrr(["missing"], ["a"]), 0);
});

test("checks citations by document public id", () => {
  assert.equal(citationHit([{ document_public_id: "doc-1" }], "doc-1"), true);
  assert.equal(citationHit([{ document_public_id: "doc-2" }], "doc-1"), false);
});

test("averages only finite values", () => {
  assert.equal(average([1, 3, null]), 2);
  assert.equal(average([null]), null);
});

test("returns null when the judge is unreachable", async () => {
  const score = await judgeAnswer({
    baseUrl: "http://127.0.0.1:1/v1",
    apiKey: "x",
    model: "m",
    question: "q",
    answer: "a",
    reference: "r",
    timeoutMs: 200,
  });
  assert.equal(score, null);
});

test("writes an effect report", () => {
  const path = writeReport("metrics-test", { ok: true });
  assert.match(path, /effect-report\.json$/);
  rmSync(path, { force: true });
});
