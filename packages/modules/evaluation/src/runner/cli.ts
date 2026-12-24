#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseEvaluationDataset } from "../domain/dataset.js";
import { evaluateGate, type GateThresholds } from "../domain/gate.js";
import type { EvaluationReport } from "../domain/report.js";
import { runEvaluation } from "../application/evaluation-runner.js";
import type { RetrievalMode } from "../application/ports.js";
import { HttpRetrievalClient } from "../infrastructure/http-retrieval-client.js";

export interface CliDeps {
  fetch?: typeof fetch;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
  now?: () => Date;
  monotonic?: () => number;
}

const USAGE = `corekg-eval

用法:
  corekg-eval --dataset <file.jsonl> --base-url <url> --token <token> --out <report.json>
    [--baseline <baseline-report.json>] [--dataset-version <version>]
    [--limit <n>] [--top-k <n>] [--mode <semantic|exact|fast|adaptive|agentic>]
    [--max-recall-drop <fraction>] [--max-permission-leakage <count>]

环境变量: COREKG_API_BASE_URL, COREKG_API_KEY`;

export async function main(
  argv: string[],
  deps: CliDeps = {},
): Promise<number> {
  const out = deps.stdout ?? ((line: string) => console.log(line));
  const err = deps.stderr ?? ((line: string) => console.error(line));
  let flags: Map<string, string>;
  try {
    flags = parseFlags(argv);
  } catch (error) {
    err(error instanceof Error ? error.message : String(error));
    return 1;
  }
  if (flags.has("--help")) {
    out(USAGE);
    return 0;
  }
  const datasetPath = flags.get("--dataset");
  const outPath = flags.get("--out");
  const baseUrl = flags.get("--base-url") ?? process.env.COREKG_API_BASE_URL;
  const token = flags.get("--token") ?? process.env.COREKG_API_KEY;
  if (
    datasetPath === undefined ||
    outPath === undefined ||
    baseUrl === undefined ||
    token === undefined
  ) {
    err(USAGE);
    return 1;
  }

  try {
    const dataset = parseEvaluationDataset(readFileSync(datasetPath, "utf8"));
    const client = new HttpRetrievalClient({
      baseUrl,
      token,
      ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
    });
    const limit = optionalInteger(flags.get("--limit"), "--limit");
    const topK = optionalInteger(flags.get("--top-k"), "--top-k");
    const mode = optionalMode(flags.get("--mode"));
    const report = await runEvaluation({
      port: client,
      items: dataset.items,
      datasetHash: dataset.hash,
      datasetVersion: flags.get("--dataset-version") ?? "unversioned",
      ...(limit === undefined ? {} : { limit }),
      ...(topK === undefined ? {} : { topK }),
      ...(mode === undefined ? {} : { mode }),
      ...(deps.now === undefined ? {} : { now: deps.now }),
      ...(deps.monotonic === undefined ? {} : { monotonic: deps.monotonic }),
    });
    mkdirSync(dirname(resolve(outPath)), { recursive: true });
    writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");

    const baselinePath = flags.get("--baseline");
    if (baselinePath === undefined) {
      return 0;
    }
    const baseline = readBaseline(baselinePath);
    const thresholds: Partial<GateThresholds> = {};
    const recallDrop = optionalNumber(
      flags.get("--max-recall-drop"),
      "--max-recall-drop",
    );
    const maxLeakage = optionalNumber(
      flags.get("--max-permission-leakage"),
      "--max-permission-leakage",
    );
    if (recallDrop !== undefined) {
      thresholds.maxRecallAt10Drop = recallDrop;
    }
    if (maxLeakage !== undefined) {
      thresholds.maxPermissionLeakage = maxLeakage;
    }
    const gate = evaluateGate(report, baseline, thresholds);
    out(JSON.stringify(gate, null, 2));
    return gate.passed ? 0 : 1;
  } catch (error) {
    err(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

function parseFlags(argv: string[]): Map<string, string> {
  const flags = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) {
      continue;
    }
    if (arg === "--help") {
      flags.set(arg, "true");
      continue;
    }
    if (!arg.startsWith("--")) {
      throw new Error(`unexpected argument: ${arg}`);
    }
    const equals = arg.indexOf("=");
    if (equals > 0) {
      flags.set(arg.slice(0, equals), arg.slice(equals + 1));
      continue;
    }
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`missing value for ${arg}`);
    }
    flags.set(arg, value);
    index += 1;
  }
  return flags;
}

function optionalInteger(value: string | undefined, flag: string): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${flag} must be a positive integer`);
  }
  return parsed;
}

function optionalNumber(value: string | undefined, flag: string): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`${flag} must be a finite number`);
  }
  return parsed;
}

const RETRIEVAL_MODES = ["semantic", "exact", "fast", "adaptive", "agentic"] as const;

function optionalMode(value: string | undefined): RetrievalMode | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!(RETRIEVAL_MODES as readonly string[]).includes(value)) {
    throw new Error(`--mode must be one of ${RETRIEVAL_MODES.join(", ")}`);
  }
  return value as RetrievalMode;
}

function readBaseline(path: string): EvaluationReport {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    typeof (parsed as { metrics?: unknown }).metrics !== "object" ||
    (parsed as { metrics?: unknown }).metrics === null
  ) {
    throw new Error("invalid baseline report: missing metrics");
  }
  return parsed as EvaluationReport;
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(resolve(entry)).href) {
  void main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
