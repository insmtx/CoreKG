import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, pickPort, validateConfig } from "./config.mjs";

const ROOT = dirname(fileURLToPath(import.meta.url));
const ARTIFACTS = join(ROOT, ".artifacts");
const ENV_FILE = join(ROOT, ".env");

const SUITES = {
  smoke: "tests/smoke.test.mjs",
  edge: "tests/edge.test.mjs",
  pipeline: "tests/pipeline.test.mjs",
  effect: "tests/effect.test.mjs",
  storage: "tests/storage.test.mjs",
  memory: "tests/memory.test.mjs",
  query: "tests/query.test.mjs",
  "plugin-runtime": "tests/plugin-runtime.test.mjs",
  "smart-import": "tests/smart-import.test.mjs",
  interaction: "tests/interaction.test.mjs",
  ui: "tests/ui.test.mjs",
};
const ORDER = [
  "smoke",
  "edge",
  "storage",
  "memory",
  "query",
  "plugin-runtime",
  "smart-import",
  "pipeline",
  "effect",
  "interaction",
  "ui",
];

function parseArgs(argv) {
  const options = { check: false, keep: false, all: false, only: null, help: false };
  for (const arg of argv) {
    if (arg === "--check") options.check = true;
    else if (arg === "--keep") options.keep = true;
    else if (arg === "--all") options.all = true;
    else if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg.startsWith("--only=")) options.only = arg.slice("--only=".length).split(",").filter(Boolean);
    else throw new Error(`unknown argument: ${arg}`);
  }
  return options;
}

function usage() {
  console.log(`Usage: node run.mjs [--check] [--only=smoke,edge,...] [--all] [--keep]

Required in .env or the environment:
  MODEL_BASE_URL, MODEL_API_KEY,
  MODEL_QA_MODEL, MODEL_EMBEDDING_MODEL, MODEL_RERANK_MODEL, MODEL_EXTRACTION_MODEL

Optional:
  MINERU_ENDPOINT, EFFECT_ENABLED, UI_ENABLED, JUDGE_* (see .env.example)

--check   validate config only
--only=   run selected suites
--all     keep running after smoke fails
--keep    do not destroy the stack; prints the URL and credentials`);
}

function loadEnvFile() {
  if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
}

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: ROOT, stdio: "inherit", ...options });
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve({ code: code ?? 1, signal }));
  });
}

function capture(command, args, env) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.once("error", (error) => resolve(`${error.message}\n`));
    child.once("exit", () => resolve(output));
  });
}

async function detectCompose() {
  for (const command of [["docker", "compose"], ["podman", "compose"]]) {
    const result = await new Promise((resolve) => {
      const child = spawn(command[0], [...command.slice(1), "version"], { stdio: "ignore" });
      child.once("error", () => resolve(false));
      child.once("exit", (code) => resolve(code === 0));
    });
    if (result) return command;
  }
  throw new Error("docker compose or podman compose is required");
}

