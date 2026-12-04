import type { AppServer } from "@corekg/framework";
import type { DepartmentService } from "../application/department-service.js";
import type { createAuthenticator } from "./authentication.js";
import {
  optionalInteger,
  optionalNullableString,
  optionalString,
  queryString,
  requireObject,
  requireString,
} from "./http-input.js";

export interface DepartmentRouteDeps {
  departments: DepartmentService;
  authenticator: ReturnType<typeof createAuthenticator>;
}

export function registerDepartmentRoutes(app: AppServer, deps: DepartmentRouteDeps): void {
  const { authenticate } = deps.authenticator;

  app.get("/v3/departments", { preHandler: authenticate }, async (request) => {
    return { items: await deps.departments.list(deps.authenticator.principalOf(request)) };
  });

  app.get("/v3/departments/tree", { preHandler: authenticate }, async (request) => {
    return { items: await deps.departments.tree(deps.authenticator.principalOf(request)) };
  });

  app.post("/v3/departments", { preHandler: authenticate }, async (request) => {
    const body = requireObject(request.body);
    const parentId = optionalNullableString(body, "parent_id");
    const sort = optionalInteger(body, "sort");
    return deps.departments.create(deps.authenticator.principalOf(request), {
      name: requireString(body, "name"),
      ...(parentId === undefined ? {} : { parentId }),
      ...(sort === undefined ? {} : { sort }),
    });
  });

  app.patch("/v3/departments/:id", { preHandler: authenticate }, async (request) => {
    const { id } = request.params as { id: string };
    const body = requireObject(request.body);
    const name = optionalString(body, "name");
    const parentId = optionalNullableString(body, "parent_id");
    const sort = optionalInteger(body, "sort");
    return deps.departments.update(deps.authenticator.principalOf(request), id, {
      ...(name === undefined ? {} : { name }),
      ...(parentId === undefined ? {} : { parentId }),
      ...(sort === undefined ? {} : { sort }),
    });
  });

  app.delete("/v3/departments/:id", { preHandler: authenticate }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const query = requireObject(request.query);
    await deps.departments.archive(
      deps.authenticator.principalOf(request),
      id,
      queryString(query, "force") === "true",
    );
    return reply.status(204).send();
  });
}
