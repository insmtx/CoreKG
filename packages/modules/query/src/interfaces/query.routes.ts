import { AppError, type AppServer } from "@corekg/framework";
import {
  queryRunSchema,
  querySaveSchema,
  querySourceRegisterSchema,
} from "@corekg/contracts";
import type { Authorizer, AuthorizerPrincipal } from "@corekg/permission";
import type { FastifyRequest } from "fastify";
import type {
  QueryActor,
  QueryExecutionService,
  QueryRunItem,
} from "../application/query-execution-service.js";
import type { QueryResultService } from "../application/query-result-service.js";
import type { QuerySourceService } from "../application/query-source-service.js";
import type { QueryRun, QuerySource } from "../application/ports.js";
import type { QueryPrincipal } from "../domain/query.js";

export interface QueryAuthenticator {
  authenticate(request: FastifyRequest): Promise<void>;
  principalOf(request: FastifyRequest): AuthorizerPrincipal;
}

export interface QuerySpacesLike {
  resolve(orgId: number, publicIds: string[]): Promise<number[]>;
}

/** Structural slice of `@corekg/chat` AgentDirectory: active agents only. */
export interface QueryAgentDirectory {
  findByPublicId(orgId: number, publicId: string): Promise<{ id: number } | undefined>;
}

export interface QueryRoutesDeps {
  sources: QuerySourceService;
  execution: QueryExecutionService;
  results: QueryResultService;
  authenticator: QueryAuthenticator;
  spaces: QuerySpacesLike;
  authorizer: Authorizer;
  agentDirectory: QueryAgentDirectory;
}

const invalid = (message: string): AppError => new AppError("invalid_argument", 400, message);
const notFound = (): AppError => new AppError("not_found", 404, "not_found");
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

/** Public shapes are built field-by-field so internal ids can never leak (R2/R8). */
function sourceDto(source: QuerySource): Record<string, unknown> {
  return {
    id: source.publicId,
    source_kind: source.sourceKind,
    owner_module: source.ownerModule,
    owner_key: source.ownerKey,
    display_name: source.displayName,
    capabilities: source.capabilities,
    status: source.status,
    created_at: source.createdAt.toISOString(),
    updated_at: source.updatedAt.toISOString(),
  };
}

function runItemDto(item: QueryRunItem): Record<string, unknown> {
  return {
    source_id: item.sourceId,
    status: item.status,
    ...(item.columns === undefined ? {} : { columns: item.columns }),
    ...(item.rows === undefined ? {} : { rows: item.rows }),
    ...(item.rowCount === undefined ? {} : { row_count: item.rowCount }),
    ...(item.bytesReturned === undefined ? {} : { bytes_returned: item.bytesReturned }),
    ...(item.truncated === undefined ? {} : { truncated: item.truncated }),
    ...(item.elapsedMs === undefined ? {} : { elapsed_ms: item.elapsedMs }),
    ...(item.errorCode === undefined ? {} : { error_code: item.errorCode }),
  };
}

function runSummaryDto(run: QueryRun): Record<string, unknown> {
  return {
    id: run.publicId,
    run_kind: run.runKind,
    status: run.status,
    source_count: run.sourceIds.length,
    row_count: run.rowCount,
    bytes_returned: run.bytesReturned,
    elapsed_ms: run.elapsedMs,
    truncated: run.truncated,
    error_code: run.errorCode,
    created_at: run.createdAt.toISOString(),
  };
}

/** AuthorizerPrincipal and QueryPrincipal are structurally identical; re-pinned
 * here so exactOptionalPropertyTypes never carries an explicit undefined. */
function queryPrincipalOf(principal: AuthorizerPrincipal): QueryPrincipal {
  return {
    kind: principal.kind,
    userId: principal.userId,
    orgId: principal.orgId,
    ...(principal.apiKeyId === undefined ? {} : { apiKeyId: principal.apiKeyId }),
    ...(principal.sysRole === undefined ? {} : { sysRole: principal.sysRole }),
  };
}

