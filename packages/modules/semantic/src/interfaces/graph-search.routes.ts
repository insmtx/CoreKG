import { allowAllPluginGate, AppError, type AppServer, type NamespacePluginGate } from "@corekg/framework";
import { satisfiesReviewerRole, type GraphReadContextAuthority, type NamespaceRolePort } from "@corekg/permission";
import type { GraphSearchKind, GraphSearchMode, GraphSearchPort } from "../application/graph-search-port.js";
import { GRAPH_SEARCH_KINDS } from "../application/graph-search-port.js";
import type { GraphService } from "../application/graph-service.js";
import {
  issueGraphReadContext,
  pathParam,
  queryDate,
  queryLimit,
  queryString,
  requireNamespace,
  type Authenticator,
  type Authorizer,
} from "./http.js";

export interface GraphSearchRouteDeps {
  authenticator: Authenticator;
  authorizer: Authorizer;
  graphs: GraphService;
  authority: GraphReadContextAuthority;
  service: GraphSearchPort;
  gate?: NamespacePluginGate | undefined;
  namespaceRoles: NamespaceRolePort;
  rebuild: (input: { orgId: number; namespaceId: number }) => Promise<{ enqueued: number }>;
}

const MODES: readonly GraphSearchMode[] = ["keyword", "semantic", "hybrid"];

function kindsParam(request: Parameters<Authenticator["principalOf"]>[0]): GraphSearchKind[] | undefined {
  const raw = ((request.query as Record<string, unknown> | undefined) ?? {}).kinds;
  if (raw === undefined) return undefined;
  if (typeof raw !== "string" || raw === "") {
    throw new AppError("invalid_argument", 400, "kinds must be a comma-separated list");
  }
  const kinds = raw.split(",").map((part) => part.trim());
  for (const kind of kinds) {
    if (!GRAPH_SEARCH_KINDS.includes(kind as GraphSearchKind)) {
      throw new AppError("invalid_argument", 400, `unknown kind: ${kind}`);
    }
  }
  return kinds as GraphSearchKind[];
}

function modeParam(request: Parameters<Authenticator["principalOf"]>[0]): GraphSearchMode {
  const raw = queryString(request, "mode");
  if (raw === undefined) return "keyword";
  if (!MODES.includes(raw as GraphSearchMode)) {
    throw new AppError("invalid_argument", 400, "mode must be keyword, semantic or hybrid");
  }
  return raw as GraphSearchMode;
}

/** Full graph search + manual index rebuild (task 3.3). */
export function registerGraphSearchRoutes(app: AppServer, deps: GraphSearchRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;
  const gate = deps.gate ?? allowAllPluginGate;

  app.get("/v3/graphs/:id/nodes/search", { preHandler: authenticate }, async (request) => {
    const caller = principalOf(request);
    const graph = await deps.graphs.get(caller.orgId, pathParam(request, "id"));
    const q = queryString(request, "q");
    if (q === undefined || q.trim() === "") {
      throw new AppError("invalid_argument", 400, "q is required");
    }
    const kinds = kindsParam(request);
    const mode = modeParam(request);
    const ctx = await issueGraphReadContext(deps.authority, caller, graph.namespaceId);
    const result = await deps.service.search(
      {
        query: q,
        ...(kinds === undefined ? {} : { kinds }),
        mode,
        limit: queryLimit(request) ?? 20,
        cursor: queryString(request, "cursor"),
        asOf: queryDate(request, "as_of"),
      },
      ctx,
    );
    return {
      items: result.hits.map((hit) => ({
        kind: hit.kind,
        public_id: hit.publicId,
        title: hit.title,
        content: hit.content,
        score: hit.score,
        evidence: hit.evidence.map((evidence) => ({
          public_id: evidence.publicId,
          type: evidence.type,
          page: evidence.page,
          block_id: evidence.blockId,
          content: evidence.content,
        })),
      })),
      next_cursor: result.nextCursor,
      degraded: result.degraded,
    };
  });

  app.post("/v3/graphs/:id/search-index/rebuild", { preHandler: authenticate }, async (request) => {
    const caller = principalOf(request);
    const graph = await deps.graphs.get(caller.orgId, pathParam(request, "id"));
    await requireNamespace(deps.authorizer, caller, graph.namespaceId, "write");
    await gate.requireEnabled(graph.namespaceId, "semantic.graph");
    // Manager/owner only; api keys without an id cannot hold namespace roles.
    if (caller.kind === "api_key" && caller.apiKeyId === undefined) {
      throw new AppError("reviewer_role_required", 403, "reviewer_role_required");
    }
    const bound = await deps.namespaceRoles.roleNames({
      orgId: caller.orgId,
      namespaceId: graph.namespaceId,
      subjectType: caller.kind,
      subjectId: caller.kind === "api_key" ? caller.apiKeyId! : caller.userId,
    });
    if (!satisfiesReviewerRole(bound, "manager")) {
      throw new AppError("reviewer_role_required", 403, "reviewer_role_required");
    }
    return deps.rebuild({ orgId: caller.orgId, namespaceId: graph.namespaceId });
  });
}