import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  createApplication,
  createLogger,
  type ModuleDefinition,
  type ServerConfig,
} from "../src/index.js";

function capture(): { stream: Writable; lines: () => string[] } {
  let output = "";
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      output += chunk.toString();
      callback();
    },
  });
  return { stream, lines: () => output.trim().split("\n").filter(Boolean) };
}

const config: ServerConfig = {
  service: "test",
  host: "127.0.0.1",
  port: 0,
  env: "test",
  logLevel: "silent",
};

function module(name: string, events: string[]): ModuleDefinition {
  return {
    name,
    register(app) {
      events.push(`register:${name}`);
      app.get(`/${name}`, async () => ({ name }));
    },
    async shutdown() {
      events.push(`shutdown:${name}`);
    },
  };
}

describe("createApplication", () => {
  it("registers modules and serves their routes", async () => {
    const events: string[] = [];
    const application = createApplication({
      config,
      modules: [module("alpha", events), module("beta", events)],
    });
    try {
      const response = await application.app.inject({ method: "GET", url: "/alpha" });
      expect(response.statusCode).toBe(200);
      expect(events).toEqual(["register:alpha", "register:beta"]);
    } finally {
      await application.close();
    }
  });

  it("honours the modules.enabled switch", async () => {
    const events: string[] = [];
    const application = createApplication({
      config: { ...config, modules: ["beta"] },
      modules: [module("alpha", events), module("beta", events)],
    });
    try {
      const disabled = await application.app.inject({ method: "GET", url: "/alpha" });
      const enabled = await application.app.inject({ method: "GET", url: "/beta" });
      expect(disabled.statusCode).toBe(404);
      expect(enabled.statusCode).toBe(200);
      expect(events).toEqual(["register:beta"]);
    } finally {
      await application.close();
    }
  });

  it("shuts modules down in reverse order", async () => {
    const events: string[] = [];
    const application = createApplication({
      config,
      modules: [module("alpha", events), module("beta", events)],
    });
    await application.close();
    expect(events).toEqual([
      "register:alpha",
      "register:beta",
      "shutdown:beta",
      "shutdown:alpha",
    ]);
  });

  it("closes the server even when a module shutdown throws", async () => {
    const application = createApplication({
      config,
      modules: [
        {
          name: "boom",
          async shutdown() {
            throw new Error("shutdown failed");
          },
        },
      ],
    });
    await application.listen();
    expect(application.app.server.listening).toBe(true);
    await expect(application.close()).rejects.toThrow("shutdown failed");
    expect(application.app.server.listening).toBe(false);
  });

  it("gives each module a child logger with its name", async () => {
    const sink = capture();
    const logger = createLogger({ service: "test", level: "info", destination: sink.stream });
    const application = createApplication({
      config: { ...config, logLevel: "info" },
      logger,
      modules: [
        {
          name: "alpha",
          register(_app, context) {
            context.logger.info("registered");
          },
        },
      ],
    });
    try {
      expect(JSON.parse(sink.lines()[0] ?? "{}")).toMatchObject({
        module: "alpha",
        msg: "registered",
      });
    } finally {
      await application.close();
    }
  });
});