function parsePagination(query: Record<string, unknown>): { limit: number; offset: number } {
  let limit = DEFAULT_LIMIT;
  let offset = 0;
  if (query.limit !== undefined && query.limit !== "") {
    limit = Number(query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw invalid("invalid_request");
  }
  if (query.offset !== undefined && query.offset !== "") {
    offset = Number(query.offset);
    if (!Number.isInteger(offset) || offset < 0) throw invalid("invalid_request");
  }
  return { limit, offset };
}

export function registerQueryRoutes(app: AppServer, deps: QueryRoutesDeps): void {
  const { authenticate, principalOf } = deps.authenticator;

  const scopeFor = async (
    request: FastifyRequest,
    action: "read" | "write",
  ): Promise<{ principal: AuthorizerPrincipal; namespaceId: number }> => {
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
    return { principal, namespaceId };
  };

  const actorFor = (principal: AuthorizerPrincipal, namespaceId: number): QueryActor => ({
    orgId: principal.orgId,
    namespaceId,
    principal: queryPrincipalOf(principal),
  });

  app.get("/v3/namespaces/:ns/query/sources", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const { ns } = request.params as { ns: string };
    const [namespaceId] = await deps.spaces.resolve(principal.orgId, [ns]);
    if (namespaceId === undefined) throw notFound();
    // Built-ins are inserted before the read guard; ensure only writes the two
    // known rows, and a denial below still answers 403 without listing. (R8)
    await deps.sources.ensureInternalSources(principal.orgId, namespaceId, principal.userId);
    await deps.authorizer.require({
      principal,
      action: "read",
      resourceType: "space",
      resourceId: namespaceId,
      namespaceId,
    });
    const sources = await deps.sources.list(principal.orgId, namespaceId);
    return { items: sources.map(sourceDto) };
  });

  app.post(
    "/v3/namespaces/:ns/query/sources",
    { preHandler: authenticate },
    async (request, reply) => {
      const { principal, namespaceId } = await scopeFor(request, "write");
      const parsed = querySourceRegisterSchema.safeParse(request.body ?? {});
      if (!parsed.success) throw invalid("invalid_request");
      const source = await deps.sources.register({
        orgId: principal.orgId,
        namespaceId,
        actorId: principal.userId,
        sourceKind: parsed.data.source_kind,
        ownerModule: parsed.data.owner_module,
        ownerKey: parsed.data.owner_key,
        displayName: parsed.data.display_name,
        ...(parsed.data.capabilities === undefined
          ? {}
          : { capabilities: parsed.data.capabilities }),
      });
      return reply.status(201).send(sourceDto(source));
    },
  );

  app.post("/v3/namespaces/:ns/query/run", { preHandler: authenticate }, async (request) => {
    const { principal, namespaceId } = await scopeFor(request, "read");
    const parsed = queryRunSchema.safeParse(request.body ?? {});
    if (!parsed.success) throw invalid("invalid_request");
    let agentId: number | undefined;
    if (parsed.data.agent_id !== undefined) {
      const agent = await deps.agentDirectory.findByPublicId(principal.orgId, parsed.data.agent_id);
      if (agent === undefined) {
        throw new AppError("agent_not_active", 404, "agent_not_active");
      }
      agentId = agent.id;
    }
    const result = await deps.execution.execute(
      actorFor(principal, namespaceId),
      {
        mode: parsed.data.mode,
        ...(agentId === undefined ? {} : { agentId }),
        targets: parsed.data.targets.map((target) => ({
          sourceId: target.source_id,
          ...(target.query === undefined ? {} : { query: target.query }),
          ...(target.params === undefined ? {} : { params: target.params }),
          ...(target.input === undefined ? {} : { input: target.input }),
        })),
      },
    );
    return {
      run_id: result.runPublicId,
      status: result.status,
      items: result.items.map(runItemDto),
      elapsed_ms: result.elapsedMs,
    };
  });

  app.post(
    "/v3/namespaces/:ns/query/runs/:id/save",
    { preHandler: authenticate },
    async (request, reply) => {
      const { principal, namespaceId } = await scopeFor(request, "write");
      const parsed = querySaveSchema.safeParse(request.body ?? {});
      if (!parsed.success) throw invalid("invalid_request");
      const { id } = request.params as { id: string };
      const saved = await deps.results.save(actorFor(principal, namespaceId), {
        runPublicId: id,
        title: parsed.data.title,
        columns: parsed.data.columns,
        rows: parsed.data.rows,
        ...(parsed.data.sensitivity === undefined
          ? {}
          : { sensitivity: parsed.data.sensitivity }),
      });
      return reply.status(201).send({
        id: saved.savedResult.publicId,
        run_id: saved.runPublicId,
        title: saved.savedResult.title,
        row_count: saved.savedResult.rowCount,
        asset_id: saved.assetPublicId,
        created_at: saved.savedResult.createdAt.toISOString(),
      });
    },
  );

  app.get("/v3/namespaces/:ns/query/runs", { preHandler: authenticate }, async (request) => {
    const { principal, namespaceId } = await scopeFor(request, "read");
    const { limit, offset } = parsePagination((request.query ?? {}) as Record<string, unknown>);
    const runs = await deps.execution.listRuns(
      { orgId: principal.orgId, namespaceId },
      { limit, offset },
    );
    return { items: runs.map(runSummaryDto), limit, offset };
  });
}
