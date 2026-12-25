#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { CoreKgClient, SdkError, getEvidence, retrieve } from "@corekg/sdk";

export const VERSION = (
  JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    version: string;
  }
).version;

export interface KeyStore {
  get(): string | undefined;
  set(apiKey: string): void;
}

export interface CliDeps {
  fetch?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  store?: KeyStore;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
  sleep?: (ms: number) => Promise<void>;
}

interface LoginStart {
  device_code: string;
  user_code: string;
  expires_in: number;
  interval: number;
}

interface LoginPoll {
  status: "pending" | "approved" | "denied";
  api_key?: string;
}

const USAGE = `corekg CLI

用法: corekg <command>

命令:
  login                                      设备码登录并保存 API Key
  forest create <name> [--description <text>] 创建知识库
  upload <forest_id> <file> [--mime <type>]  上传文件并触发解析
  file <file_id> [--wait] [--interval-ms <n>] [--timeout-ms <n>]
                                             查看文件/解析/索引状态，--wait 等待完成
  chunks <file_id> [--version <id>] [--chunk <id>] [--cursor <c>] [--limit <n>]
                                             查看切块
  search <query> --forest <id> [--top-k <n>] [--mode <mode>]
                                             检索知识库
  locate <file_id> <chunk_id> [--version <id>] 定位切块原文位置
  retrieve <query> --space <public_id>       检索知识库
  chat <message> --space <public_id>         发起对话
  evidence <public_id>                       查看证据
  --version                                  显示版本`;

interface FileStatus {
  document?: { id: string; status?: string };
  version?: {
    id?: string;
    parse_status?: string;
    index_status?: string;
    status?: string;
    parse_error?: string;
    index_error?: string;
    [key: string]: unknown;
  } | null;
}

interface ChunkPage {
  version_id?: string;
  items?: Array<Record<string, unknown>>;
  next_cursor?: string | null;
  [key: string]: unknown;
}

