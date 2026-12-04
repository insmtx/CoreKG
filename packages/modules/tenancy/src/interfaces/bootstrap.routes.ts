import type { AppServer } from "@corekg/framework";
import type { BootstrapService } from "../application/bootstrap-service.js";
import { optionalString, requireObject, requireString } from "./http-input.js";

export interface BootstrapRouteDeps {
  bootstrap: BootstrapService;
}

export function registerBootstrapRoutes(app: AppServer, deps: BootstrapRouteDeps): void {
  app.get("/v3/bootstrap/status", async () => {
    const status = await deps.bootstrap.status();
    return { initialized: status.initialized, login_url: status.loginUrl };
  });

  app.post("/v3/bootstrap", async (request, reply) => {
    const body = requireObject(request.body);
    const adminName = optionalString(body, "admin_name");
    const domainName = optionalString(body, "domain_name");
    await deps.bootstrap.initialize({
      orgName: requireString(body, "org_name"),
      adminEmail: requireString(body, "admin_email"),
      adminPassword: requireString(body, "admin_password"),
      ...(adminName === undefined ? {} : { adminName }),
      ...(domainName === undefined ? {} : { domainName }),
    });
    return reply.status(204).send();
  });
}
