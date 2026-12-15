import { describe, expect, it } from "vitest";
import { AppError, createServer } from "@corekg/framework";
import type { Evidence } from "../src/domain/evidence.js";
import type { EvidenceService } from "../src/application/evidence-service.js";
import {
  registerPublicEvidenceRoutes,
  type EvidenceCaller,
} from "../src/interfaces/public-evidence.routes.js";

const CALLER: EvidenceCaller = { orgId: 1, userId: 9, apiKeyId: undefined };

const evidence: Evidence = {
  id: 77,
  publicId: "ev1",
  orgId: 1,
  namespaceId: 2,
  spaceId: 2,
  sourceId: null,
  documentId: 10,
  documentVersionId: 11,
  passageId: 12,
  blockId: "b1",
  page: 3,
  bbox: null,
  evidenceType: "document_passage",
  content: "quoted text",
  contentHash: "hash",
  provenance: null,
  confidence: 0.9,
  status: "active",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
};

function app(canReadSpace: (caller: EvidenceCaller, spaceId: number) => Promise<boolean>) {
  const server = createServer({
    service: "evidence-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  registerPublicEvidenceRoutes(server, {
    service: {
      async get(orgId: number, publicId: string) {
        if (orgId !== 1 || publicId !== "ev1") {
          throw new AppError("evidence_not_found", 404, "evidence_not_found");
        }
        return evidence;
      },
    } as unknown as EvidenceService,
    authenticator: {
      async authenticate(request) {
        if (request.headers.authorization !== "Bearer token") {
          throw new AppError("unauthenticated", 401, "unauthenticated");
        }
      },
      principalOf: () => CALLER,
    },
    canReadSpace,
  });
  return server;
}

describe("GET /v3/evidences/:public_id", () => {
  it("returns only public fields", async () => {
    const server = app(async () => true);
    const response = await server.inject({
      method: "GET",
      url: "/v3/evidences/ev1",
      headers: { authorization: "Bearer token" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      public_id: "ev1",
      type: "document_passage",
      page: 3,
      block_id: "b1",
      content: "quoted text",
      created_at: "2026-01-01T00:00:00.000Z",
    });
  });

  it("hides an evidence the caller cannot read in its space", async () => {
    const server = app(async () => false);
    const response = await server.inject({
      method: "GET",
      url: "/v3/evidences/ev1",
      headers: { authorization: "Bearer token" },
    });
    expect(response.statusCode).toBe(404);
  });

  it("answers 404 for another org's evidence", async () => {
    const server = app(async () => true);
    const response = await server.inject({
      method: "GET",
      url: "/v3/evidences/other",
      headers: { authorization: "Bearer token" },
    });
    expect(response.statusCode).toBe(404);
  });

  it("requires a credential", async () => {
    const server = app(async () => true);
    const response = await server.inject({ method: "GET", url: "/v3/evidences/ev1" });
    expect(response.statusCode).toBe(401);
  });
});
