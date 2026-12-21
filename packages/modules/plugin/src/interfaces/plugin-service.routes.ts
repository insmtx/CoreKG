import { AppError, type AppServer } from "@corekg/framework";
import {
  pluginServiceRegisterSchema,
  pluginTokenIssueSchema,
} from "@corekg/contracts";
import type { NamespacePluginGate } from "@corekg/framework";
import type { FastifyRequest } from "fastify";
import type { PluginServiceRegistry } from "../application/plugin-service-registry.js";
import type { PluginTokenService } from "../application/plugin-token-service.js";
import type { PluginServiceRecord } from "../domain/plugin-service.js";
import type {
  PluginAuthenticator,
  PluginAuthorizerLike,
  PluginSpaceDirectoryLike,
} from "./plugin.routes.js";

export interface PluginServiceRouteDeps {
  registry: PluginServiceRegistry;
  tokenService: PluginTokenService;
  gate: NamespacePluginGate;
  authenticator: PluginAuthenticator;
  spaces: PluginSpaceDirectoryLike;
  authorizer: PluginAuthorizerLike;
}

/** Public service row: external ids only, no token material. */
const serviceDto = (row: PluginServiceRecord) => ({
  id: row.publicId,
  plugin_key: row.pluginKey,
  plugin_version: row.pluginVersion,
  endpoint: row.endpoint,
  capabilities: row.capabilities,
  status: row.status,
  created_at: row.createdAt.toISOString(),
  updated_at: row.updatedAt.toISOString(),
});

export function registerPluginServiceRoutes(app: AppServer, deps: PluginServiceRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;

  /** User auth -> namespace write -> plugin gate, then the handler validates its body. */
  const scopeOf = async (request: FastifyRequest, pluginKey: string) => {
    const principal = principalOf(request);
    const { ns } = request.params as { ns: string };
    const [namespaceId] = await deps.spaces.resolve(principal.orgId, [ns]);
    if (namespaceId === undefined) {
      throw new AppError("not_found", 404, "namespace_not_found");
    }
    await deps.authorizer.require({
      principal,
      action: "write",
      resourceType: "space",
      resourceId: namespaceId,
      namespaceId,
    });
    await deps.gate.requireEnabled(namespaceId, pluginKey);
    return { orgId: principal.orgId, namespaceId, actorId: principal.userId, pluginKey };
  };

  const registerService = async (request: FastifyRequest) => {
    const { key } = request.params as { key: string };
    const scope = await scopeOf(request, key);
    const parsed = pluginServiceRegisterSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw new AppError("invalid_argument", 400, "invalid_request");
    }
    const row = await deps.registry.register({
      ...scope,
      endpoint: parsed.data.endpoint,
      pluginVersion: parsed.data.plugin_version,
      ...(parsed.data.capabilities === undefined ? {} : { capabilities: parsed.data.capabilities }),
    });
    return serviceDto(row);
  };

  app.post("/v3/namespaces/:ns/plugins/:key/service", { preHandler: authenticate }, registerService);
  app.put("/v3/namespaces/:ns/plugins/:key/service", { preHandler: authenticate }, registerService);

  app.post("/v3/namespaces/:ns/plugins/:key/tokens", { preHandler: authenticate }, async (request) => {
    const { key } = request.params as { key: string };
    const scope = await scopeOf(request, key);
    const parsed = pluginTokenIssueSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw new AppError("invalid_argument", 400, "invalid_request");
    }
    // The plaintext token appears in this response only.
    const issued = await deps.tokenService.issue({
      ...scope,
      scopes: parsed.data.scopes,
      ...(parsed.data.expires_in_days === undefined
        ? {}
        : { expiresInDays: parsed.data.expires_in_days }),
      ...(parsed.data.rotate === undefined ? {} : { rotate: parsed.data.rotate }),
    });
    return {
      token: issued.token,
      token_id: issued.tokenId,
      expires_at: issued.expiresAt.toISOString(),
      scopes: issued.scopes,
    };
  });

  app.delete(
    "/v3/namespaces/:ns/plugins/:key/tokens/:tokenId",
    { preHandler: authenticate },
    async (request) => {
      const { key, tokenId } = request.params as { key: string; tokenId: string };
      const scope = await scopeOf(request, key);
      await deps.tokenService.revoke({ ...scope, tokenId });
      return { token_id: tokenId, revoked: true };
    },
  );
}
