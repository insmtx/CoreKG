import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { before, after } from "node:test";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../config.mjs";
import { multipart, poll } from "./support/client.mjs";
import { createContext, uniqueName, waitForVersion } from "./support/context.mjs";
import {
  average,
  citationHit,
  containsFact,
  judgeAnswer,
  mrr,
  recallAtK,
  writeReport,
} from "./support/metrics.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURES = join(ROOT, "fixtures");
const EXPECTATIONS = JSON.parse(readFileSync(join(FIXTURES, "expectations.json"), "utf8"));
const CORPUS = ["company.md", "product.md", "people.md", "policy.md", "project.md"];

const config = loadConfig();
const thresholds = config.effect.thresholds;

let ctx;
let namespaceId;
let documents = new Map();
let report = {};
const judgeScores = [];

before(async () => {
  ctx = await createContext({ prefix: "Effect" });
  namespaceId = ctx.namespaceId;
  for (const name of CORPUS) {
    const uploaded = await ctx.client.post(
      "/v3/documents",
      multipart(
        { namespace_id: namespaceId },
        { name, mime: "text/markdown", body: readFileSync(join(FIXTURES, "corpus", name), "utf8") },
      ),
      { raw: true },
    );
    documents.set(name, uploaded.document.id);
  }
  for (const id of documents.values()) await waitForVersion(ctx.client, id);
});

after(() => {
  report.thresholds = thresholds;
  report.judge = { average: average(judgeScores), scores: judgeScores };
  const path = writeReport(ctx?.config.runId ?? "effect", report);
  console.log(`effect report: ${path}`);
});

async function retrieve(query) {
  const result = await ctx.client.post("/v3/retrieval/query", {
    namespace_ids: [namespaceId],
    query,
    top_k: 5,
    include_evidence: true,
  });
  return result.items.map((item) => item.content);
}

test("retrieval reaches the recall and MRR thresholds", async () => {
  const recalls = [];
  const ranks = [];
  for (const item of EXPECTATIONS.retrieval) {
    const contents = await retrieve(item.query);
    recalls.push(recallAtK([item.marker], contents, 5));
    ranks.push(mrr([item.marker], contents));
  }
  report.retrieval = { recalls, ranks };
  assert.ok(
    average(recalls) >= thresholds.retrievalRecall,
    `Recall@5 ${average(recalls).toFixed(2)} < ${thresholds.retrievalRecall}`,
  );
  assert.ok(
    average(ranks) >= thresholds.retrievalMrr,
    `MRR ${average(ranks).toFixed(2)} < ${thresholds.retrievalMrr}`,
  );
});

test("answers carry the expected fact and cite the source document", async () => {
  const facts = [];
  const citations = [];
  const answers = [];
  for (const item of EXPECTATIONS.qa) {
    const answer = await ctx.client.post("/v3/chat/completions", {
      messages: [{ role: "user", content: item.question }],
      namespace_ids: [namespaceId],
    });
    const text = answer.choices?.[0]?.message?.content ?? "";
    const hit = containsFact(text, item.fact);
    const cited = citationHit(answer.references ?? [], documents.get(item.document));
    facts.push(hit ? 1 : 0);
    citations.push(cited ? 1 : 0);
    answers.push({ question: item.question, answer: text, fact: hit, citation: cited });

    if (config.judge.enabled) {
      const score = await judgeAnswer({
        baseUrl: config.judge.baseUrl,
        apiKey: config.judge.apiKey,
        model: config.judge.model,
        question: item.question,
        answer: text,
        reference: readFileSync(join(FIXTURES, "corpus", item.document), "utf8"),
      });
      if (score !== null) judgeScores.push(score);
    }
  }
  report.qa = { facts, citations, answers };
  assert.ok(
    average(facts) >= thresholds.qaFact,
    `fact coverage ${average(facts).toFixed(2)} < ${thresholds.qaFact}`,
  );
  assert.ok(
    average(citations) >= thresholds.qaCitation,
    `citation coverage ${average(citations).toFixed(2)} < ${thresholds.qaCitation}`,
  );
});

test("rerank orders the relevant passage first", async () => {
  const relevant = "Atlas 2.0 于 2024 年 3 月发布，标准版价格为每月 99 美元。";
  const documentsList = ["今天天气不错。", relevant, "团队每周五举行技术分享会。"];
  const ranked = await ctx.client.post("/v3/rerank", {
    query: "Atlas 标准版多少钱",
    documents: documentsList,
    top_n: 3,
  });
  const top = ranked.results?.[0];
  assert.equal(top?.index, 1, `rerank top index ${top?.index}`);
  assert.equal(typeof top?.relevance_score, "number");
  report.rerank = { top: top?.index, score: top?.relevance_score };
});

