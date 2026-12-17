import {
  AppError,
  allowAllPluginGate,
  type AppServer,
  type NamespacePluginGate,
} from "@corekg/framework";
import { databaseAccessRequestCreateSchema, databaseParamSchema } from "@corekg/contracts";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import type { DatabaseAgentService } from "../application/database-agent-service.js";
import type { NamespaceAccess } from "../application/namespace-access.js";
import { sourcePluginKey } from "../domain/source.js";
import type { AuthorizerLike, SourceAuthenticator, SpaceDirectoryLike } from "./source.routes.js";

export interface DatabaseAgentRoutesDeps {
  agent: DatabaseAgentService;
  authenticator: SourceAuthenticator;
  spaces: SpaceDirectoryLike;
  authorizer: AuthorizerLike;
  namespaceAccess: NamespaceAccess;
  gate?: NamespacePluginGate;
}

const invalid = (message: string): AppError => new AppError("invalid_argument", 400, message);
const apiKeyRequired = (): AppError =>
  new AppError("permission_denied", 403, "api_key_required");

const describeSchema = z.object({
  namespace_id: z.string().min(1).optional(),
  connection: z.string().min(1),
  table: z.string().min(1).optional(),
  schema: z.string().min(1).optional(),
  search: z.string().max(1024).optional(),
  offset: z.number().int().min(0).optional(),
});

const sqlSchema = z.object({
  namespace_id: z.string().min(1).optional(),
  connection: z.string().min(1),
  sql: z.string().min(1),
  params: z.array(databaseParamSchema).max(256).optional(),
});

const accessRequestSchema = databaseAccessRequestCreateSchema.extend({
  namespace_id: z.string().min(1),
});

/**
 * API-key-only database agent API. Every route requires the caller to be an API
 * key, checks the namespace plugin gate, and enforces namespace `space read`
 * before connection-level grants are evaluated.
 */
export function registerDatabaseAgentRoutes(app: AppServer, deps: DatabaseAgentRoutesDeps): void {
  const { authenticate, principalOf } = deps.authenticator;
  const gate = deps.gate ?? allowAllPluginGate;
  const pluginKey = sourcePluginKey("database");

  const apiKeyOf = (request: FastifyRequest) => {
    const principal = principalOf(request);
    if (principal.kind !== "api_key" || principal.apiKeyId === undefined) {
      throw apiKeyRequired();
    }
    return principal;
  };

  const resolveNamespace = async (
    principal: ReturnType<typeof apiKeyOf>,
    publicId: string,
  ): Promise<number> => {
    const [namespaceId] = await deps.spaces.resolve(principal.orgId, [publicId]);
    if (namespaceId === undefined) {
      throw new AppError("not_found", 404, "namespace_not_found");
    }
    return namespaceId;
  };

  const guardNamespace = async (
    principal: ReturnType<typeof apiKeyOf>,
    namespaceId: number,
  ): Promise<void> => {
    await gate.requireEnabled(namespaceId, pluginKey);
    await deps.authorizer.require({
      principal,
      action: "read",
      resourceType: "space",
      resourceId: namespaceId,
      namespaceId,
    });
  };

  const guardScope = async (
    principal: ReturnType<typeof apiKeyOf>,
    namespacePublicId: string | undefined,
  ): Promise<number | undefined> => {
    if (namespacePublicId !== undefined) {
      const namespaceId = await resolveNamespace(principal, namespacePublicId);
      await guardNamespace(principal, namespaceId);
      return namespaceId;
    }
    const readable = await deps.namespaceAccess.listReadableNamespaceIds(principal);
    for (const namespaceId of readable) {
      await gate.requireEnabled(namespaceId, pluginKey);
    }
    return undefined;
  };

  app.get("/v3/database/connections", { preHandler: authenticate }, async (request) => {
    const principal = apiKeyOf(request);
    const query = request.query as Record<string, unknown>;
    const raw = query.namespace_id;
    if (raw !== undefined && typeof raw !== "string") {
      throw invalid("invalid_request");
    }
    const namespacePublicId = raw === undefined || raw === "" ? undefined : raw;
    const namespaceId = await guardScope(principal, namespacePublicId);
    const items = await deps.agent.listConnections(principal, namespaceId);
    return { items };
  });

  app.post("/v3/database/describe", { preHandler: authenticate }, async (request) => {
    const principal = apiKeyOf(request);
    const parsed = describeSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw invalid("invalid_request");
    }
    const namespaceId = await guardScope(principal, parsed.data.namespace_id);
    return deps.agent.describe(principal, {
      ...(namespaceId === undefined ? {} : { namespaceId }),
      connection: parsed.data.connection,
      ...(parsed.data.table === undefined ? {} : { table: parsed.data.table }),
      ...(parsed.data.schema === undefined ? {} : { schema: parsed.data.schema }),
      ...(parsed.data.search === undefined ? {} : { search: parsed.data.search }),
      ...(parsed.data.offset === undefined ? {} : { offset: parsed.data.offset }),
    });
  });

  app.post("/v3/database/query", { preHandler: authenticate }, async (request) => {
    const principal = apiKeyOf(request);
    const parsed = sqlSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw invalid("invalid_request");
    }
    const namespaceId = await guardScope(principal, parsed.data.namespace_id);
    return deps.agent.query(principal, {
      ...(namespaceId === undefined ? {} : { namespaceId }),
      connection: parsed.data.connection,
      sql: parsed.data.sql,
      ...(parsed.data.params === undefined ? {} : { params: parsed.data.params }),
    });
  });

  app.post("/v3/database/execute", { preHandler: authenticate }, async (request) => {
    const principal = apiKeyOf(request);
    const parsed = sqlSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw invalid("invalid_request");
    }
    const namespaceId = await guardScope(principal, parsed.data.namespace_id);
    return deps.agent.execute(principal, {
      ...(namespaceId === undefined ? {} : { namespaceId }),
      connection: parsed.data.connection,
      sql: parsed.data.sql,
      ...(parsed.data.params === undefined ? {} : { params: parsed.data.params }),
    });
  });

  app.post("/v3/database/access-requests", { preHandler: authenticate }, async (request) => {
    const principal = apiKeyOf(request);
    const parsed = accessRequestSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw invalid("invalid_request");
    }
    const namespaceId = await guardScope(principal, parsed.data.namespace_id);
    if (namespaceId === undefined) {
      throw invalid("namespace_id_required");
    }
    return deps.agent.requestAccess(principal, {
      namespaceId,
      reason: parsed.data.reason,
      ...(parsed.data.sql === undefined ? {} : { sql: parsed.data.sql }),
      ...(parsed.data.params === undefined ? {} : { params: parsed.data.params }),
    });
  });

  app.get(
    "/v3/database/access-requests/:id",
    { preHandler: authenticate },
    async (request) => {
      const principal = apiKeyOf(request);
      const { id } = request.params as { id: string };
      const namespaceId = await deps.agent.requestNamespaceId(principal, id);
      if (namespaceId !== undefined) {
        await guardNamespace(principal, namespaceId);
      } else {
        await guardScope(principal, undefined);
      }
      return deps.agent.requestStatus(principal, id);
    },
  );
}
