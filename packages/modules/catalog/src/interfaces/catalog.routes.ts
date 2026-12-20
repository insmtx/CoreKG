import { AppError, type AppServer } from "@corekg/framework";
import {
  catalogAssetListQuerySchema,
  retentionPolicyUpdateSchema,
  type RetentionPolicyResponse,
} from "@corekg/contracts";
import type {
  AuthorizerPrincipal,
  SensitivityGate,
  SensitivityLevel,
} from "@corekg/permission";
import type { FastifyRequest } from "fastify";
import type { CatalogService } from "../application/catalog-service.js";
import { DATA_CLASSES, type CatalogAsset, type LineageGraph, type RetentionPolicyValue } from "../domain/catalog.js";

export interface CatalogAuthenticator {
  authenticate(request: FastifyRequest): Promise<void>;
  principalOf(request: FastifyRequest): AuthorizerPrincipal;
}

export interface CatalogSpacesLike {
  resolve(orgId: number, publicIds: string[]): Promise<number[]>;
  publicIds(orgId: number, ids: number[]): Promise<Map<number, string>>;
}

export interface CatalogAuthorizerLike {
  require(input: {
    principal: AuthorizerPrincipal;
    action: "read" | "write";
    resourceType: "space";
    resourceId: number;
    namespaceId?: number;
  }): Promise<void>;
}

export interface CatalogRoutesDeps {
  service: CatalogService;
  authenticator: CatalogAuthenticator;
  spaces: CatalogSpacesLike;
  authorizer: CatalogAuthorizerLike;
  sensitivity: SensitivityGate;
  /** Namespaces the caller may read; from PermissionService.readableNamespaceIds. */
  listReadableNamespaceIds: (principal: AuthorizerPrincipal) => Promise<number[]>;
}

const invalid = (message: string): AppError => new AppError("invalid_argument", 400, message);
const notFound = (): AppError => new AppError("not_found", 404, "not_found");
const forbidden = (): AppError =>
  new AppError("permission_denied", 403, "permission_denied");
const DEFAULT_LIMIT = 50;

function assetDto(
  asset: CatalogAsset,
  namespacePublicId: string | undefined,
): Record<string, unknown> {
  return {
    id: asset.publicId,
    namespace_id: namespacePublicId ?? null,
    asset_type: asset.assetType,
    owner_module: asset.ownerModule,
    owner_key: asset.ownerKey,
    display_name: asset.displayName,
    description: asset.description,
    sensitivity: asset.sensitivity,
    retention_class: asset.retentionClass,
    status: asset.status,
    created_at: asset.createdAt.toISOString(),
    updated_at: asset.updatedAt.toISOString(),
  };
}

function lineageDto(graph: LineageGraph): Record<string, unknown> {
  return {
    root_id: graph.rootPublicId,
    nodes: graph.nodes.map((node) => ({
      id: node.publicId,
      asset_type: node.assetType,
      display_name: node.displayName,
      sensitivity: node.sensitivity,
      status: node.status,
    })),
    edges: graph.edges.map((edge) => ({
      from_asset_id: edge.fromAssetPublicId,
      to_asset_id: edge.toAssetPublicId,
      relation: edge.relation,
      detail: edge.detail,
    })),
  };
}

