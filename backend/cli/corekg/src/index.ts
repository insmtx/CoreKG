#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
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
  retrieve <query> --space <public_id>       检索知识库
  chat <message> --space <public_id>         发起对话
  evidence <public_id>                       查看证据
  --version                                  显示版本`;

export async function main(argv: string[], deps: CliDeps = {}): Promise<number> {
  const env = deps.env ?? process.env;
  const out = deps.stdout ?? ((line: string) => console.log(line));
  const err = deps.stderr ?? ((line: string) => console.error(line));

  if (argv.includes("--version")) {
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
      case "retrieve": {
        const spaces = option(rest, "--space");
        const query = positionals(rest).join(" ").trim();
        if (query === "" || spaces.length === 0) {
          err("用法: corekg retrieve <query> --space <public_id>");
          return 1;
        }
        out(JSON.stringify(await retrieve(client, { space_public_ids: spaces, query }), null, 2));
        return 0;
      }
      case "chat": {
        const spaces = option(rest, "--space");
        const message = positionals(rest).join(" ").trim();
        if (message === "" || spaces.length === 0) {
          err("用法: corekg chat <message> --space <public_id>");
          return 1;
        }
        const session = await client.request<{ public_id: string }>("corekg", "/chat/sessions", {
          method: "POST",
          body: { space_public_ids: spaces, mode: "forest" },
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

function option(args: string[], name: string): string[] {
  const values: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === name) {
      const value = args[index + 1];
      if (value !== undefined) values.push(value);
      index += 1;
    }
  }
  return values.flatMap((value) => value.split(",")).filter((value) => value !== "");
}

function positionals(args: string[]): string[] {
  const values: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index]?.startsWith("--")) {
      index += 1;
      continue;
    }
    const value = args[index];
    if (value !== undefined) values.push(value);
  }
  return values;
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
