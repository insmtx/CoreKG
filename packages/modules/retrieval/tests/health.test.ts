import { describe, expect, it } from "vitest";
import { createServer } from "@corekg/framework";

function app() {
  return createServer({
    service: "health-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
}

describe("/healthz", () => {
  it("merges registered checks into the base body", async () => {
    const server = app();
    server.healthChecks.push(async () => ({ retrieval: { vector: true, reason: "" } }));
    const response = await server.inject({ method: "GET", url: "/healthz" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      status: "ok",
      service: "health-test",
      retrieval: { vector: true, reason: "" },
    });
    await server.close();
  });

  it("reports a failing check without failing the request", async () => {
    const server = app();
    server.healthChecks.push(async () => {
      throw new Error("probe failed");
    });
    const response = await server.inject({ method: "GET", url: "/healthz" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ status: "error", reason: "probe failed" });
    await server.close();
  });
});
