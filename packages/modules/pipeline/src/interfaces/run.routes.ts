import type { AclAction, ResourceType } from "@corekg/shared";
import { workflowRunStatusSchema, type WorkflowRunStatus } from "@corekg/contracts";
import { AppError, type AppServer } from "@corekg/framework";
import type { FastifyRequest } from "fastify";
import type { RunService } from "../application/run-service.js";
import type {
  ProfileAuthenticator,
  ProfileAuthorizerLike,
  ProfilePrincipal,
  ProfileSpaceDirectoryLike,
} from "./profile.routes.js";

export interface RunRouteDeps {
  service: RunService;
  authenticator: ProfileAuthenticator;
  spaces: ProfileSpaceDirectoryLike;
  authorizer: ProfileAuthorizerLike;
}

const invalid = (message: string): AppError => new AppError("invalid_argument", 400, message);

function objectOf(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function principalOf(authenticator: ProfileAuthenticator, request: FastifyRequest): ProfilePrincipal {
  return authenticator.principalOf(request);
}

function stringQuery(raw: unknown): string | undefined {
  return typeof raw === "string" && raw !== "" ? raw : undefined;
}

function integerQuery(raw: unknown, fallback: number): number {
  if (raw === undefined || raw === "") {
    return fallback;
  }
  const text = typeof raw === "number" ? String(raw) : String(raw);
  if (!/^-?[0-9]+$/.test(text)) {
    throw invalid("invalid_integer_query");
  }
  return Number(text);
}

export function registerRunRoutes(app: AppServer, deps: RunRouteDeps): void {
  const { authenticate } = deps.authenticator;

  const namespaceIdOf = async (request: FastifyRequest): Promise<number> => {
    const query = objectOf(request.query);
    const raw = query.namespace_id;
    const publicId = typeof raw === "string" && raw !== "" ? raw : undefined;
    if (publicId === undefined) {
      throw invalid("namespace_id_required");
    }
    const [namespaceId] = await deps.spaces.resolve(
      principalOf(deps.authenticator, request).orgId,
      [publicId],
    );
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
    const principal: ProfilePrincipal = principalOf(deps.authenticator, request);
    const input: {
      principal: ProfilePrincipal;
      action: AclAction;
      resourceType: ResourceType;
      resourceId: number;
      namespaceId: number;
    } = {
      principal,
      action,
      resourceType: "space",
      resourceId: namespaceId,
      namespaceId: namespaceId,
    };
    await deps.authorizer.require(input);
  };

  app.get("/v3/pipeline-runs", { preHandler: authenticate }, async (request) => {
    const query = objectOf(request.query);
    const namespaceId = await namespaceIdOf(request);
    const statusRaw = query.status;
    let status: WorkflowRunStatus | undefined;
    if (statusRaw !== undefined && statusRaw !== "") {
      const parsed = workflowRunStatusSchema.safeParse(statusRaw);
      if (!parsed.success) {
        throw invalid("invalid_status");
      }
      status = parsed.data;
    }
    const limit = integerQuery(query.limit, 20);
    if (limit < 1 || limit > 100) {
      throw invalid("limit_must_be_1_to_100");
    }
    const offset = integerQuery(query.offset, 0);
    if (offset < 0) {
      throw invalid("invalid_offset");
    }
    const profilePublicId = stringQuery(query.profile_id);
    const documentPublicId = stringQuery(query.document_id);
    await authorize(request, "read", namespaceId);
    return deps.service.list({
      namespaceId,
      ...(status === undefined ? {} : { status }),
      ...(profilePublicId === undefined ? {} : { profilePublicId }),
      ...(documentPublicId === undefined ? {} : { documentPublicId }),
      limit,
      offset,
    });
  });

  app.get("/v3/pipeline-runs/:id", { preHandler: authenticate }, async (request) => {
    const { id } = request.params as { id: string };
    const namespaceId = await namespaceIdOf(request);
    await authorize(request, "read", namespaceId);
    return deps.service.get(namespaceId, id);
  });

  app.post("/v3/pipeline-runs/:id/retry", { preHandler: authenticate }, async (request) => {
    const { id } = request.params as { id: string };
    const namespaceId = await namespaceIdOf(request);
    await authorize(request, "write", namespaceId);
    return deps.service.retry(namespaceId, id);
  });
}
