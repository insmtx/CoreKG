import { timingSafeEqual } from "node:crypto";
import { AppError, type AppServer } from "@corekg/framework";
import type { FastifyRequest } from "fastify";
import type { ParseService } from "../application/parse-service.js";

export interface ParseRouteDeps {
  service: ParseService;
  token: string;
}

const IR_BODY_LIMIT = 64 * 1024 * 1024;
const ASSET_BODY_LIMIT = 64 * 1024 * 1024;

export function registerParseRoutes(app: AppServer, deps: ParseRouteDeps): void {
  app.addContentTypeParser(
    "application/octet-stream",
    { parseAs: "buffer", bodyLimit: ASSET_BODY_LIMIT },
    (_request, body, done) => {
      done(null, body);
    },
  );
  const internal = async (request: FastifyRequest): Promise<void> => {
    const header = request.headers["x-internal-token"];
    const value = typeof header === "string" ? header : "";
    if (!sameToken(value, deps.token)) {
      throw new AppError("unauthenticated", 401, "unauthenticated");
    }
  };

  app.post(
    "/internal/v3/pipeline/tasks/claim",
    { preHandler: internal },
    async (request) => {
      const body = objectOf(request.body);
      const tasks = await deps.service.claim({
        workerId: requiredString(body, "worker_id"),
        limit: requiredInteger(body, "limit"),
      });
      return { items: tasks };
    },
  );

  app.get(
    "/internal/v3/pipeline/tasks/:id/source",
    { preHandler: internal },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const query = objectOf(request.query);
      const source = await deps.service.source(id, requiredString(query, "worker_id"));
      return reply
        .type(source.mimeType === "" ? "application/octet-stream" : source.mimeType)
        .header("content-disposition", contentDisposition(source.fileName))
        .send(source.bytes);
    },
  );

  app.post(
    "/internal/v3/pipeline/tasks/:id/complete",
    { preHandler: internal, bodyLimit: IR_BODY_LIMIT },
    async (request) => {
      const { id } = request.params as { id: string };
      const body = objectOf(request.body);
      await deps.service.complete(id, requiredString(body, "worker_id"), body.ir);
      return { ok: true };
    },
  );

  app.post(
    "/internal/v3/pipeline/tasks/:id/fail",
    { preHandler: internal },
    async (request) => {
      const { id } = request.params as { id: string };
      const body = objectOf(request.body);
      await deps.service.fail(
        id,
        requiredString(body, "worker_id"),
        requiredString(body, "error"),
      );
      return { ok: true };
    },
  );

  app.post(
    "/internal/v3/pipeline/versions/:versionId/assets",
    { preHandler: internal, bodyLimit: ASSET_BODY_LIMIT },
    async (request) => {
      const { versionId } = request.params as { versionId: string };
      const parsed = Number(versionId);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        throw new AppError("invalid_argument", 400, "version_id_invalid");
      }
      const rawName = request.headers["x-asset-name"];
      const encodedName = typeof rawName === "string" ? rawName : "";
      let fileName = "asset";
      try {
        const decoded = decodeURIComponent(encodedName).trim();
        if (decoded !== "") fileName = decoded;
      } catch {
        fileName = encodedName.trim() || "asset";
      }
      const rawMime = request.headers["x-asset-mime"];
      const mimeType = typeof rawMime === "string" && rawMime !== ""
        ? rawMime
        : "application/octet-stream";
      const body = Buffer.isBuffer(request.body)
        ? request.body
        : Buffer.from(typeof request.body === "string" ? request.body : "");
      const stored = await deps.service.storeAsset({
        versionId: parsed,
        fileName,
        mimeType,
        body,
      });
      return { uri: stored.uri };
    },
  );

  app.post(
    "/internal/v3/parse/versions/:versionId/reparse",
    { preHandler: internal },
    async (request) => {
      const { versionId } = request.params as { versionId: string };
      const parsed = Number(versionId);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        throw new AppError("invalid_argument", 400, "version_id_invalid");
      }
      return deps.service.reparse({ versionId: parsed });
    },
  );
}

function contentDisposition(name: string): string {
  const cleaned = safeFileName(name);
  const ascii = Array.from(cleaned, (char) =>
    char.charCodeAt(0) >= 0x20 && char.charCodeAt(0) <= 0x7e ? char : "_",
  ).join("");
  const encoded = encodeURIComponent(cleaned).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

function safeFileName(name: string): string {
  const cleaned = Array.from(name, (char) => {
    const code = char.charCodeAt(0);
    if (char === '"' || char === "\\" || code < 0x20 || code === 0x7f) {
      return "_";
    }
    return char;
  })
    .join("")
    .slice(0, 200);
  return cleaned === "" ? "document" : cleaned;
}

function sameToken(value: string, expected: string): boolean {
  const a = Buffer.from(value);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function objectOf(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  return value as Record<string, unknown>;
}

function requiredString(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== "string" || value === "") {
    throw new AppError("invalid_argument", 400, `${key}_required`);
  }
  return value;
}

function requiredInteger(body: Record<string, unknown>, key: string): number {
  const value = body[key];
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new AppError("invalid_argument", 400, `${key}_required`);
  }
  return parsed;
}
