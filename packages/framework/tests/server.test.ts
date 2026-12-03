import { describe, expect, it } from "vitest";
import { createServer, loadServerConfig } from "../src/index.js";

describe("createServer", () => {
  it("exposes /healthz", async () => {
    const server = createServer({ service: "test", host: "127.0.0.1", port: 0 });
    try {
      const response = await server.inject({ method: "GET", url: "/healthz" });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ status: "ok", service: "test" });
    } finally {
      await server.close();
    }
  });
});

describe("loadServerConfig", () => {
  it("uses defaults and parses PORT", () => {
    expect(loadServerConfig("test", {})).toEqual({
      service: "test",
      host: "0.0.0.0",
      port: 8080,
    });
    expect(loadServerConfig("test", { PORT: "9000" }).port).toBe(9000);
  });
});
