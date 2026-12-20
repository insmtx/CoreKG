import { AppError, type AppServer } from "@corekg/framework";
import { memoryCorrectSchema, memoryCreateSchema, memoryRecallSchema } from "@corekg/contracts";
import type { AgentDirectory } from "@corekg/chat";
import type { AuthorizerPrincipal } from "@corekg/permission";
import type { FastifyRequest } from "fastify";
import { MEMORY_SCOPES, MEMORY_TYPES, type MemoryItem } from "../domain/memory.js";
import type { MemoryActor } from "../application/ports.js";
import type { MemoryRecallService } from "../application/memory-recall-service.js";
import type { MemoryWriteService } from "../application/memory-write-service.js";

export interface MemoryAuthenticator {
  authenticate(request: FastifyRequest): Promise<void>;
  principalOf(request: FastifyRequest): AuthorizerPrincipal;
}

export interface MemorySpacesLike {
  resolve(orgId: number, publicIds: string[]): Promise<number[]>;
}

export interface MemoryAuthorizerLike {
  require(input: {
    principal: AuthorizerPrincipal;
    action: "read" | "write";
    resourceType: "space";
    resourceId: number;
    namespaceId?: number;
  }): Promise<void>;
}

export interface MemoryRoutesDeps {
  writeService: MemoryWriteService;
  recallService: MemoryRecallService;
  authenticator: MemoryAuthenticator;
  spaces: MemorySpacesLike;
  authorizer: MemoryAuthorizerLike;
  agentDirectory: AgentDirectory;
}

const invalid = (message: string): AppError => new AppError("invalid_argument", 400, message);
const notFound = (): AppError => new AppError("not_found", 404, "not_found");
const forbidden = (reason: string): AppError => new AppError("permission_denied", 403, reason);

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

/** Strict public row per memoryItemResponseSchema: public id only, no internals. */
function itemDto(item: MemoryItem): Record<string, unknown> {
  return {
    id: item.publicId,
    scope_type: item.scopeType,
    memory_type: item.memoryType,
    content: item.content,
    structured: item.structured,
    importance: item.importance,
    confidence: item.confidence,
    sensitivity: item.sensitivity,
    provenance: item.provenance,
    status: item.status,
    expires_at: item.expiresAt?.toISOString() ?? null,
    created_at: item.createdAt.toISOString(),
    updated_at: item.updatedAt.toISOString(),
  };
}

function enumParam<T extends string>(value: unknown, allowed: readonly T[], name: string): T | undefined {
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    throw invalid(`invalid ${name}`);
  }
  return value as T;
}

function parsePagination(query: Record<string, unknown>): { limit: number; offset: number } {
  let limit = DEFAULT_LIMIT;
  let offset = 0;
  if (query["limit"] !== undefined && query["limit"] !== "") {
    limit = Number(query["limit"]);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw invalid("invalid limit");
  }
  if (query["offset"] !== undefined && query["offset"] !== "") {
    offset = Number(query["offset"]);
    if (!Number.isInteger(offset) || offset < 0) throw invalid("invalid offset");
  }
  return { limit, offset };
}