test("extraction recalls the seeded entities and relation", async () => {
  const graph = await ctx.client.post("/v3/graphs", {
    name: uniqueName("EffectGraph"),
    template: {
      tags: [{ name: "组织" }, { name: "人物" }, { name: "地点" }],
      edges: [
        { name: "合作伙伴", source: "组织", target: "组织" },
        { name: "创始人", source: "组织", target: "人物" },
        { name: "位于", source: "组织", target: "地点" },
      ],
    },
  });
  const graphSpace = graph.namespace_id;
  assert.ok(typeof graphSpace === "string" && graphSpace !== "", "graph has a namespace");

  const uploaded = await ctx.client.post(
    "/v3/documents",
    multipart(
      { namespace_id: graphSpace },
      { name: "company.md", mime: "text/markdown", body: readFileSync(join(FIXTURES, "corpus", "company.md"), "utf8") },
    ),
    { raw: true },
  );
  await waitForVersion(ctx.client, uploaded.document.id);

  const triggered = await ctx.client.post(`/v3/graphs/${graph.public_id}/extractions`, {
    document_ids: [uploaded.document.id],
  });
  const runId = triggered.items?.[0]?.public_id;
  assert.ok(runId !== undefined, "extraction run was not created");

  const run = await poll(
    async () => {
      const current = await ctx.client.get(`/v3/extractions/${runId}`);
      if (current.status === "failed" || current.status === "budget_exceeded") {
        throw new Error(`extraction ${current.status}: ${current.error}`);
      }
      return current.status === "succeeded" ? current : undefined;
    },
    { label: "extraction run", timeoutMs: 300_000 },
  );
  const candidates = await ctx.client.get(`/v3/extractions/${runId}/candidates`);
  const entities = candidates.items.filter((item) => item.target_type === "entity");
  const relations = candidates.items.filter((item) => item.target_type === "relation");
  const expected = EXPECTATIONS.extraction;
  const entityNames = entities.map((item) => item.payload?.name ?? "").join(" ");
  const relationNames = relations
    .map((item) => `${item.payload?.subject_name ?? ""} ${item.payload?.type_name ?? item.payload?.type ?? ""} ${item.payload?.object_name ?? ""}`)
    .join(" ");

  const entityHits = expected.entities.filter((item) => entityNames.includes(item.name));
  const relationHit = expected.relations.some(
    (item) => relationNames.includes(item.subject) && relationNames.includes(item.object),
  );
  const recall = entityHits.length / expected.entities.length;
  report.extraction = { run: run.public_id, entityRecall: recall, relationHit, candidates: candidates.items.length };
  assert.ok(
    recall >= thresholds.extractionRecall,
    `entity recall ${recall.toFixed(2)} < ${thresholds.extractionRecall} (${entityNames})`,
  );
  assert.ok(relationHit, `relation not recalled (${relationNames})`);
  assert.ok(relations.length > 0, "no relation candidates");
});

test("excel question answering returns the aggregate row", async () => {
  const uploaded = await ctx.client.post(
    "/v3/documents",
    multipart(
      { namespace_id: namespaceId },
      {
        name: "products.xlsx",
        mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        body: readFileSync(join(FIXTURES, "products.xlsx")),
      },
    ),
    { raw: true },
  );
  await waitForVersion(ctx.client, uploaded.document.id, { indexed: false });
  const sheets = await ctx.client.get(`/v3/excel/sheets?document_id=${uploaded.document.id}`);
  assert.ok(sheets.items.length > 0, "no sheets");
  const asked = await ctx.client.post("/v3/excel/ask", {
    namespace_id: namespaceId,
    sheet_ids: [sheets.items[0].id],
    question: EXPECTATIONS.excel.question,
  });
  const serialized = JSON.stringify(asked.rows ?? []);
  report.excel = { sql: asked.sql, rows: asked.rows };
  assert.ok(
    serialized.includes(EXPECTATIONS.excel.fact) || containsFact(asked.answer ?? "", EXPECTATIONS.excel.fact),
    `excel answer ${EXPECTATIONS.excel.fact} missing: ${serialized} ${asked.answer}`,
  );
});
