import { AppError, type AppServer } from "@corekg/framework";
import { namespacePluginUpdateSchema } from "@corekg/contracts";
import type { AclAction, ResourceType } from "@corekg/shared";
import type { FastifyRequest } from "fastify";
import type { NamespacePluginService } from "../application/plugin-service.js";

export interface PluginPrincipal {
  kind: "user" | "api_key";
  userId: number;
  orgId: number;
  apiKeyId?: number | undefined;
  sysRole?: string | undefined;
}

export interface PluginAuthenticator {
  authenticate(request: FastifyRequest): Promise<void>;
  principalOf(request: FastifyRequest): PluginPrincipal;
}

export interface PluginSpaceDirectoryLike {
  resolve(orgId: number, publicIds: string[]): Promise<number[]>;
}

export interface PluginAuthorizerLike {
  require(input: {
    principal: PluginPrincipal;
    action: AclAction;
    resourceType: ResourceType;
    resourceId: number;
    namespaceId: number;
  }): Promise<void>;
}

export interface PluginRouteDeps {
  service: NamespacePluginService;
  authenticator: PluginAuthenticator;
  spaces: PluginSpaceDirectoryLike;
  authorizer: PluginAuthorizerLike;
}

export function registerPluginRoutes(app: AppServer, deps: PluginRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;

  const namespaceIdOf = async (request: FastifyRequest): Promise<number> => {
    const { id } = request.params as { id: string };
    const [namespaceId] = await deps.spaces.resolve(principalOf(request).orgId, [id]);
    if (namespaceId === undefined) {
      throw new AppError("not_found", 404, "namespace_not_found");
    }
    return namespaceId;
  };

  const authorize = async (
    request: FastifyRequest,
    action: AclAction,
    namespaceId: number,
  ): Promise<void> => {
    await deps.authorizer.require({
      principal: principalOf(request),
      action,
      resourceType: "space",
      resourceId: namespaceId,
      namespaceId,
    });
  };

  app.get("/v3/namespaces/:id/plugins", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const namespaceId = await namespaceIdOf(request);
    await authorize(request, "read", namespaceId);
    const items = await deps.service.list(principal.orgId, namespaceId);
    return { items };
  });

  app.put("/v3/namespaces/:id/plugins/:key", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const namespaceId = await namespaceIdOf(request);
    await authorize(request, "write", namespaceId);
    const { key } = request.params as { key: string };
    const parsed = namespacePluginUpdateSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw new AppError("invalid_argument", 400, "invalid_request");
    }
    return deps.service.update({
      orgId: principal.orgId,
      namespaceId,
      actorId: principal.userId,
      key,
      ...(parsed.data.enabled === undefined ? {} : { enabled: parsed.data.enabled }),
      ...(parsed.data.config === undefined ? {} : { config: parsed.data.config }),
    });
  });
}
