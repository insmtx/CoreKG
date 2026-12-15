import type { AclAction, ResourceType } from "@corekg/shared";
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

export function registerRunRoutes(app: AppServer, deps: RunRouteDeps): void {
  const { authenticate } = deps.authenticator;

  const spaceIdOf = async (request: FastifyRequest): Promise<number> => {
    const query = objectOf(request.query);
    const publicId = typeof query.space_id === "string" && query.space_id !== "" ? query.space_id : undefined;
    if (publicId === undefined) {
      throw invalid("space_id_required");
    }
    const [spaceId] = await deps.spaces.resolve(principalOf(deps.authenticator, request).orgId, [publicId]);
    if (spaceId === undefined) {
      throw new AppError("not_found", 404, "space_not_found");
    }
    return spaceId;
  };

  const authorize = async (request: FastifyRequest, action: AclAction, spaceId: number): Promise<void> => {
    const principal: ProfilePrincipal = principalOf(deps.authenticator, request);
    const input: {
      principal: ProfilePrincipal;
      action: AclAction;
      resourceType: ResourceType;
      resourceId: number;
      spaceId: number;
    } = {
      principal,
      action,
      resourceType: "space",
      resourceId: spaceId,
      spaceId,
    };
    await deps.authorizer.require(input);
  };

  app.get("/v3/pipeline-runs/:id", { preHandler: authenticate }, async (request) => {
    const { id } = request.params as { id: string };
    const spaceId = await spaceIdOf(request);
    await authorize(request, "read", spaceId);
    const { run, steps } = await deps.service.get(spaceId, id);
    return {
      id: run.publicId,
      status: run.status,
      current_step: run.currentStep,
      error: run.error,
      profile_version: run.profileVersion,
      started_at: run.startedAt?.toISOString() ?? null,
      finished_at: run.finishedAt?.toISOString() ?? null,
      steps: steps.map((step) => ({
        id: step.publicId,
        step_no: step.stepNo,
        kind: step.kind,
        plugin: step.plugin,
        plugin_version: step.pluginVersion,
        config: step.config,
        config_hash: step.configHash ?? "",
        status: step.status,
        input: step.input,
        output: step.output,
        error: step.error ?? "",
      })),
    };
  });
}