export async function main(argv: string[], deps: CliDeps = {}): Promise<number> {
  const env = deps.env ?? process.env;
  const out = deps.stdout ?? ((line: string) => console.log(line));
  const err = deps.stderr ?? ((line: string) => console.error(line));

  if (argv[0] === "--version") {
    out(`corekg ${VERSION}`);
    return 0;
  }

  try {
    const [command, ...rest] = argv;
    if (command === undefined) {
      out(USAGE);
      return 0;
    }
    const store = deps.store ?? createFileStore(env);
    const client = createClient(env, env.COREKG_API_KEY ?? store.get(), deps.fetch);

    switch (command) {
      case "login":
        return login(client, store, out, err, deps.sleep ?? sleep);
      case "forest": {
        if (rest[0] !== "create") {
          err("用法: corekg forest create <name> [--description <text>]");
          return 1;
        }
        const args = rest.slice(1);
        const name = positionals(args).join(" ").trim();
        if (name === "") {
          err("用法: corekg forest create <name> [--description <text>]");
          return 1;
        }
        const description = option(args, "--description")[0];
        const forest = await client.requestApi<unknown>("/forest", {
          method: "POST",
          body: { name, ...(description === undefined ? {} : { description }) },
        });
        out(JSON.stringify(forest, null, 2));
        return 0;
      }
      case "upload": {
        const args = positionals(rest);
        const forestId = args[0];
        const filePath = args[1];
        if (forestId === undefined || filePath === undefined) {
          err("用法: corekg upload <forest_id> <file> [--mime <type>]");
          return 1;
        }
        const mimeType = option(rest, "--mime")[0] ?? "application/octet-stream";
        const form = new FormData();
        form.append(
          "file",
          new Blob([new Uint8Array(readFileSync(filePath))], { type: mimeType }),
          basename(filePath),
        );
        const uploaded = await client.requestFormApi<unknown>(
          `/forest/${encodeURIComponent(forestId)}/file`,
          form,
        );
        out(JSON.stringify(uploaded, null, 2));
        return 0;
      }
      case "file": {
        const flags = new Set(["--wait"]);
        const fileId = positionals(rest, flags)[0];
        const wait = rest.includes("--wait");
        const intervalMs = intOption(rest, "--interval-ms", flags, 1000);
        const timeoutMs = intOption(rest, "--timeout-ms", flags, 120_000);
        if (fileId === undefined || intervalMs == null || timeoutMs == null) {
          err(
            "用法: corekg file <file_id> [--wait] [--interval-ms <n>] [--timeout-ms <n>]",
          );
          return 1;
        }
        const deadline = Date.now() + timeoutMs;
        for (;;) {
          const status = await client.requestApi<FileStatus>(
            `/file/${encodeURIComponent(fileId)}`,
            { method: "GET" },
          );
          if (!wait) {
            out(JSON.stringify(status, null, 2));
            return 0;
          }
          const version = status.version;
          if (
            version?.parse_status === "failed" ||
            version?.index_status === "failed" ||
            version?.status === "invalid"
          ) {
            out(JSON.stringify(status, null, 2));
            err(
              `处理失败: ${version.parse_error ?? version.index_error ?? version.status ?? "unknown"}`,
            );
            return 1;
          }
          if (version?.parse_status === "parsed" && version?.index_status === "indexed") {
            out(JSON.stringify(status, null, 2));
            return 0;
          }
          if (Date.now() >= deadline) {
            err("等待文件处理超时");
            return 1;
          }
          await (deps.sleep ?? sleep)(intervalMs);
        }
      }
      case "chunks": {
        const fileId = positionals(rest)[0];
        const limit = intOption(rest, "--limit");
        if (fileId === undefined || limit === null) {
          err(
            "用法: corekg chunks <file_id> [--version <id>] [--chunk <id>] [--cursor <c>] [--limit <n>]",
          );
          return 1;
        }
        const versionId = option(rest, "--version")[0];
        const chunkId = option(rest, "--chunk")[0];
        const cursor = option(rest, "--cursor")[0];
        const page = await client.requestApi<unknown>(
          `/file/${encodeURIComponent(fileId)}/chunk`,
          {
            method: "GET",
            query: {
              ...(versionId === undefined ? {} : { version_id: versionId }),
              ...(chunkId === undefined ? {} : { chunk_id: chunkId }),
              ...(cursor === undefined ? {} : { cursor }),
              ...(limit === undefined ? {} : { limit }),
            },
          },
        );
        out(JSON.stringify(page, null, 2));
        return 0;
      }
      case "search": {
        const forests = option(rest, "--forest");
        const query = positionals(rest).join(" ").trim();
        const topK = intOption(rest, "--top-k");
        const mode = option(rest, "--mode")[0];
        if (query === "" || forests.length !== 1 || topK === null) {
          err(
            "用法: corekg search <query> --forest <id> [--top-k <n>] [--mode <semantic|exact>]",
          );
          return 1;
        }
        const result = await client.requestApi<unknown>("/search", {
          method: "POST",
          body: {
            forest_ids: [forests[0]!],
            query,
            ...(topK === undefined ? {} : { top_k: topK }),
            ...(mode === undefined ? {} : { mode }),
          },
        });
        out(JSON.stringify(result, null, 2));
        return 0;
      }
      case "locate": {
        const args = positionals(rest);
        const fileId = args[0];
        const chunkId = args[1];
        if (fileId === undefined || chunkId === undefined) {
          err("用法: corekg locate <file_id> <chunk_id> [--version <id>]");
          return 1;
        }
        const versionId = option(rest, "--version")[0];
        const page = await client.requestApi<ChunkPage>(
          `/file/${encodeURIComponent(fileId)}/chunk`,
          {
            method: "GET",
            query: {
              chunk_id: chunkId,
              limit: 1,
              ...(versionId === undefined ? {} : { version_id: versionId }),
            },
          },
        );
        out(
          JSON.stringify(
            {
              file_id: fileId,
              chunk_id: chunkId,
              version_id: page.version_id ?? null,
              location: page.items?.[0] ?? null,
            },
            null,
            2,
          ),
        );
        return 0;
      }
      case "retrieve": {
        const spaces = option(rest, "--space");
        const query = positionals(rest).join(" ").trim();
        if (query === "" || spaces.length !== 1) {
          err("用法: corekg retrieve <query> --space <public_id>");
          return 1;
        }
        out(
          JSON.stringify(await retrieve(client, { namespace_id: spaces[0]!, query }), null, 2),
        );
        return 0;
      }
      case "chat": {
        const spaces = option(rest, "--space");
        const message = positionals(rest).join(" ").trim();
        if (message === "" || spaces.length !== 1) {
          err("用法: corekg chat <message> --space <public_id>");
          return 1;
        }
        const session = await client.request<{ public_id: string }>("corekg", "/chat/sessions", {
          method: "POST",
          body: { namespace_id: spaces[0]!, mode: "forest" },
        });
        const answer = await client.request<unknown>(
          "corekg",
          `/chat/sessions/${encodeURIComponent(session.public_id)}/messages`,
          { method: "POST", body: { question: message } },
        );
        out(JSON.stringify(answer, null, 2));
        return 0;
      }
      case "evidence": {
        const publicId = rest[0];
        if (publicId === undefined || publicId.startsWith("-")) {
          err("用法: corekg evidence <public_id>");
          return 1;
        }
        out(JSON.stringify(await getEvidence(client, publicId), null, 2));
        return 0;
      }
      default:
        err(`未知命令: ${command}\n\n${USAGE}`);
        return 1;
    }
  } catch (error) {
    err(describe(error));
    return 1;
  }
}

