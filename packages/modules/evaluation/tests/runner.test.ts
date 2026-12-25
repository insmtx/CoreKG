import type { RetrievalItemResponse, RetrievalQueryResponse } from "@corekg/contracts";
import { describe, expect, it } from "vitest";
import { evaluationDatasetLineSchema, hashDatasetItems } from "../src/domain/dataset.js";
import { runEvaluation } from "../src/application/evaluation-runner.js";
import type {
  EvaluationRetrievalPort,
  EvaluationRetrievalRequest,
} from "../src/application/ports.js";
import { HttpRetrievalClient } from "../src/infrastructure/http-retrieval-client.js";

function retrievalItem(passage: string, score = 0.9): Extract<RetrievalItemResponse, { kind: "passage" }> {
  return {
    kind: "passage",
    passage_public_id: passage,
    document_public_id: `Dx-${passage}`,
    document_version_public_id: `Vx-${passage}`,
    namespace_id: "Ns",
    content: "content",
    content_type: "text",
    heading_path: [],
    page_start: 1,
    page_end: 1,
    scores: { recall: 0.1, rerank: score, final: score },
    evidence: [
      { public_id: `Ev-${passage}`, type: "document_passage", page: 1, block_id: `b-${passage}` },
    ],
  };
}

function response(items: RetrievalItemResponse[], tookMs = 7): RetrievalQueryResponse {
  return { mode: "semantic", degraded: [], took_ms: tookMs, trace_id: "trace", items };
}

function dataset() {
  const items = [
    evaluationDatasetLineSchema.parse({
      query: "q1",
      namespace_ids: ["Ns"],
      filters: { dept: "finance" },
      gold_ids: ["Pp1"],
      expected_evidence: ["Ev-Pp1"],
    }),
    evaluationDatasetLineSchema.parse({
      query: "q2",
      namespace_ids: ["Ns"],
      filters: {},
      gold_ids: [],
      expected_evidence: [],
      forbidden_ids: ["PpSecret"],
    }),
  ];
  return { items, hash: hashDatasetItems(items) };
}

describe("runEvaluation", () => {
  it("runs through an injected retrieval port and returns a deterministic report shape", async () => {
    const { items, hash } = dataset();
    const requests: EvaluationRetrievalRequest[] = [];
    const port: EvaluationRetrievalPort = {
      async query(request) {
        requests.push(request);
        if (request.query === "q1") {
          return response([retrievalItem("Pp1")], 11);
        }
        return response([retrievalItem("PpSecret")], 13);
      },
    };
    const clocks = () => {
      let tick = 0;
      return {
        now: () => new Date("2026-12-18T00:00:00.000Z"),
        monotonic: () => {
          tick += 5;
          return tick;
        },
      };
    };
    const firstClock = clocks();
    const first = await runEvaluation({
      port,
      items,
      datasetHash: hash,
      datasetVersion: "v1",
      now: firstClock.now,
      monotonic: firstClock.monotonic,
    });
    const secondClock = clocks();
    const second = await runEvaluation({
      port,
      items,
      datasetHash: hash,
      datasetVersion: "v1",
      now: secondClock.now,
      monotonic: secondClock.monotonic,
    });

    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(requests).toHaveLength(4);
    expect(requests[0]).toEqual({
      query: "q1",
      namespaceIds: ["Ns"],
      filters: { dept: "finance" },
      topK: 10,
    });
    expect(first.schemaVersion).toBe(1);
    expect(first.generatedAt).toBe("2026-12-18T00:00:00.000Z");
    expect(first.dataset).toEqual({
      version: "v1",
      hash,
      itemCount: 2,
      evaluatedCount: 2,
    });
    expect(first.config).toEqual({ topK: 10, limit: null });
    expect(first.metrics.recallAt10).toBe(1);
    expect(first.metrics.ndcgAt10).toBe(1);
    expect(first.metrics.evidenceCitationAccuracy).toBe(1);
    expect(first.metrics.permissionLeakageCount).toBe(1);
    expect(first.metrics.permissionLeakageRate).toBe(0.5);
    expect(first.details).toHaveLength(2);
    expect(first.details[0]?.retrieved[0]).toMatchObject({
      rank: 1,
      passagePublicId: "Pp1",
      score: 0.9,
      evidenceIds: ["Ev-Pp1", "b-Pp1"],
    });
    expect(first.details[0]?.retrievalTookMs).toBe(11);
    expect(first.details[0]?.durationMs).toBeGreaterThan(0);
    expect(first.durationMs).toBeGreaterThan(0);
  });

  it("supports limiting the run to a small subset", async () => {
    const { items, hash } = dataset();
    let calls = 0;
    const port: EvaluationRetrievalPort = {
      async query() {
        calls += 1;
        return response([retrievalItem("Pp1")]);
      },
    };
    const report = await runEvaluation({
      port,
      items,
      datasetHash: hash,
      limit: 1,
      monotonic: () => 0,
      now: () => new Date("2026-12-18T00:00:00.000Z"),
    });
    expect(calls).toBe(1);
    expect(report.dataset.itemCount).toBe(2);
    expect(report.dataset.evaluatedCount).toBe(1);
    expect(report.config.limit).toBe(1);
    expect(report.details).toHaveLength(1);
  });
});

describe("HttpRetrievalClient", () => {
  it("calls the 4.1 endpoint with bearer auth and a valid contract body", async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fakeFetch: typeof fetch = async (url, init) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify(response([retrievalItem("Pp1")])), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    const client = new HttpRetrievalClient({
      baseUrl: "http://corekg.test/",
      token: "secret-token",
      fetch: fakeFetch,
    });
    const result = await client.query({
      query: "q1",
      namespaceIds: ["Ns"],
      filters: { dept: "finance" },
      topK: 10,
    });
    expect(result.items).toHaveLength(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("http://corekg.test/v3/retrieval/query");
    const headers = calls[0]?.init?.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer secret-token");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      namespace_ids: ["Ns"],
      query: "q1",
      top_k: 10,
      include_evidence: true,
    });
  });

  it("throws on non-2xx responses", async () => {
    const client = new HttpRetrievalClient({
      baseUrl: "http://corekg.test",
      token: "secret-token",
      fetch: async () => new Response("denied", { status: 401 }),
    });
    await expect(
      client.query({ query: "q", namespaceIds: ["Ns"], filters: {}, topK: 10 }),
    ).rejects.toThrow(/HTTP 401/);
  });
});
