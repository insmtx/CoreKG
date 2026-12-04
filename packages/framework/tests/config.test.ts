import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { loadConfig, loadServerConfig } from "../src/index.js";

const dirs: string[] = [];

async function configFile(content: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "corekg-config-"));
  dirs.push(dir);
  const file = join(dir, "config.yaml");
  await writeFile(file, content);
  return file;
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("loadConfig", () => {
  it("reads yaml and lets environment variables win", async () => {
    const file = await configFile(`
server:
  host: 127.0.0.1
  port: 7000
log:
  level: debug
`);
    const schema = z.object({
      SERVER_HOST: z.string(),
      SERVER_PORT: z.coerce.number(),
      LOG_LEVEL: z.string(),
    });

    const config = loadConfig(schema, {
      file,
      env: { SERVER_PORT: "9000", LOG_LEVEL: "info" },
    });

    expect(config).toEqual({
      SERVER_HOST: "127.0.0.1",
      SERVER_PORT: 9000,
      LOG_LEVEL: "info",
    });
  });

  it("fails fast on invalid config", () => {
    const schema = z.object({ PORT: z.coerce.number().int().min(1) });
    expect(() => loadConfig(schema, { env: { PORT: "0" } })).toThrow();
  });

  it("uses CONFIG_FILE when no file is passed", async () => {
    const file = await configFile("name: from-file\n");
    const schema = z.object({ NAME: z.string() });
    expect(loadConfig(schema, { env: { CONFIG_FILE: file } })).toEqual({ NAME: "from-file" });
  });
});

describe("loadServerConfig", () => {
  it("reads nested yaml with the same keys as env", async () => {
    const file = await configFile("log:\n  level: debug\nport: 7001\n");
    expect(loadServerConfig("test", { CONFIG_FILE: file })).toEqual({
      service: "test",
      host: "0.0.0.0",
      port: 7001,
      env: "development",
      logLevel: "debug",
      slowRequestMs: 1000,
    });
  });

  it("treats empty strings from compose as absent", () => {
    expect(
      loadServerConfig("test", {
        BOOTSTRAP_ORG_NAME: "",
        BOOTSTRAP_ADMIN_EMAIL: "",
        BOOTSTRAP_ADMIN_PASSWORD: "",
      }),
    ).toEqual({
      service: "test",
      host: "0.0.0.0",
      port: 8080,
      env: "development",
      logLevel: "info",
      slowRequestMs: 1000,
    });
  });

  it("uses defaults and parses overrides", () => {
    expect(loadServerConfig("test", {})).toEqual({
      service: "test",
      host: "0.0.0.0",
      port: 8080,
      env: "development",
      logLevel: "info",
      slowRequestMs: 1000,
    });
    expect(
      loadServerConfig("test", {
        PORT: "9000",
        HOST: "127.0.0.1",
        NODE_ENV: "production",
        LOG_LEVEL: "warn",
        SLOW_REQUEST_MS: "250",
        DATABASE_URL: "postgres://localhost/corekg",
      }),
    ).toEqual({
      service: "test",
      host: "127.0.0.1",
      port: 9000,
      env: "production",
      logLevel: "warn",
      slowRequestMs: 250,
      databaseUrl: "postgres://localhost/corekg",
    });
  });
});
