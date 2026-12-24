import { describe, expect, it } from "vitest";
import { createServer } from "@corekg/framework";
import type { ParseService } from "../src/application/parse-service.js";
import { registerParseRoutes } from "../src/interfaces/parse.routes.js";

const TOKEN = "test-internal-token";

function appWithSource(source: { bytes: Buffer; fileName: string; mimeType: string }) {
  const app = createServer({
    service: "parse-routes-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  registerParseRoutes(app, {
    token: TOKEN,
    service: { source: async () => source } as unknown as ParseService,
  });
  return app;
}

function sourceRequest() {
  return {
    method: "GET" as const,
    url: "/internal/v3/pipeline/tasks/t1/source?worker_id=w1",
    headers: { "x-internal-token": TOKEN },
  };
}

describe("parse source download", () => {
  it("encodes non-ASCII file names in content-disposition", async () => {
    const app = appWithSource({
      bytes: Buffer.from("%PDF-1.4"),
      fileName: "季度报告 2026.pdf",
      mimeType: "application/pdf",
    });
    try {
      const response = await app.inject(sourceRequest());
      expect(response.statusCode).toBe(200);
      const header = response.headers["content-disposition"];
      expect(typeof header).toBe("string");
      expect(header).toContain('attachment; filename="');
      expect(header).toContain("filename*=UTF-8''");
      expect(header).toContain(encodeURIComponent("季度报告 2026.pdf"));
      expect(header).toMatch(/^[\x20-\x7e]+$/);
    } finally {
      await app.close();
    }
  });

  it("strips quotes and control characters before writing the header", async () => {
    const app = appWithSource({
      bytes: Buffer.from("text"),
      fileName: 'a"b\r\nc.txt',
      mimeType: "text/plain",
    });
    try {
      const response = await app.inject(sourceRequest());
      expect(response.statusCode).toBe(200);
      expect(response.headers["content-disposition"]).toBe(
        'attachment; filename="a_b__c.txt"; filename*=UTF-8\'\'a_b__c.txt',
      );
    } finally {
      await app.close();
    }
  });
});
