/** Retrieval/SSE/rate-limit benchmark over the demo stack. Emits one JSON report. */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const webUrl = (process.env.WEB_URL ?? "http://127.0.0.1:8088").replace(/\/+$/, "");
const email = process.env.ADMIN_EMAIL ?? process.env.BOOTSTRAP_ADMIN_EMAIL ?? "admin@corekg.local";
const password = process.env.ADMIN_PASSWORD ?? process.env.BOOTSTRAP_ADMIN_PASSWORD ?? "demo-password";
const chunks = Number(process.env.CHUNKS ?? 100_000);
const samples = Number(process.env.BENCH_SAMPLES ?? 30);
const pgContainer = process.env.PG_CONTAINER ?? "corekg-v3_postgres_1";
const pgUser = process.env.POSTGRES_USER ?? "corekg";
const pgDb = process.env.POSTGRES_DB ?? "corekg_v3";
const thresholds = { retrievalP95Ms: 2_000 };

// The seed gives each passage a unique hash; use it as the known-item query so
// keyword matching stays selective instead of hitting every synthetic chunk.
const topic = (n) => createHash("md5").update(String(n)).digest("hex");

async function send(path, { method = "GET", token, body } = {}) {
  const response = await fetch(`${webUrl}${path}`, {
    method,
    headers: {
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(120_000),
  });
  const payload = await response.json().catch(() => ({}));
  return { status: response.status, headers: response.headers, body: payload };
}

async function api(path, options) {
  // Seeding can idle the pooled keep-alive socket past nginx's timeout; retry a fresh one.
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await send(path, options);
    } catch (error) {
      if (attempt >= 2 || error?.cause?.code !== "UND_ERR_SOCKET") throw error;
    }
  }
}

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

const login = await api("/v3/auth/login/password", {
  method: "POST",
  body: { username: email, password },
});
if (login.body.jwt_token === undefined) throw new Error(`login failed: ${JSON.stringify(login.body)}`);
const token = login.body.jwt_token;

const spaces = await api("/v3/spaces", { token });
const space = spaces.body.items?.[0]?.id;
if (space === undefined) throw new Error("no space: run the acceptance script first");

// Seed the corpus into the same space so retrieval exercises the full index.
const sql = readFileSync(join(import.meta.dirname, "bench.sql"), "utf8");
const seeded = spawnSync(
  "podman",
  [
    "exec", "-i", pgContainer, "psql", "-U", pgUser, "-d", pgDb,
    "-v", `chunks=${chunks}`, "-v", `space_public_id=${space}`, "-f", "-",
  ],
  { input: sql, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
);
if (seeded.status !== 0) {
  throw new Error(`bench.sql failed: ${seeded.stderr || seeded.stdout}`);
}
const out = seeded.stdout;
const naturalPlan = out.slice(out.indexOf("NATURAL_PLAN"), out.indexOf("TUNED_PLAN"));
const tunedPlan = out.slice(out.indexOf("TUNED_PLAN"));
if (!tunedPlan.includes("QUERY PLAN")) throw new Error(`bench.sql produced no plan:\n${out}`);

// Warm up so the first timed sample is not a cold cache or first-touch plan.
for (const n of [1, 2, 3]) {
  const warmup = await api("/v3/retrieval/query", {
    method: "POST",
    token,
    body: { space_public_ids: [space], query: topic(n), top_k: 5 },
  });
  if ((warmup.body.items ?? []).length === 0) {
    throw new Error(`bench corpus is not retrievable (warmup ${n})`);
  }
}

const retrieval = [];
let retrievalFailures = 0;
for (let i = 0; i < samples; i += 1) {
  const started = performance.now();
  const response = await api("/v3/retrieval/query", {
    method: "POST",
    token,
    body: { space_public_ids: [space], query: topic(i + 1), top_k: 5 },
  });
  retrieval.push(performance.now() - started);
  if (response.status !== 200) retrievalFailures += 1;
}

const sseLatencies = [];
const sseFailures = [];
let sseOk = 0;
await Promise.all(
  Array.from({ length: 8 }, async () => {
    const started = performance.now();
    try {
      const response = await fetch(`${webUrl}/v3/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          messages: [{ role: "user", content: "bench" }],
          space_public_ids: [space],
          stream: true,
        }),
        signal: AbortSignal.timeout(120_000),
      });
      const text = await response.text();
      if (response.ok && text.trimEnd().endsWith("data: [DONE]")) {
        sseOk += 1;
      } else {
        sseFailures.push({ status: response.status, body: text.slice(0, 120) });
      }
    } catch {
      // A failed stream counts against the success rate.
    }
    sseLatencies.push(performance.now() - started);
  }),
);

// Force a low per-minute quota, then verify 429 carries retry-after.
await api("/v3/models/quotas", {
  method: "PUT",
  token,
  body: { scene: "embedding", requests_per_minute: 5, monthly_tokens: null, monthly_cost: null },
});
const limited = await Promise.all(
  Array.from({ length: 10 }, () =>
    api("/v3/embeddings", { method: "POST", token, body: { input: ["bench"] } }),
  ),
);
const rejected = limited.filter((response) => response.status === 429);
const rateLimited =
  rejected.length > 0 && rejected.every((response) => response.headers.get("retry-after") !== null);
await api("/v3/models/quotas", {
  method: "PUT",
  token,
  body: { scene: "embedding", requests_per_minute: null, monthly_tokens: null, monthly_cost: null },
});

const report = {
  chunks,
  retrievalP95Ms: Math.round(percentile(retrieval, 95)),
  retrievalMs: retrieval.map((ms) => Math.round(ms)),
  retrievalFailures,
  retrievalOk: retrievalFailures === 0 && percentile(retrieval, 95) <= thresholds.retrievalP95Ms,
  sseConcurrency: 8,
  sseSuccessRate: sseOk / 8,
  sseFailures,
  sseP95Ms: Math.round(percentile(sseLatencies, 95)),
  rateLimited,
  rateLimitStatuses: limited.map((response) => response.status),
  explain: tunedPlan,
  naturalPlan,
  indexOk:
    !/Seq Scan on chunk_vectors/.test(tunedPlan) &&
    /Index Scan using idx_chunk_vectors_hnsw/.test(tunedPlan),
};

console.log(JSON.stringify(report, null, 2));
process.exit(report.retrievalOk && report.rateLimited && report.indexOk ? 0 : 1);
