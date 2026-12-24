import { describe, expect, it, vi } from "vitest";
import { AppError } from "@corekg/framework";
import { GatewayService, bucketForPath } from "../src/index.js";
import type { GatewayRepository } from "../src/application/ports.js";

function repository(overrides: Partial<GatewayRepository> = {}): GatewayRepository {
  return {
    consumeRate: vi.fn(async () => ({ allowed: true, retryAfterSeconds: 0, count: 1 })),
    consumeQuota: vi.fn(async () => ({ allowed: true, used: 1 })),
    recordCall: vi.fn(async () => undefined),
    ...overrides,
  };
}

describe("bucketForPath", () => {
  it("sends bulk uploads to their own bucket", () => {
    expect(bucketForPath("POST", "/v3/documents/import")).toBe("batch");
    expect(bucketForPath("POST", "/v3/documents")).toBe("batch");
  });

  it("separates reads from writes", () => {
    expect(bucketForPath("POST", "/v3/retrieval/query")).toBe("read");
    expect(bucketForPath("GET", "/v3/documents")).toBe("read");
    expect(bucketForPath("POST", "/v3/chat/sessions")).toBe("write");
    expect(bucketForPath("DELETE", "/v3/documents/1")).toBe("write");
  });

  it("meters public /api facade paths", () => {
    expect(bucketForPath("POST", "/api/search")).toBe("read");
    expect(bucketForPath("GET", "/api/forest")).toBe("read");
    expect(bucketForPath("GET", "/api/file/f1")).toBe("read");
    expect(bucketForPath("POST", "/api/forest")).toBe("write");
    expect(bucketForPath("POST", "/api/file/f1/reparse")).toBe("write");
    expect(bucketForPath("POST", "/api/forest/f1/file")).toBe("batch");
  });
});

describe("GatewayService", () => {
  it("counts against the bucket and rejects with a retry hint", async () => {
    const consumeRate = vi.fn(async () => ({
      allowed: false,
      retryAfterSeconds: 12,
      count: 101,
    }));
    const service = new GatewayService({
      repository: repository({ consumeRate }),
      rateLimit: 100,
      windowSeconds: 60,
    });

    const error = await service
      .checkApiKey({ orgId: 1, apiKeyId: 2, bucket: "read" })
      .catch((caught: unknown) => caught);

    expect(consumeRate).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: 1, apiKeyId: 2, bucket: "read", limit: 100, windowMs: 60_000 }),
    );
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ status: 429, details: { retry_after: 12 } });
  });

  it("rejects when the daily quota is exhausted", async () => {
    const service = new GatewayService({
      repository: repository({
        consumeQuota: vi.fn(async () => ({ allowed: false, used: 50 })),
      }),
      rateLimit: 100,
      windowSeconds: 60,
    });

    await expect(service.checkApiKey({ orgId: 1, apiKeyId: 2, bucket: "write" })).rejects.toMatchObject(
      { status: 429 },
    );
  });

  it("records a call without the query string", async () => {
    const recordCall = vi.fn(async () => undefined);
    const service = new GatewayService({
      repository: repository({ recordCall }),
      rateLimit: 100,
      windowSeconds: 60,
    });

    await service.recordCall({
      orgId: 1,
      namespaceId: 9,
      apiKeyId: 2,
      method: "POST",
      path: "/v3/retrieval/query",
      status: 200,
      latencyMs: 5,
      traceId: "trace-1",
    });

    expect(recordCall).toHaveBeenCalledWith(
      expect.objectContaining({
        path: "/v3/retrieval/query",
        namespaceId: 9,
        apiKeyId: 2,
      }),
    );
  });
});
