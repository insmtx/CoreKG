import { AppError, type AppServer } from "@corekg/framework";
import type { FastifyRequest } from "fastify";
import type { TenancyService } from "../application/tenancy-service.js";
import {
  hashApiKey,
  type Principal,
  type Space,
  type SpaceType,
  type Workspace,
} from "../domain/tenancy.js";

export function registerTenancyRoutes(app: AppServer, service: TenancyService): void {
  // Request-scoped without module augmentation; the preHandler always runs first.
  const principals = new WeakMap<FastifyRequest, Principal>();

  const authenticate = async (request: FastifyRequest): Promise<void> => {
    const header = request.headers.authorization;
    const token = header?.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
    if (token === "") {
      throw new AppError("unauthenticated", 401, "missing bearer token");
    }
    const principal = await service.authenticate(hashApiKey(token));
    if (principal === undefined) {
      throw new AppError("unauthenticated", 401, "invalid api key");
    }
    principals.set(request, principal);
  };

  const principalOf = (request: FastifyRequest): Principal => {
    const principal = principals.get(request);
    if (principal === undefined) {
      throw new AppError("unauthenticated", 401, "not authenticated");
    }
    return principal;
  };

  app.get("/internal/v3/identity/whoami", { preHandler: authenticate }, async (request) => {
    const result = await service.whoami(principalOf(request));
    return {
      user: {
        id: result.user.publicId,
        email: result.user.email,
        display_name: result.user.displayName,
      },
      org: { id: result.org.publicId, name: result.org.name },
      roles: result.roles,
      spaces: result.spaces.map(spaceDto),
    };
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
    const workspace = optionalString(requireObject(request.query), "workspace");
    const items = await service.listSpaces(principalOf(request).orgId, workspace);
    return { items: items.map(spaceDto), nextCursor: null };
  });

  app.post("/v3/spaces", { preHandler: authenticate }, async (request) => {
    const body = requireObject(request.body);
    const space = await service.createSpace(principalOf(request).orgId, {
      workspacePublicId: requireString(body, "workspace"),
      name: requireName(body),
      type: readSpaceType(body.type),
    });
    return spaceDto(space);
  });
}

function workspaceDto(workspace: Workspace) {
  return { id: workspace.publicId, name: workspace.name, status: workspace.status };
}

function spaceDto(space: Space) {
  return { id: space.publicId, name: space.name, type: space.type, status: space.status };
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
  if (value === "team" || value === "personal" || value === "company") {
    return value;
  }
  throw new AppError("invalid_argument", 400, "type must be team, personal or company");
}
