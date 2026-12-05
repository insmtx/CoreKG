import { AppError, type AppServer } from "@corekg/framework";
import type { TenancyService } from "../application/tenancy-service.js";
import { hashApiKey, type Space, type SpaceType, type Workspace } from "../domain/tenancy.js";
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
      service.writableSpaceIds(principal),
    ]);
    return {
      user: {
        id: result.user.publicId,
        email: result.user.email,
        display_name: result.user.displayName,
      },
      org: { id: result.org.publicId, name: result.org.name },
      roles: result.roles,
      spaces: result.spaces.map((space) => spaceDto(space, writable.includes(space.id))),
    };
  });

  app.patch("/v3/organization", { preHandler: authenticate }, async (request) => {
    const body = requireObject(request.body);
    const org = await service.renameOrganization(principalOf(request), requireName(body));
    return { id: org.publicId, name: org.name, logo: "" };
  });

  app.get("/v3/workspaces", { preHandler: authenticate }, async (request) => {
    const items = await service.listWorkspaces(principalOf(request).orgId);
    return { items: items.map(workspaceDto), nextCursor: null };
  });

  app.post("/v3/workspaces", { preHandler: authenticate }, async (request) => {
    const body = requireObject(request.body);
    const name = requireName(body);
    const workspace = await service.createWorkspace(principalOf(request).orgId, name);
    return workspaceDto(workspace);
  });

  app.get("/v3/spaces", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const workspace = optionalString(requireObject(request.query), "workspace");
    const [items, writable] = await Promise.all([
      service.listSpaces(principal, workspace),
      service.writableSpaceIds(principal),
    ]);
    return {
      items: items.map((space) => spaceDto(space, writable.includes(space.id))),
      nextCursor: null,
    };
  });

  app.post("/v3/spaces", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const body = requireObject(request.body);
    const space = await service.createSpace(
      principal.orgId,
      {
        workspacePublicId: requireString(body, "workspace"),
        name: requireName(body),
        type: readSpaceType(body.type),
        ...readSpaceMetadata(body),
      },
      principal.userId,
    );
    return spaceDto(space, true);
  });

  app.get("/v3/spaces/:id", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    const [space, writable] = await Promise.all([
      service.getSpace(principal, id),
      service.writableSpaceIds(principal),
    ]);
    return spaceDto(space, writable.includes(space.id));
  });

  app.get("/v3/spaces/:id/acl", { preHandler: authenticate }, async (request) => {
    const { id } = request.params as { id: string };
    return service.getSpaceAcl(principalOf(request), id);
  });

  app.put("/v3/spaces/:id/acl", { preHandler: authenticate }, async (request) => {
    const { id } = request.params as { id: string };
    const body = requireObject(request.body);
    return service.updateSpaceAcl(principalOf(request), id, {
      scope: readSpaceScope(body.public_scope),
      managerIds: requireStringArray(body, "manager_ids"),
      viewerIds: requireStringArray(body, "scope_ids"),
    });
  });

  app.patch("/v3/spaces/:id", { preHandler: authenticate }, async (request) => {
    const { id } = request.params as { id: string };
    const body = requireObject(request.body);
    const name = body.name === undefined ? undefined : requireName(body);
    const description = optionalText(body, "description");
    const space = await service.updateSpace(principalOf(request), id, {
      ...(name === undefined ? {} : { name }),
      ...(description === undefined ? {} : { description }),
    });
    return spaceDto(space, true);
  });

  app.delete("/v3/spaces/:id", { preHandler: authenticate }, async (request, reply) => {
    const { id } = request.params as { id: string };
    await service.archiveSpace(principalOf(request), id);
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

function workspaceDto(workspace: Workspace) {
  return { id: workspace.publicId, name: workspace.name, status: workspace.status };
}

function spaceDto(space: Space, isAdmin = false) {
  return {
    id: space.publicId,
    name: space.name,
    description: space.description,
    type: space.type,
    status: space.status,
    data_source_type: space.dataSourceType,
    data_source_subtype: space.dataSourceSubtype,
    created_at: space.createdAt.toISOString(),
    is_admin: isAdmin,
  };
}

function readSpaceScope(value: unknown): "company" | "custom" {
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

function readSpaceMetadata(body: Record<string, unknown>): {
  description?: string;
  dataSourceType?: string;
  dataSourceSubtype?: string;
} {
  const description = optionalText(body, "description");
  const dataSourceType = optionalText(body, "data_source_type");
  const dataSourceSubtype = optionalText(body, "data_source_subtype");
  return {
    ...(description === undefined ? {} : { description }),
    ...(dataSourceType === undefined ? {} : { dataSourceType }),
    ...(dataSourceSubtype === undefined ? {} : { dataSourceSubtype }),
  };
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

function optionalString(body: Record<string, unknown>, field: string): string | undefined {
  const value = body[field];
  if (value === undefined) {
    return undefined;
  }
  return requireString(body, field);
}

function readSpaceType(value: unknown): SpaceType {
  if (value === undefined) {
    return "team";
  }
  if (value === "team" || value === "personal" || value === "company" || value === "graph") {
    return value;
  }
  throw new AppError("invalid_argument", 400, "type must be team, personal, company or graph");
}
