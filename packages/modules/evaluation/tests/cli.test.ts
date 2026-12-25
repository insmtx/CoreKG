import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RetrievalQueryResponse } from "@corekg/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "../src/runner/cli.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "corekg-eval-"));
  tempDirs.push(dir);
  return dir;
}

function fakeFetch(passage: string): typeof fetch {
  return async () => {
    const payload: RetrievalQueryResponse = {
      mode: "semantic",
      degraded: [],
      took_ms: 5,
      trace_id: "trace",
      items: [
        {
          kind: "passage",
          passage_public_id: passage,
          document_public_id: "Dx1",
          document_version_public_id: "Vx1",
          namespace_id: "Ns",
          content: "content",
          content_type: "text",
          heading_path: [],
          page_start: 1,
          page_end: 1,
          scores: { recall: 0.1, rerank: 0.9, final: 0.9 },
          evidence: [
            { public_id: "Ev1", type: "document_passage", page: 1, block_id: "b1" },
          ],
        },
      ],
    };
    return new Response(JSON.stringify(payload), { status: 200 });
  };
}

describe("evaluation CLI", () => {
  it("writes report.json and exits 0 when no baseline is given", async () => {
    const dir = tempDir();
    const datasetPath = join(dir, "dataset.jsonl");
    const reportPath = join(dir, "report.json");
    writeFileSync(
      datasetPath,
      `${JSON.stringify({
        query: "q",
        namespace_ids: ["Ns"],
        filters: {},
        gold_ids: ["Pp1"],
        expected_evidence: ["Ev1"],
      })}\n`,
    );
    const stdout: string[] = [];
    const code = await main(
      [
        "--dataset",
        datasetPath,
        "--base-url",
        "http://corekg.test",
        "--token",
        "token",
        "--out",
        reportPath,
        "--dataset-version",
        "v1",
      ],
      {
        fetch: fakeFetch("Pp1"),
        stdout: (line) => stdout.push(line),
        stderr: (line) => stdout.push(line),
        now: () => new Date("2026-12-18T00:00:00.000Z"),
        monotonic: () => 0,
      },
    );
    expect(code).toBe(0);
    const report = JSON.parse(readFileSync(reportPath, "utf8")) as {
      dataset: { version: string };
      metrics: { recallAt10: number };
    };
    expect(report.dataset.version).toBe("v1");
    expect(report.metrics.recallAt10).toBe(1);
  });

  it("exits nonzero when the baseline gate blocks", async () => {
    const dir = tempDir();
    const datasetPath = join(dir, "dataset.jsonl");
    const reportPath = join(dir, "report.json");
    const baselinePath = join(dir, "baseline.json");
    writeFileSync(
      datasetPath,
      `${JSON.stringify({
        query: "q",
        namespace_ids: ["Ns"],
        filters: {},
        gold_ids: ["Pp1"],
        expected_evidence: ["Ev1"],
        forbidden_ids: ["PpSecret"],
      })}\n`,
    );
    const baseline = {
      metrics: { recallAt10: 1, permissionLeakageCount: 0 },
    };
    writeFileSync(baselinePath, JSON.stringify(baseline));
    const stdout: string[] = [];
    const code = await main(
      [
        "--dataset",
        datasetPath,
        "--base-url",
        "http://corekg.test",
        "--token",
        "token",
        "--out",
        reportPath,
        "--baseline",
        baselinePath,
      ],
      {
        fetch: fakeFetch("PpSecret"),
        stdout: (line) => stdout.push(line),
        stderr: (line) => stdout.push(line),
        now: () => new Date("2026-12-18T00:00:00.000Z"),
        monotonic: () => 0,
      },
    );
    expect(code).toBe(1);
    const gate = JSON.parse(stdout.join("\n")) as {
      passed: boolean;
      failures: Array<{ code: string }>;
    };
    expect(gate.passed).toBe(false);
    expect(gate.failures.map((failure) => failure.code)).toContain("permission_leakage");
  });

  it("passes --mode to the retrieval request", async () => {
    const dir = tempDir();
    const datasetPath = join(dir, "dataset.jsonl");
    const reportPath = join(dir, "report.json");
    writeFileSync(
      datasetPath,
      `${JSON.stringify({
        query: "q",
        namespace_ids: ["Ns"],
        filters: {},
        gold_ids: ["Pp1"],
        expected_evidence: ["Ev1"],
      })}\n`,
    );
    let sentBody: Record<string, unknown> = {};
    const fetchImpl: typeof fetch = async (_input, init) => {
      sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return fakeFetch("Pp1")(_input, init);
    };
    const code = await main(
      [
        "--dataset",
        datasetPath,
        "--base-url",
        "http://corekg.test",
        "--token",
        "token",
        "--out",
        reportPath,
        "--mode",
        "exact",
      ],
      {
        fetch: fetchImpl,
        stdout: () => undefined,
        stderr: () => undefined,
        now: () => new Date("2026-12-18T00:00:00.000Z"),
        monotonic: () => 0,
      },
    );
    expect(code).toBe(0);
    expect(sentBody.mode).toBe("exact");
  });
});