async function login(
  client: CoreKgClient,
  store: KeyStore,
  out: (line: string) => void,
  err: (line: string) => void,
  sleep: (ms: number) => Promise<void>,
): Promise<number> {
  const start = await client.request<LoginStart>("corekg", "/auth/cli/start", {
    method: "POST",
  });
  out(`在浏览器中确认登录，用户码: ${start.user_code}`);
  const deadline = Date.now() + start.expires_in * 1000;
  while (Date.now() < deadline) {
    const poll = await client.request<LoginPoll>("corekg", "/auth/cli/poll", {
      method: "POST",
      body: { device_code: start.device_code },
    });
    if (poll.status === "approved") {
      if (poll.api_key === undefined) {
        err("登录已批准但没有返回 API Key");
        return 1;
      }
      store.set(poll.api_key);
      out("登录成功，API Key 已保存");
      return 0;
    }
    if (poll.status === "denied") {
      err("登录被拒绝");
      return 1;
    }
    await sleep(Math.max(start.interval, 0) * 1000);
  }
  err("登录超时");
  return 1;
}

function createClient(
  env: NodeJS.ProcessEnv,
  apiKey: string | undefined,
  fetchImpl: typeof fetch | undefined,
): CoreKgClient {
  const corekgBaseURL = env.COREKG_BASE_URL?.trim() || "http://127.0.0.1:8080";
  return new CoreKgClient({
    corekgBaseURL,
    insgraphBaseURL: env.INSGRAPH_BASE_URL?.trim() || corekgBaseURL,
    ...(apiKey === undefined ? {} : { apiKey }),
    ...(fetchImpl === undefined ? {} : { fetch: fetchImpl }),
  });
}

function createFileStore(env: NodeJS.ProcessEnv): KeyStore {
  const path =
    env.COREKG_CONFIG?.trim() ||
    join(env.XDG_CONFIG_HOME?.trim() || join(homedir(), ".config"), "corekg", "config.json");
  return {
    get() {
      try {
        const content = JSON.parse(readFileSync(path, "utf8")) as { api_key?: string };
        return content.api_key;
      } catch {
        return undefined;
      }
    },
    set(apiKey) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `${JSON.stringify({ api_key: apiKey })}\n`, { mode: 0o600 });
    },
  };
}

function option(
  args: string[],
  name: string,
  booleanFlags: ReadonlySet<string> = new Set(),
): string[] {
  const values: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === name) {
      const value = args[index + 1];
      if (value !== undefined) values.push(value);
      index += 1;
      continue;
    }
    if (token?.startsWith("--") && !booleanFlags.has(token)) {
      index += 1;
    }
  }
  return values.flatMap((value) => value.split(",")).filter((value) => value !== "");
}

function positionals(
  args: string[],
  booleanFlags: ReadonlySet<string> = new Set(),
): string[] {
  const values: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token?.startsWith("--")) {
      if (!booleanFlags.has(token)) index += 1;
      continue;
    }
    if (token !== undefined) values.push(token);
  }
  return values;
}

function intOption(
  args: string[],
  name: string,
  booleanFlags: ReadonlySet<string> = new Set(),
  fallback?: number,
): number | null | undefined {
  const raw = option(args, name, booleanFlags)[0];
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function describe(error: unknown): string {
  if (error instanceof SdkError) return `${error.code}: ${error.message}`;
  return error instanceof Error ? error.message : String(error);
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  void main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
