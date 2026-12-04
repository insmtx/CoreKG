import { existsSync, readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import type { ZodType } from "zod";

export interface LoadConfigOptions {
  /** YAML file; defaults to the CONFIG_FILE environment variable. */
  file?: string;
  env?: NodeJS.ProcessEnv;
  /** Only environment variables with this prefix are read, and the prefix is stripped. */
  prefix?: string;
}

/**
 * Loads optional YAML plus environment overrides. Keys are flattened to
 * UPPER_SNAKE (`log.level` -> `LOG_LEVEL`), so env always wins.
 */
export function loadConfig<T>(schema: ZodType<T>, options: LoadConfigOptions = {}): T {
  const env = options.env ?? process.env;
  const file = options.file ?? env.CONFIG_FILE;

  const fromFile = file === undefined ? {} : flatten(readYaml(file));
  const fromEnv: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || key === "CONFIG_FILE") {
      continue;
    }
    if (options.prefix !== undefined) {
      if (!key.startsWith(options.prefix)) {
        continue;
      }
      fromEnv[key.slice(options.prefix.length)] = value;
      continue;
    }
    fromEnv[key] = value;
  }

  return schema.parse({ ...fromFile, ...fromEnv });
}

function readYaml(file: string): unknown {
  if (!existsSync(file)) {
    throw new Error(`config file not found: ${file}`);
  }
  return parseYaml(readFileSync(file, "utf8"));
}

export function flatten(value: unknown, prefix = ""): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const out: Record<string, unknown> = {};
  for (const [rawKey, child] of Object.entries(value as Record<string, unknown>)) {
    const key = (prefix === "" ? "" : `${prefix}_`) + normalizeKey(rawKey);
    if (child !== null && typeof child === "object" && !Array.isArray(child)) {
      Object.assign(out, flatten(child, key));
    } else {
      out[key] = child;
    }
  }
  return out;
}

function normalizeKey(key: string): string {
  return key.replace(/-/g, "_").toUpperCase();
}