function randomId() {
  return `${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
}

function hostAllowlist(config) {
  const hosts = new Set();
  for (const scene of Object.values(config.scenes)) {
    try {
      hosts.add(new URL(scene.baseUrl).hostname);
    } catch {
      // validateConfig already reported the bad URL
    }
  }
  if (config.judge.enabled) {
    try {
      hosts.add(new URL(config.judge.baseUrl).hostname);
    } catch {
      // reported by validateConfig
    }
  }
  return [...hosts].join(",");
}

async function waitFor(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let last = "no response";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (response.status === 401 || response.status === 403 || response.ok) return;
      last = `HTTP ${response.status}`;
    } catch (error) {
      last = error.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  throw new Error(`timeout waiting for ${url}: ${last}`);
}

function suiteList(options, config) {
  if (options.only !== null) {
    for (const name of options.only) {
      if (!(name in SUITES)) throw new Error(`unknown suite: ${name}`);
    }
    return options.only;
  }
  return ORDER.filter((name) => {
    if (name === "effect") return config.effect.enabled;
    if (name === "ui") return config.ui.enabled;
    return true;
  });
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    usage();
    return 0;
  }
  loadEnvFile();
  const config = loadConfig();
  const errors = validateConfig(config);
  if (options.check) {
    if (errors.length > 0) {
      for (const error of errors) console.error(`config error: ${error}`);
      return 1;
    }
    console.log("config ok");
    return 0;
  }
  if (errors.length > 0) {
    for (const error of errors) console.error(`config error: ${error}`);
    console.error("copy tests/integration/.env.example to tests/integration/.env and fill it in");
    return 1;
  }
  if (!config.ui.enabled) {
    console.log("UI disabled (UI_ENABLED=false)");
  }

  const compose = await detectCompose();
  const runId = randomId();
  const project = `corekg-v3-it-${runId}`;
  const port = await pickPort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const adminEmail = "admin@corekg.local";
  const adminPassword = randomBytes(18).toString("base64url");
  // The UI and API are reached at 127.0.0.1, so the seeded login setting must use that host.
  const adminDomain = new URL(baseUrl).hostname;
  const runDir = join(ARTIFACTS, runId);
  mkdirSync(runDir, { recursive: true });

  const env = {
    ...process.env,
    T_RUN_ID: runId,
    T_PROJECT: project,
    T_WEB_PORT: String(port),
    T_POSTGRES_DB: `corekg_it_${runId}`,
    T_POSTGRES_USER: "corekg",
    T_POSTGRES_PASSWORD: randomBytes(18).toString("base64url"),
    T_BOOTSTRAP_ADMIN_EMAIL: adminEmail,
    T_BOOTSTRAP_ADMIN_PASSWORD: adminPassword,
    T_BOOTSTRAP_ADMIN_NAME: "Integration Admin",
    T_BOOTSTRAP_ORG_NAME: "Integration Org",
    T_BOOTSTRAP_DOMAIN_NAME: adminDomain,
    T_BOOTSTRAP_JWT_SECRET: randomBytes(32).toString("hex"),
    T_INTERNAL_API_TOKEN: randomBytes(24).toString("base64url"),
    T_MODEL_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    T_MODEL_PROVIDER_HOST_ALLOWLIST: hostAllowlist(config),
    T_MINERU_ENDPOINT: config.mineru.endpoint,
    T_MINERU_PARSER_VERSION: config.mineru.parserVersion,
    T_PLUGIN_CALLBACK_SECRET: randomBytes(24).toString("base64url"),
  };

  writeFileSync(
    join(runDir, "run.json"),
    JSON.stringify({ runId, project, baseUrl, adminEmail, adminDomain, startedAt: new Date().toISOString() }, null, 2),
  );

  const composeArgs = ["-p", project, "-f", "compose.yaml"];
  const composeRun = (args) => run(compose[0], [...compose.slice(1), ...composeArgs, ...args], { env });
  let cleaned = false;

  async function cleanup() {
    if (cleaned) return;
    cleaned = true;
    if (options.keep) {
      console.log(`\nkept stack: ${baseUrl}`);
      console.log(`admin: ${adminEmail} / ${adminPassword} (domain ${adminDomain})`);
      console.log(`cleanup: ${compose.join(" ")} ${composeArgs.join(" ")} down -v --remove-orphans`);
      return;
    }
    const result = await composeRun(["down", "-v", "--remove-orphans"]);
    if (result.code !== 0) console.error("warning: compose down failed; remove the stack manually");
  }

  const onSignal = async (signal) => {
    console.error(`\nreceived ${signal}, cleaning up`);
    await cleanup();
    process.exit(130);
  };
  process.once("SIGINT", () => void onSignal("SIGINT"));
  process.once("SIGTERM", () => void onSignal("SIGTERM"));

  try {
    console.log(`starting ${project} on ${baseUrl}`);
    const up = await composeRun(["up", "-d", "--build"]);
    if (up.code !== 0) throw new Error("compose up failed");
    await waitFor(`${baseUrl}/v3/models/providers`, 300_000);

    const seed = await run("node", ["seed.mjs"], {
      env: { ...env, BASE_URL: baseUrl, ADMIN_EMAIL: adminEmail, ADMIN_PASSWORD: adminPassword, ADMIN_DOMAIN: adminDomain },
    });
    if (seed.code !== 0) throw new Error("seed failed");

    const testEnv = {
      ...env,
      BASE_URL: baseUrl,
      ADMIN_EMAIL: adminEmail,
      ADMIN_PASSWORD: adminPassword,
      ADMIN_DOMAIN: adminDomain,
      RUN_ID: runId,
    };
    const failures = [];
    for (const name of suiteList(options, config)) {
      console.log(`\n=== ${name} ===`);
      const result = await run("node", ["--test", "--test-concurrency=1", SUITES[name]], { env: testEnv });
      if (result.code !== 0) {
        failures.push(name);
        if (name === "smoke" && !options.all) {
          console.error("smoke failed; stopping (use --all to continue)");
          break;
        }
      }
    }

    if (failures.length > 0) {
      const ps = await capture(compose[0], [...compose.slice(1), ...composeArgs, "ps"], env);
      const logs = await capture(compose[0], [...compose.slice(1), ...composeArgs, "logs", "--no-color"], env);
      writeFileSync(join(runDir, "compose-ps.txt"), ps);
      writeFileSync(join(runDir, "compose-logs.txt"), logs);
      console.error(`failed suites: ${failures.join(", ")}; artifacts: ${runDir}`);
      return 1;
    }
    console.log(`\nall suites passed; artifacts: ${runDir}`);
    return 0;
  } catch (error) {
    console.error(`integration run failed: ${error.message}`);
    return 1;
  } finally {
    await cleanup();
  }
}

process.exitCode = await main();
