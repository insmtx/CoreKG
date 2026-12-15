import { AppError, type AppServer } from "@corekg/framework";
import type { TenancyService } from "../application/tenancy-service.js";
import { hashApiKey, type Namespace } from "../domain/tenancy.js";
import type { Authenticator } from "./authentication.js";
import { createAuthenticator } from "./authentication.js";

export function registerTenancyRoutes(
  app: AppServer,
  service: TenancyService,
  authenticator: Authenticator = apiKeyAuthenticator(service),
): void {
  const { authenticate, principalOf } = authenticator;

  app.get("/internal/v3/identity/whoami", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const [result, writable] = await Promise.all([
      service.whoami(principal),
      service.writableNamespaceIds(principal),
    ]);
    return {
      user: {
        id: result.user.publicId,
        email: result.user.email,
        display_name: result.user.displayName,
      },
      org: { id: result.org.publicId, name: result.org.name },
      roles: result.roles,
      namespaces: result.namespaces.map((namespace) =>
        namespaceDto(namespace, writable.includes(namespace.id)),
      ),
    };
  });

  app.patch("/v3/organization", { preHandler: authenticate }, async (request) => {
    const body = requireObject(request.body);
    const org = await service.renameOrganization(principalOf(request), requireName(body));
    return { id: org.publicId, name: org.name, logo: "" };
  });

  // Transitional alias: old clients may still call /v3/spaces; workspace is ignored.
  for (const prefix of ["/v3/namespaces", "/v3/spaces"]) {
    registerNamespaceRoutes(app, prefix, service, authenticator);
  }
}

function registerNamespaceRoutes(
  app: AppServer,
  prefix: string,
  service: TenancyService,
  authenticator: Authenticator,
): void {
  const { authenticate, principalOf } = authenticator;

  app.get(prefix, { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const [items, writable] = await Promise.all([
      service.listNamespaces(principal),
      service.writableNamespaceIds(principal),
    ]);
    return {
      items: items.map((namespace) => namespaceDto(namespace, writable.includes(namespace.id))),
      nextCursor: null,
    };
  });

  app.post(prefix, { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const body = requireObject(request.body);
    const description = optionalText(body, "description");
    const namespace = await service.createNamespace(principal, {
      name: requireName(body),
      ...(description === undefined ? {} : { description }),
    });
    return namespaceDto(namespace, true);
  });

  app.get(`${prefix}/:id`, { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    const [namespace, writable] = await Promise.all([
      service.getNamespace(principal, id),
      service.writableNamespaceIds(principal),
    ]);
    return namespaceDto(namespace, writable.includes(namespace.id));
  });

  app.get(`${prefix}/:id/acl`, { preHandler: authenticate }, async (request) => {
    const { id } = request.params as { id: string };
    return service.getNamespaceAcl(principalOf(request), id);
  });

  app.put(`${prefix}/:id/acl`, { preHandler: authenticate }, async (request) => {
    const { id } = request.params as { id: string };
    const body = requireObject(request.body);
    return service.updateNamespaceAcl(principalOf(request), id, {
      scope: readNamespaceScope(body.public_scope),
      managerIds: requireStringArray(body, "manager_ids"),
      viewerIds: requireStringArray(body, "scope_ids"),
    });
  });

  app.patch(`${prefix}/:id`, { preHandler: authenticate }, async (request) => {
    const { id } = request.params as { id: string };
    const body = requireObject(request.body);
    const name = body.name === undefined ? undefined : requireName(body);
    const description = optionalText(body, "description");
    const namespace = await service.updateNamespace(principalOf(request), id, {
      ...(name === undefined ? {} : { name }),
      ...(description === undefined ? {} : { description }),
    });
    return namespaceDto(namespace, true);
  });

  app.delete(`${prefix}/:id`, { preHandler: authenticate }, async (request, reply) => {
    const { id } = request.params as { id: string };
    await service.archiveNamespace(principalOf(request), id);
    return reply.status(204).send();
  });
}

function apiKeyAuthenticator(service: TenancyService): Authenticator {
  return createAuthenticator({
    async authenticate(token) {
      const principal = await service.authenticate(hashApiKey(token));
      if (principal === undefined) {
        throw new AppError("unauthenticated", 401, "invalid api key");
      }
      return principal;
    },
  });
}

function namespaceDto(namespace: Namespace, isAdmin = false) {
  return {
    id: namespace.publicId,
    name: namespace.name,
    description: namespace.description,
    status: namespace.status,
    created_at: namespace.createdAt.toISOString(),
    is_admin: isAdmin,
  };
}

function readNamespaceScope(value: unknown): "company" | "custom" {
  if (value === "company" || value === "custom") {
    return value;
  }
  throw new AppError("invalid_argument", 400, "public_scope must be company or custom");
}

function requireStringArray(body: Record<string, unknown>, field: string): string[] {
  const value = body[field];
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new AppError("invalid_argument", 400, `${field} must be a string array`);
  }
  return value as string[];
}

function requireObject(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new AppError("invalid_argument", 400, "expected a JSON object");
  }
  return value as Record<string, unknown>;
}

function requireName(body: Record<string, unknown>): string {
  return requireString(body, "name");
}

function requireString(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  if (typeof value !== "string" || value.trim() === "") {
    throw new AppError("invalid_argument", 400, `${field} is required`);
  }
  const trimmed = value.trim();
  if (trimmed.length > 200) {
    throw new AppError("invalid_argument", 400, `${field} is too long`);
  }
  return trimmed;
}

/** Free-form text that may be empty; only the length is bounded. */
function optionalText(body: Record<string, unknown>, field: string): string | undefined {
  const value = body[field];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new AppError("invalid_argument", 400, `${field} must be a string`);
  }
  if (value.length > 2000) {
    throw new AppError("invalid_argument", 400, `${field} is too long`);
  }
  return value;
}
