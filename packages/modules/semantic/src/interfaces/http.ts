import type { AuthenticatedCaller } from "@corekg/shared";
import { AppError } from "@corekg/framework";
import type { FastifyRequest } from "fastify";
import type { z } from "zod";

/** Structural port satisfied by tenancy's authenticator. */
export interface Authenticator {
  authenticate(request: FastifyRequest): Promise<void>;
  principalOf(request: FastifyRequest): AuthenticatedCaller;
}

/** Structural port satisfied by tenancy's `createSpaceDirectory`. */
export interface SpaceDirectory {
  /** Returns internal ids in input order; unknown or cross-org ids throw not_found. */
  resolve(orgId: number, publicIds: string[]): Promise<number[]>;
}

/** Rejects unknown fields so a misspelled key never silently changes behavior. */
export function parseBody<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new AppError("invalid_argument", 400, "invalid request body", {
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}

export async function resolveSpace(
  spaces: SpaceDirectory,
  orgId: number,
  publicId: string,
): Promise<number> {
  const [spaceId] = await spaces.resolve(orgId, [publicId]);
  return spaceId as number;
}

export function queryString(request: FastifyRequest, field: string): string | undefined {
  const value = ((request.query as Record<string, unknown> | undefined) ?? {})[field];
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") {
    throw new AppError("invalid_argument", 400, `${field} must be a string`);
  }
  return value;
}

export function queryLimit(request: FastifyRequest): number | undefined {
  const raw = queryString(request, "limit");
  if (raw === undefined) return undefined;
  const limit = Number(raw);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new AppError("invalid_argument", 400, "limit must be an integer in 1..200");
  }
  return limit;
}

export function queryDate(request: FastifyRequest, field: string): Date | undefined {
  const raw = queryString(request, field);
  if (raw === undefined) return undefined;
  const value = new Date(raw);
  if (Number.isNaN(value.getTime())) {
    throw new AppError("invalid_argument", 400, `${field} must be an ISO timestamp`);
  }
  return value;
}
