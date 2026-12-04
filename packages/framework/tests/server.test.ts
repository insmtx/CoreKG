import { describe, expect, it } from "vitest";
import { AppError, createServer, getRequestContext } from "../src/index.js";

function makeServer() {
  return createServer({ service: "test", host: "127.0.0.1", port: 0, env: "test", logLevel: "silent" });
}

describe("createServer", () => {
  it("exposes /healthz", async () => {
    const server = makeServer();
    try {
      const response = await server.inject({ method: "GET", url: "/healthz" });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ status: "ok", service: "test" });
    } finally {
      await server.close();
    }
  });

  it("echoes an incoming trace id and makes it available downstream", async () => {
    const server = makeServer();
    server.get("/trace", async () => ({ traceId: getRequestContext()?.traceId }));
    try {
      const response = await server.inject({
        method: "GET",
        url: "/trace",
        headers: { "x-trace-id": "trace-abc" },
      });
      expect(response.headers["x-trace-id"]).toBe("trace-abc");
      expect(response.json()).toEqual({ traceId: "trace-abc" });
    } finally {
      await server.close();
    }
  });

  it("generates a trace id when the caller sends none", async () => {
    const server = makeServer();
    try {
      const response = await server.inject({ method: "GET", url: "/healthz" });
      expect(response.headers["x-trace-id"]).toMatch(/^[0-9a-f]{32}$/);
    } finally {
      await server.close();
    }
  });

  it("maps AppError to its status and wire shape", async () => {
    const server = makeServer();
    server.get("/missing", async () => {
      throw new AppError("not_found", 404, "space not found");
    });
    try {
      const response = await server.inject({
        method: "GET",
        url: "/missing",
        headers: { "x-trace-id": "trace-1" },
      });
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({
        code: "not_found",
        message: "space not found",
        trace_id: "trace-1",
      });
    } finally {
      await server.close();
    }
  });

  it("rejects malformed JSON as a 400, not a 500", async () => {
    const server = makeServer();
    server.post("/echo", async (request) => request.body);
    try {
      const response = await server.inject({
        method: "POST",
        url: "/echo",
        headers: { "content-type": "application/json" },
        payload: "{",
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ code: "invalid_argument" });
    } finally {
      await server.close();
    }
  });

  it("regenerates an invalid trace id instead of echoing it", async () => {
    const server = makeServer();
    try {
      const response = await server.inject({
        method: "GET",
        url: "/healthz",
        headers: { "x-trace-id": "bad trace!<script>" },
      });
      expect(response.headers["x-trace-id"]).toMatch(/^[0-9a-f]{32}$/);
    } finally {
      await server.close();
    }
  });

  it("hides unexpected error details", async () => {
    const server = makeServer();
    server.get("/boom", async () => {
      throw new Error("connection string with password");
    });
    try {
      const response = await server.inject({ method: "GET", url: "/boom" });
      expect(response.statusCode).toBe(500);
      expect(response.json()).toMatchObject({ code: "internal", message: "internal server error" });
      expect(response.body).not.toContain("password");
    } finally {
      await server.close();
    }
  });

  it("returns a structured 404", async () => {
    const server = makeServer();
    try {
      const response = await server.inject({ method: "GET", url: "/nope" });
      expect(response.statusCode).toBe(404);
      expect(response.json()).toMatchObject({ code: "not_found" });
    } finally {
      await server.close();
    }
  });
});