export function registerCatalogRoutes(app: AppServer, deps: CatalogRoutesDeps): void {
  const { authenticate, principalOf } = deps.authenticator;

  const resolveNamespaceId = async (orgId: number, publicId: string): Promise<number> => {
    const [namespaceId] = await deps.spaces.resolve(orgId, [publicId]);
    if (namespaceId === undefined) throw notFound();
    return namespaceId;
  };

  /**
   * Readable namespace set for org-wide queries. Org-level assets
   * (namespace_id=0) are sys_admin-only per the design spec, so 0 joins the
   * readable set for sys_admin.
   */
  const readableNamespaces = async (principal: AuthorizerPrincipal): Promise<number[]> => {
    const ids = await deps.listReadableNamespaceIds(principal);
    if (principal.sysRole === "sys_admin" && !ids.includes(0)) ids.push(0);
    return ids;
  };

  /** Per-namespace visible sensitivity levels; namespace 0 exists only for sys_admin. */
  const readLevels = async (principal: AuthorizerPrincipal, namespaceId: number): Promise<SensitivityLevel[]> => {
    if (namespaceId === 0) {
      if (principal.sysRole !== "sys_admin") throw forbidden();
      return ["public", "internal", "confidential", "restricted"];
    }
    const scope = await deps.sensitivity.readScope({
      principal,
      namespaceId,
      action: "read",
    });
    // shortcut: SensitivityGate restrictedAllowIds are file-resource ids and
    // catalog assets have no allow-list resource type, so restricted rows stay
    // gated by sys_admin levels only; widen when catalog_asset ACLs land.
    return scope.levels;
  };

  const scopeMap = async (
    principal: AuthorizerPrincipal,
    namespaceIds: number[],
  ): Promise<Map<number, SensitivityLevel[]>> => {
    const scopes = new Map<number, SensitivityLevel[]>();
    for (const namespaceId of namespaceIds) {
      scopes.set(namespaceId, await readLevels(principal, namespaceId));
    }
    return scopes;
  };

  app.get("/v3/catalog/assets", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const parsed = catalogAssetListQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) throw invalid("invalid_request");
    const limit = parsed.data.limit ?? DEFAULT_LIMIT;
    const offset = parsed.data.offset ?? 0;
    const namespaceIds =
      parsed.data.namespace_id === undefined
        ? await readableNamespaces(principal)
        : [await resolveNamespaceId(principal.orgId, parsed.data.namespace_id)];
    const scopes = await scopeMap(principal, namespaceIds);
    // One scoped query per namespace keeps confidential visibility exact per
    // namespace (a flat union of levels would leak across writable ns).
    const pages: CatalogAsset[][] = [];
    for (const [namespaceId, levels] of scopes) {
      pages.push(
        await deps.service.listAssets({
          orgId: principal.orgId,
          namespaceIds: [namespaceId],
          sensitivityLevels: levels,
          restrictedAllowIds: [],
          ...(parsed.data.type === undefined ? {} : { assetTypes: [parsed.data.type] }),
          // shortcut: (offset+limit) per namespace keeps global pagination
          // honest at v1 scale; switch to a single scoped SQL when lists grow.
          limit: offset + limit,
          offset: 0,
        }),
      );
    }
    const merged = pages
      .flat()
      .sort(
        (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id,
      )
      .slice(offset, offset + limit);
    const publicIds = await deps.spaces.publicIds(
      principal.orgId,
      [...new Set(merged.map((asset) => asset.namespaceId))],
    );
    return {
      items: merged.map((asset) => assetDto(asset, publicIds.get(asset.namespaceId))),
      limit,
      offset,
    };
  });

  const readableAsset = async (principal: AuthorizerPrincipal, assetId: string): Promise<CatalogAsset> => {
    const namespaceIds = await readableNamespaces(principal);
    if (namespaceIds.length === 0) throw notFound();
    const asset = await deps.service.getAsset({
      orgId: principal.orgId,
      assetPublicId: assetId,
      namespaceIds,
    });
    const levels = await readLevels(principal, asset.namespaceId);
    if (!levels.includes(asset.sensitivity)) throw notFound();
    return asset;
  };

  app.get("/v3/catalog/assets/:id", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    const asset = await readableAsset(principal, id);
    const publicIds = await deps.spaces.publicIds(principal.orgId, [asset.namespaceId]);
    return assetDto(asset, publicIds.get(asset.namespaceId));
  });

  app.get(
    "/v3/catalog/assets/:id/lineage",
    { preHandler: authenticate },
    async (request) => {
      const principal = principalOf(request);
      const { id } = request.params as { id: string };
      const query = (request.query ?? {}) as Record<string, unknown>;
      let depth: number | undefined;
      if (query.depth !== undefined && query.depth !== "") {
        const parsedDepth = Number(query.depth);
        if (!Number.isInteger(parsedDepth) || parsedDepth < 1 || parsedDepth > 5) {
          throw invalid("invalid_request");
        }
        depth = parsedDepth;
      }
      // readableAsset also gates the root here; scopes gate every other node.
      const root = await readableAsset(principal, id);
      const scopes = await scopeMap(principal, await readableNamespaces(principal));
      const graph = await deps.service.traceLineageScoped({
        orgId: principal.orgId,
        assetPublicId: root.publicId,
        ...(depth === undefined ? {} : { depth }),
        scopeByNamespace: scopes,
      });
      return lineageDto(graph);
    },
  );

  const namespaceGuard = async (
    request: FastifyRequest,
    action: "read" | "write",
  ): Promise<number> => {
    const principal = principalOf(request);
    const { ns } = request.params as { ns: string };
    const namespaceId = await resolveNamespaceId(principal.orgId, ns);
    await deps.authorizer.require({
      principal,
      action,
      resourceType: "space",
      resourceId: namespaceId,
      namespaceId,
    });
    return namespaceId;
  };

  const retentionDto = (value: RetentionPolicyValue): RetentionPolicyResponse => ({
    data_class: value.dataClass,
    retain_days: value.retainDays,
    delete_mode: value.deleteMode,
    source: value.source,
  });

  /** §8.1: retention policy routes on a Namespace require Namespace write. */
  app.get(
    "/v3/namespaces/:ns/retention-policies",
    { preHandler: authenticate },
    async (request) => {
      const principal = principalOf(request);
      const namespaceId = await namespaceGuard(request, "write");
      const items: RetentionPolicyResponse[] = [];
      for (const dataClass of DATA_CLASSES) {
        items.push(
          retentionDto(
            await deps.service.resolveRetention({ orgId: principal.orgId, namespaceId, dataClass }),
          ),
        );
      }
      return { items };
    },
  );

  const putRetention = async (request: FastifyRequest, namespaceId: number) => {
    const principal = principalOf(request);
    const parsed = retentionPolicyUpdateSchema.safeParse(request.body ?? {});
    if (!parsed.success) throw invalid("invalid_request");
    const value = await deps.service.setRetentionOverride({
      orgId: principal.orgId,
      namespaceId,
      dataClass: parsed.data.data_class,
      retainDays: parsed.data.retain_days,
      deleteMode: parsed.data.delete_mode,
      actorId: principal.userId,
    });
    return retentionDto(value);
  };

  app.put(
    "/v3/namespaces/:ns/retention-policies",
    { preHandler: authenticate },
    async (request) => {
      const namespaceId = await namespaceGuard(request, "write");
      return putRetention(request, namespaceId);
    },
  );

  const orgGuard = (request: FastifyRequest): AuthorizerPrincipal => {
    const principal = principalOf(request);
    // Org-level overrides (namespace_id=0) are sys_admin-only.
    if (principal.sysRole !== "sys_admin") throw forbidden();
    return principal;
  };

  app.get("/v3/org/retention-policies", { preHandler: authenticate }, async (request) => {
    const principal = orgGuard(request);
    const items: RetentionPolicyResponse[] = [];
    for (const dataClass of DATA_CLASSES) {
      items.push(
        retentionDto(
          await deps.service.resolveRetention({ orgId: principal.orgId, namespaceId: 0, dataClass }),
        ),
      );
    }
    return { items };
  });

  app.put("/v3/org/retention-policies", { preHandler: authenticate }, async (request) => {
    orgGuard(request);
    return putRetention(request, 0);
  });
}
