#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { CoreKgClient, SdkError, listFacts, queryGraph } from "@corekg/sdk";

export const VERSION = (
  JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    version: string;
  }
).version;

export interface CliDeps {
  fetch?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
}

const USAGE = `insgraph CLI

用法: insgraph <command>

命令:
  graph <public_id> --space <public_id> [--depth 1..3]   查询实体关系
  facts --space <public_id> [--predicate p] [--subject id] 列出事实
  --version                                              显示版本`;

export async function main(argv: string[], deps: CliDeps = {}): Promise<number> {
  const env = deps.env ?? process.env;
  const out = deps.stdout ?? ((line: string) => console.log(line));
  const err = deps.stderr ?? ((line: string) => console.error(line));

  if (argv.includes("--version")) {
    out(`insgraph ${VERSION}`);
    return 0;
  }

  const [command, ...rest] = argv;
  if (command === undefined) {
    out(USAGE);
    return 0;
  }
  const baseURL =
    env.INSGRAPH_BASE_URL?.trim() || env.COREKG_BASE_URL?.trim() || "http://127.0.0.1:8081";
  const client = new CoreKgClient({
    corekgBaseURL: env.COREKG_BASE_URL?.trim() || baseURL,
    insgraphBaseURL: baseURL,
    ...(env.COREKG_API_KEY === undefined ? {} : { apiKey: env.COREKG_API_KEY }),
    ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
  });

  try {
    switch (command) {
      case "graph": {
        const publicId = rest[0];
        const spaces = optionsOf(rest, "--space");
        if (publicId === undefined || publicId.startsWith("-") || spaces.length === 0) {
          err("用法: insgraph graph <public_id> --space <public_id>");
          return 1;
        }
        const depth = flag(rest, "--depth");
        out(
          JSON.stringify(
            await queryGraph(client, {
              space_public_ids: spaces,
              start: { type: "entity", public_id: publicId },
              ...(depth === undefined ? {} : { depth: Number(depth) }),
            }),
            null,
            2,
          ),
        );
        return 0;
      }
      case "facts": {
        const spaces = optionsOf(rest, "--space");
        if (spaces.length === 0) {
          err("用法: insgraph facts --space <public_id>");
          return 1;
        }
        const limit = flag(rest, "--limit");
        const predicate = flag(rest, "--predicate");
        const subject = flag(rest, "--subject");
        const cursor = flag(rest, "--cursor");
        out(
          JSON.stringify(
            await listFacts(client, {
              space_id: spaces[0]!,
              ...(predicate === undefined ? {} : { predicate }),
              ...(subject === undefined ? {} : { subject_id: subject }),
              ...(cursor === undefined ? {} : { cursor }),
              ...(limit === undefined ? {} : { limit: Number(limit) }),
            }),
            null,
            2,
          ),
        );
        return 0;
      }
      default:
        err(`未知命令: ${command}\n\n${USAGE}`);
        return 1;
    }
  } catch (error) {
    if (error instanceof SdkError) {
      err(`${error.code}: ${error.message}`);
    } else {
      err(error instanceof Error ? error.message : String(error));
    }
    return 1;
  }
}

function flag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}

function optionsOf(args: string[], name: string): string[] {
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

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  void main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