export function registerMemoryRoutes(app: AppServer, deps: MemoryRoutesDeps): void {
  const { authenticate, principalOf } = deps.authenticator;

  /**
   * Auth -> resolve :ns (404) -> namespace ACL (before any personal row is
   * touched, design §10.1) -> resolve optional agent_id to an active Agent.
   */
  const actorFor = async (
    request: FastifyRequest,
    action: "read" | "write",
    agentPublicId?: string,
  ): Promise<MemoryActor> => {
    const principal = principalOf(request);
    const { ns } = request.params as { ns: string };
    const [namespaceId] = await deps.spaces.resolve(principal.orgId, [ns]);
    if (namespaceId === undefined) throw notFound();
    await deps.authorizer.require({
      principal,
      action,
      resourceType: "space",
      resourceId: namespaceId,
      namespaceId,
    });
    const query = (request.query ?? {}) as Record<string, unknown>;
    const raw = agentPublicId ?? (typeof query["agent_id"] === "string" ? query["agent_id"] : undefined);
    let agentId: number | undefined;
    if (raw !== undefined && raw !== "") {
      const agent = await deps.agentDirectory.findByPublicId(principal.orgId, raw);
      if (agent === undefined) throw forbidden("agent_not_active");
      agentId = agent.id;
    }
    return {
      orgId: principal.orgId,
      namespaceId,
      userId: principal.userId,
      ...(principal.apiKeyId === undefined ? {} : { apiKeyId: principal.apiKeyId }),
      ...(agentId === undefined ? {} : { agentId }),
      ...(principal.sysRole === undefined ? {} : { sysRole: principal.sysRole }),
      namespacePublicId: ns,
    };
  };

  app.get("/v3/namespaces/:ns/memory/items", { preHandler: authenticate }, async (request) => {
    const query = (request.query ?? {}) as Record<string, unknown>;
    const scopeType = enumParam(query["scope_type"], MEMORY_SCOPES, "scope_type");
    const memoryType = enumParam(query["memory_type"], MEMORY_TYPES, "memory_type");
    const { limit, offset } = parsePagination(query);
    const actor = await actorFor(request, "read");
    const items = await deps.recallService.list(actor, {
      limit,
      offset,
      ...(scopeType === undefined ? {} : { scopeType }),
      ...(memoryType === undefined ? {} : { memoryType }),
    });
    return items.map(itemDto);
  });

  app.post("/v3/namespaces/:ns/memory/items", { preHandler: authenticate }, async (request, reply) => {
    const parsed = memoryCreateSchema.safeParse(request.body);
    if (!parsed.success) throw invalid("invalid_request");
    const actor = await actorFor(request, "write");
    const result = await deps.writeService.write(actor, {
      scope: { scopeType: parsed.data.scope_type },
      memoryType: parsed.data.memory_type,
      content: parsed.data.content,
      ...(parsed.data.structured === undefined ? {} : { structured: parsed.data.structured }),
      ...(parsed.data.importance === undefined ? {} : { importance: parsed.data.importance }),
      ...(parsed.data.confidence === undefined ? {} : { confidence: parsed.data.confidence }),
      ...(parsed.data.sensitivity === undefined ? {} : { sensitivity: parsed.data.sensitivity }),
      ...(parsed.data.provenance === undefined ? {} : { provenance: parsed.data.provenance }),
    });
    if ("skipped" in result) return reply.status(200).send({ skipped: result.skipped });
    return reply.status(201).send(itemDto(result.item));
  });

  app.post("/v3/namespaces/:ns/memory/recall", { preHandler: authenticate }, async (request) => {
    const parsed = memoryRecallSchema.safeParse(request.body);
    if (!parsed.success) throw invalid("invalid_request");
    const actor = await actorFor(request, "read", parsed.data.agent_id);
    const outcome = await deps.recallService.recall(actor, {
      query: parsed.data.query,
      ...(parsed.data.scopes === undefined ? {} : { scopes: parsed.data.scopes }),
      ...(parsed.data.top_k === undefined ? {} : { topK: parsed.data.top_k }),
    });
    return {
      items: outcome.items.map(({ item, score }) => ({ item: itemDto(item), score })),
      vector_used: outcome.vectorUsed,
      degraded: outcome.degraded,
    };
  });

  app.get("/v3/namespaces/:ns/memory/export", { preHandler: authenticate }, async (request) => {
    const query = (request.query ?? {}) as Record<string, unknown>;
    const scopeType = enumParam(query["scope_type"], MEMORY_SCOPES, "scope_type");
    const memoryType = enumParam(query["memory_type"], MEMORY_TYPES, "memory_type");
    const actor = await actorFor(request, "read");
    const result = await deps.recallService.export(actor, {
      ...(scopeType === undefined ? {} : { scopeType }),
      ...(memoryType === undefined ? {} : { memoryType }),
    });
    return { exported_at: result.exportedAt, items: result.items.map(itemDto) };
  });

  app.patch("/v3/namespaces/:ns/memory/items/:id", { preHandler: authenticate }, async (request) => {
    const parsed = memoryCorrectSchema.safeParse(request.body);
    if (!parsed.success) throw invalid("invalid_request");
    const actor = await actorFor(request, "write");
    const { id } = request.params as { id: string };
    const item = await deps.writeService.correct(actor, id, {
      ...(parsed.data.content === undefined ? {} : { content: parsed.data.content }),
      ...(parsed.data.structured === undefined ? {} : { structured: parsed.data.structured }),
      ...(parsed.data.importance === undefined ? {} : { importance: parsed.data.importance }),
      ...(parsed.data.confidence === undefined ? {} : { confidence: parsed.data.confidence }),
      ...(parsed.data.sensitivity === undefined ? {} : { sensitivity: parsed.data.sensitivity }),
    });
    return itemDto(item);
  });

  app.delete("/v3/namespaces/:ns/memory/items/:id", { preHandler: authenticate }, async (request, reply) => {
    const actor = await actorFor(request, "write");
    const { id } = request.params as { id: string };
    await deps.writeService.forget(actor, id);
    return reply.status(204).send();
  });
}
