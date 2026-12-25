import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { multipart, poll } from "./support/client.mjs";
import { createContext, uniqueName } from "./support/context.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURES = join(ROOT, "fixtures");
const COMPOSE_FILE = join(ROOT, "compose.yaml");
const missingEnv = ["BASE_URL", "ADMIN_EMAIL", "ADMIN_PASSWORD"].filter(
  (key) => (process.env[key] ?? "").trim() === "",
);
const skip =
  missingEnv.length > 0
    ? `missing test env: ${missingEnv.join(", ")}`
    : process.env.T_PROJECT === undefined
      ? "T_PROJECT is required; run this suite through run.mjs"
      : false;

let ctx;
let compose;

before(async () => {
  if (skip !== false) return;
  ctx = await createContext({ prefix: "Pipeline" });
});

after(() => {
  if (skip === false) assert.ok(ctx !== undefined, "context was created");
});

function composeCommand() {
  if (compose !== undefined) return compose;
  for (const command of [["docker", "compose"], ["podman", "compose"]]) {
    const result = spawnSync(command[0], [...command.slice(1), "version"], {
      stdio: "ignore",
    });
    if (result.status === 0) {
      compose = command;
      return compose;
    }
  }
  throw new Error("docker compose or podman compose is required");
}

function sql(query) {
  const command = composeCommand();
  const args = [
    ...command.slice(1),
    "-p",
    process.env.T_PROJECT,
    "-f",
    COMPOSE_FILE,
    "exec",
    "-T",
    "-e",
    `PGPASSWORD=${process.env.T_POSTGRES_PASSWORD ?? ""}`,
    "postgres",
    "psql",
    "-U",
    process.env.T_POSTGRES_USER ?? "corekg",
    "-d",
    process.env.T_POSTGRES_DB ?? "",
    "-t",
    "-A",
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    query,
  ];
  const result = spawnSync(command[0], args, {
    encoding: "utf8",
    timeout: 30_000,
  });
  if (result.status !== 0) {
    throw new Error(`psql failed: ${result.stderr || result.stdout || result.error?.message}`);
  }
  return result.stdout.trim();
}

const literal = (value) => `'${String(value).replaceAll("'", "''")}'`;

async function runIdForVersion(versionPublicId) {
  return poll(
    async () => {
      const raw = sql(
        `select r.public_id from pipeline_runs r
         join document_versions v on v.id = r.document_version_id
         where v.public_id = ${literal(versionPublicId)}
         order by r.id desc limit 1`,
      );
      return raw === "" ? undefined : raw.split("\n")[0].trim();
    },
    { label: `run for version ${versionPublicId}`, timeoutMs: 30_000 },
  );
}

async function waitForRun(runId, namespaceId) {
  return poll(
    async () => {
      const run = await ctx.client.get(
        `/v3/pipeline-runs/${encodeURIComponent(runId)}?namespace_id=${namespaceId}`,
      );
      return run.status === "succeeded" || run.status === "failed" || run.status === "canceled"
        ? run
        : undefined;
    },
    { label: `pipeline run ${runId}`, timeoutMs: 180_000 },
  );
}

async function upload(namespaceId, name, mime, body) {
  return ctx.client.post(
    "/v3/documents",
    multipart({ namespace_id: namespaceId }, { name, mime, body }),
    { raw: true },
  );
}

test("text ingest runs parser, index, publish and becomes retrievable", { skip }, async () => {
  const namespace = await ctx.createNamespace(uniqueName("PipelineText"));
  const marker = `pipeline-text-marker-${Date.now()}`;
  const uploaded = await upload(
    namespace.id,
    "pipeline.txt",
    "text/plain",
    `pipeline ingest\n${marker}\n`,
  );
  const runId = await runIdForVersion(uploaded.version.id);
  const run = await waitForRun(runId, namespace.id);
  assert.equal(run.status, "succeeded", `run failed: ${JSON.stringify(run)}`);
  assert.deepEqual(
    run.steps.map((step) => step.kind),
    ["parser", "index", "publisher"],
  );
  assert.deepEqual(
    run.steps.map((step) => step.plugin),
    ["parser-router", "passage.index", "passage.publish"],
  );
  assert.ok(run.steps.every((step) => step.status === "succeeded"));

  const detail = await ctx.client.get(`/v3/documents/${uploaded.document.id}`);
  const version = detail.versions.find((item) => item.id === uploaded.version.id);
  assert.ok(version !== undefined, "uploaded version missing");
  assert.equal(version.parse_status, "parsed");
  assert.equal(version.index_status, "indexed");
  assert.notEqual(detail.document.current_version_id, null);

  const retrieval = await ctx.client.post("/v3/retrieval/query", {
    namespace_ids: [namespace.id],
    query: marker,
    top_k: 5,
  });
  assert.ok(
    retrieval.items.some((item) => item.content.includes(marker)),
    "pipeline-indexed text was not retrievable",
  );
});

