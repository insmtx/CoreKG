import type { AppServer } from "@corekg/framework";
import type { ApiKeyService } from "../application/api-key-service.js";
import type { createAuthenticator } from "./authentication.js";
import { optionalString, requireObject, requireString } from "./http-input.js";

export interface ApiKeyRouteDeps {
  apiKeys: ApiKeyService;
  authenticator: ReturnType<typeof createAuthenticator>;
}

export function registerApiKeyRoutes(app: AppServer, deps: ApiKeyRouteDeps): void {
  const { authenticate } = deps.authenticator;

  app.get("/v3/api-keys", { preHandler: authenticate }, async (request) => {
    return { items: await deps.apiKeys.list(deps.authenticator.principalOf(request)) };
  });

  app.post("/v3/api-keys", { preHandler: authenticate }, async (request) => {
    const body = requireObject(request.body);
    const expiresAt = optionalString(body, "expires_at");
    const { apiKey, dto } = await deps.apiKeys.create(
      deps.authenticator.principalOf(request),
      {
        name: requireString(body, "name"),
        ...(expiresAt === undefined ? {} : { expiresAt: new Date(expiresAt) }),
      },
    );
    return {
      api_key: apiKey,
      id: dto.id,
      name: dto.name,
      key_prefix: dto.keyPrefix,
      status: dto.status,
      expires_at: dto.expiresAt,
      created_at: dto.createdAt,
    };
  });

  app.delete("/v3/api-keys/:id", { preHandler: authenticate }, async (request, reply) => {
    const { id } = request.params as { id: string };
    await deps.apiKeys.disable(deps.authenticator.principalOf(request), id);
    return reply.status(204).send();
  });
}
