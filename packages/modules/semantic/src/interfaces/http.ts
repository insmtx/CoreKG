import type { AclAction, AuthenticatedCaller, Id, ResourceType } from "@corekg/shared";
import { AppError } from "@corekg/framework";
import type {
  AuthorizedGraphReadContext,
  GraphReadContextAuthority,
} from "@corekg/permission";
import type { FastifyRequest } from "fastify";
import type { z } from "zod";

/** Caller as seen by this module; tenancy's `Principal` satisfies it. */
export interface Caller extends AuthenticatedCaller {
  kind: "user" | "api_key";
}

/** Structural port satisfied by tenancy's authenticator. */
export interface Authenticator {
  authenticate(request: FastifyRequest): Promise<void>;
  principalOf(request: FastifyRequest): Caller;
}

/** Structural copy of the permission module's authorizer. */
export interface Authorizer {
  require(input: {
    principal: Caller;
    action: AclAction;
    resourceType: ResourceType;
    resourceId: Id;
    namespaceId: Id;
  }): Promise<void>;
}

/** Readable namespace ids for list endpoints; the filter is pushed into SQL. */
export interface ReadableNamespaces {
  readNamespaceIds(caller: Caller): Promise<Id[]>;
}

/** Structural port satisfied by tenancy's namespace directory. */
export interface NamespaceDirectory {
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

export async function resolveNamespace(
  directory: NamespaceDirectory,
  orgId: number,
  publicId: string,
): Promise<number> {
  const [namespaceId] = await directory.resolve(orgId, [publicId]);
  return namespaceId as number;
}

export async function requireNamespace(
  authorizer: Authorizer,
  caller: Caller,
  namespaceId: Id,
  action: AclAction,
): Promise<void> {
  await authorizer.require({
    principal: caller,
    action,
    resourceType: "space",
    resourceId: namespaceId,
    namespaceId,
  });
}

/**
 * Mints the read capability for graph read routes. `issue` authorizes the
 * space read itself, so it replaces a separate `requireNamespace(..., "read")`.
 */
export function issueGraphReadContext(
  authority: GraphReadContextAuthority,
  caller: Caller,
  namespaceId: Id,
): Promise<AuthorizedGraphReadContext> {
  return authority.issue({
    caller,
    namespaceId,
    resourceTypes: ["space", "entity", "relation", "fact", "document", "passage", "evidence"],
  });
}

/** Body namespace public id: `namespace_id` wins, with deprecated `namespace_id` fallback. */
export function bodyNamespaceId(input: {
  namespace_id?: string | undefined;
}): string {
  const publicId = input.namespace_id;
  if (publicId === undefined) {
    throw new AppError("invalid_argument", 400, "namespace_id is required");
  }
  return publicId;
}

export function queryString(request: FastifyRequest, field: string): string | undefined {
  const value = ((request.query as Record<string, unknown> | undefined) ?? {})[field];
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") {
    throw new AppError("invalid_argument", 400, `${field} must be a string`);
  }
  return value;
}

/** Query namespace public id: `namespace_id` wins, with deprecated `namespace_id` fallback. */
export function queryNamespacePublicId(request: FastifyRequest): string | undefined {
  return queryString(request, "namespace_id") ?? queryString(request, "namespace_id");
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

/** Strict boolean flag: only "true"/"false" are accepted. */
export function queryBool(request: FastifyRequest, field: string): boolean | undefined {
  const raw = queryString(request, field);
  if (raw === undefined) return undefined;
  if (raw !== "true" && raw !== "false") {
    throw new AppError("invalid_argument", 400, `${field} must be true or false`);
  }
  return raw === "true";
}

/** Optional delete reason from a JSON body `{reason}` or the `reason` query. */
export function deleteReason(request: FastifyRequest): string {
  const body = request.body;
  let reason: unknown;
  if (body !== undefined && body !== null) {
    if (typeof body !== "object" || Array.isArray(body)) {
      throw new AppError("invalid_argument", 400, "invalid request body");
    }
    reason = (body as Record<string, unknown>).reason;
  }
  if (reason === undefined) {
    reason = queryString(request, "reason");
  }
  if (reason === undefined) return "";
  if (typeof reason !== "string" || reason.length > 2000) {
    throw new AppError("invalid_argument", 400, "reason must be a string of at most 2000 characters");
  }
  return reason;
}

/** Public path parameter (public ids are opaque strings, never internal ids). */
export function pathParam(request: { params: unknown }, field: string): string {
  const value = (request.params as Record<string, unknown>)[field];
  if (typeof value !== "string" || value === "") {
    throw new AppError("invalid_argument", 400, `${field} is required`);
  }
  return value;
}