test("excel ingest runs parser and publish without index and switches current version", { skip }, async () => {
  const namespace = await ctx.createNamespace(uniqueName("PipelineExcel"));
  const uploaded = await upload(
    namespace.id,
    "products.xlsx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    readFileSync(join(FIXTURES, "products.xlsx")),
  );
  const runId = await runIdForVersion(uploaded.version.id);
  const run = await waitForRun(runId, namespace.id);
  assert.equal(run.status, "succeeded", `run failed: ${JSON.stringify(run)}`);
  assert.deepEqual(
    run.steps.map((step) => step.kind),
    ["parser", "publisher"],
  );
  assert.deepEqual(
    run.steps.map((step) => step.plugin),
    ["parser-router", "excel.publish"],
  );
  assert.ok(run.steps.every((step) => step.status === "succeeded"));

  const detail = await ctx.client.get(`/v3/documents/${uploaded.document.id}`);
  const version = detail.versions.find((item) => item.id === uploaded.version.id);
  assert.ok(version !== undefined, "uploaded version missing");
  assert.equal(version.parse_status, "parsed");
  assert.equal(version.index_status, "indexed");
  assert.notEqual(detail.document.current_version_id, null);

  const currentVersion = sql(
    `select v.public_id from documents d
     join document_versions v on v.id = d.current_version_id
     where d.public_id = ${literal(uploaded.document.id)}`,
  );
  assert.equal(currentVersion, uploaded.version.id);
});

test("reparse creates a new run, preserves history and honors the idempotency key", { skip }, async () => {
  const namespace = await ctx.createNamespace(uniqueName("PipelineReparse"));
  const uploaded = await upload(
    namespace.id,
    "reparse.txt",
    "text/plain",
    "pipeline single path reparse\n",
  );
  const firstRunId = await runIdForVersion(uploaded.version.id);
  const firstRun = await waitForRun(firstRunId, namespace.id);
  assert.equal(firstRun.status, "succeeded", `first run failed: ${JSON.stringify(firstRun)}`);

  const idempotencyKey = `reparse-${Date.now()}`;
  const reparsed = await ctx.client.post(`/api/file/${uploaded.document.id}/reparse`, {
    idempotency_key: idempotencyKey,
  });
  assert.equal(reparsed.version_id, uploaded.version.id);
  assert.notEqual(reparsed.run_id, firstRunId, "reparse must create a new run");
  const secondRun = await waitForRun(reparsed.run_id, namespace.id);
  assert.equal(secondRun.status, "succeeded", `reparse run failed: ${JSON.stringify(secondRun)}`);

  // Same idempotency key returns the same run instead of creating a third one.
  const repeated = await ctx.client.post(`/api/file/${uploaded.document.id}/reparse`, {
    idempotency_key: idempotencyKey,
  });
  assert.equal(repeated.run_id, reparsed.run_id);

  // Both runs stay visible via the API; the old run keeps its terminal state.
  const history = await ctx.client.get(
    `/v3/pipeline-runs?namespace_id=${namespace.id}&document_id=${uploaded.document.id}&limit=100`,
  );
  const ids = history.items.map((item) => item.id);
  assert.ok(ids.includes(firstRunId), "first run missing from run history");
  assert.ok(ids.includes(reparsed.run_id), "reparse run missing from run history");
  const archived = await ctx.client.get(
    `/v3/pipeline-runs/${firstRunId}?namespace_id=${namespace.id}`,
  );
  assert.equal(archived.status, "succeeded");
});
