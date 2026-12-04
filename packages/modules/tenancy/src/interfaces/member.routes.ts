import { AppError, type AppServer } from "@corekg/framework";
import type { MemberService } from "../application/member-service.js";
import type { SysRole } from "../domain/organization.js";
import type { createAuthenticator } from "./authentication.js";
import {
  optionalInteger,
  optionalString,
  optionalStringArray,
  queryString,
  requireObject,
  requireString,
} from "./http-input.js";

export interface MemberRouteDeps {
  members: MemberService;
  authenticator: ReturnType<typeof createAuthenticator>;
}

const SYS_ROLES: readonly SysRole[] = ["sys_admin", "sys_employee", "sys_teacher", "sys_student"];

function readSysRole(body: Record<string, unknown>): SysRole | undefined {
  const value = optionalString(body, "sys_role");
  if (value === undefined) {
    return undefined;
  }
  if (!SYS_ROLES.includes(value as SysRole)) {
    throw new AppError("invalid_argument", 400, "invalid_sys_role");
  }
  return value as SysRole;
}

export function registerMemberRoutes(app: AppServer, deps: MemberRouteDeps): void {
  const { authenticate } = deps.authenticator;

  app.get("/v3/members", { preHandler: authenticate }, async (request) => {
    const query = requireObject(request.query);
    const status = queryString(query, "status");
    const department = queryString(query, "department");
    const cursor = queryString(query, "cursor");
    const limit = optionalInteger(query, "limit");
    return deps.members.list(deps.authenticator.principalOf(request), {
      ...(status === undefined ? {} : { status }),
      ...(department === undefined ? {} : { department }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(limit === undefined ? {} : { limit }),
    });
  });

  app.post("/v3/members", { preHandler: authenticate }, async (request) => {
    const body = requireObject(request.body);
    const email = optionalString(body, "email");
    const phone = optionalString(body, "phone");
    const sysRole = readSysRole(body);
    const departmentIds = optionalStringArray(body, "department_ids");
    return deps.members.create(deps.authenticator.principalOf(request), {
      ...(email === undefined ? {} : { email }),
      ...(phone === undefined ? {} : { phone }),
      name: requireString(body, "name"),
      password: requireString(body, "password"),
      ...(sysRole === undefined ? {} : { sysRole }),
      ...(departmentIds === undefined ? {} : { departmentIds }),
    });
  });

  app.get("/v3/members/:id", { preHandler: authenticate }, async (request) => {
    const { id } = request.params as { id: string };
    return deps.members.get(deps.authenticator.principalOf(request), id);
  });

  app.patch("/v3/members/:id", { preHandler: authenticate }, async (request) => {
    const { id } = request.params as { id: string };
    const body = requireObject(request.body);
    const name = optionalString(body, "name");
    const avatarUrl = optionalString(body, "avatar_url");
    const bio = optionalString(body, "bio");
    const phone = optionalString(body, "phone");
    const sysRole = readSysRole(body);
    const departmentIds = optionalStringArray(body, "department_ids");
    return deps.members.update(deps.authenticator.principalOf(request), id, {
      ...(name === undefined ? {} : { name }),
      ...(avatarUrl === undefined ? {} : { avatarUrl }),
      ...(bio === undefined ? {} : { bio }),
      ...(phone === undefined ? {} : { phone }),
      ...(sysRole === undefined ? {} : { sysRole }),
      ...(departmentIds === undefined ? {} : { departmentIds }),
    });
  });

  app.post("/v3/members/:id/disable", { preHandler: authenticate }, async (request, reply) => {
    const { id } = request.params as { id: string };
    await deps.members.disable(deps.authenticator.principalOf(request), id);
    return reply.status(204).send();
  });

  app.post("/v3/members/:id/password", { preHandler: authenticate }, async (request) => {
    const { id } = request.params as { id: string };
    const body = requireObject(request.body);
    await deps.members.resetPassword(
      deps.authenticator.principalOf(request),
      id,
      requireString(body, "new_password"),
    );
    return { status: "ok" };
  });
}
