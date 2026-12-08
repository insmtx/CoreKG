import { AppError, type AppServer } from "@corekg/framework";
import type { FastifyRequest } from "fastify";
import type { ProfileService } from "../application/profile-service.js";
import type { ContentKind, ProcessingProfile, StageKind, StageSpec } from "../domain/profile.js";

export interface PipelinePrincipal {
  kind: "user" | "api_key";
  userId: number;
  orgId: number;
}

export interface PipelineAuthenticator {
  authenticate(request: FastifyRequest): Promise<void>;
  principalOf(request: FastifyRequest): PipelinePrincipal;
}

/** Structural copy of the permission module's authorizer; the backend injects it. */
export interface PipelineAuthorizerLike {
  require(input: {
    principal: PipelinePrincipal;
    action: "read" | "write";
    resourceType: "space";
    resourceId: number;
    spaceId: number;
  }): Promise<void>;
}

/** Structural copy of tenancy's `SpaceDirectory`; the backend injects it. */
export interface SpaceDirectoryLike {
  resolve(orgId: number, publicIds: string[]): Promise<number[]>;
  publicIds(orgId: number, ids: number[]): Promise<Map<number, string>>;
}

export interface ProfileRouteDeps {
  service: ProfileService;
  authenticator: PipelineAuthenticator;
  authorizer: PipelineAuthorizerLike;
  spaces: SpaceDirectoryLike;
}

const invalid = (message: string): AppError => new AppError("invalid_argument", 400, message);
const notFound = (message: string): AppError => new AppError("not_found", 404, message);

const STAGE_KINDS: readonly StageKind[] = ["source", "parser", "transform", "index", "publisher"];

function profileDto(profile: ProcessingProfile, spacePublicId: string): Record<string, unknown> {
  return {
    id: profile.publicId,
    space_id: spacePublicId,
    name: profile.name,
    version: profile.version,
    content_kind: profile.contentKind,
    stages: profile.stages,
    is_default: profile.isDefault,
  };
}

function bodyOf(request: FastifyRequest): Record<string, unknown> {
  const body = request.body;
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw invalid("body_required");
  }
  return body as Record<string, unknown>;
}

function nameOf(body: Record<string, unknown>): string {
  const name = body["name"];
  if (typeof name !== "string" || name.trim() === "") {
    throw invalid("profile_name_required");
  }
  return name;
}

function contentKindOf(body: Record<string, unknown>): ContentKind {
  const kind = body["content_kind"];
  if (kind !== "text" && kind !== "excel") {
    throw invalid("profile_content_kind_invalid");
  }
  return kind;
}

function stagesOf(body: Record<string, unknown>): StageSpec[] {
  const stages = body["stages"];
  if (!Array.isArray(stages) || stages.length === 0) {
    throw invalid("profile_stages_required");
  }
  return stages.map((stage: unknown) => {
    if (typeof stage !== "object" || stage === null) {
      throw invalid("profile_stage_invalid");
    }
    const { kind, plugin, config } = stage as Record<string, unknown>;
    if (!STAGE_KINDS.includes(kind as StageKind) || typeof plugin !== "string" || plugin === "") {
      throw invalid("profile_stage_invalid");
    }
    return { kind: kind as StageKind, plugin, config: config ?? {} };
  });
}

export function registerProfileRoutes(app: AppServer, deps: ProfileRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;

  const spaceOf = async (request: FastifyRequest) => {
    const principal = principalOf(request);
    const raw = (request.params as { spaceId?: string }).spaceId;
    if (raw === undefined || raw === "") {
      throw notFound("space_not_found");
    }
    const [spaceId] = await deps.spaces.resolve(principal.orgId, [raw]);
    if (spaceId === undefined) {
      throw notFound("space_not_found");
    }
    return { principal, spaceId };
  };

  const authorize = async (
    principal: PipelinePrincipal,
    action: "read" | "write",
    spaceId: number,
  ) => {
    await deps.authorizer.require({
      principal,
      action,
      resourceType: "space",
      resourceId: spaceId,
      spaceId,
    });
  };

  const spacePublicIdOf = async (orgId: number, spaceId: number): Promise<string> =>
    (await deps.spaces.publicIds(orgId, [spaceId])).get(spaceId) ?? "";

  app.post("/v3/spaces/:spaceId/profiles", { preHandler: authenticate }, async (request) => {
    const { principal, spaceId } = await spaceOf(request);
    await authorize(principal, "write", spaceId);
    const body = bodyOf(request);
    const profile = await deps.service.create({
      orgId: principal.orgId,
      spaceId,
      actorId: principal.userId,
      name: nameOf(body),
      contentKind: contentKindOf(body),
      stages: stagesOf(body),
    });
    return profileDto(profile, await spacePublicIdOf(principal.orgId, spaceId));
  });

  app.post(
    "/v3/spaces/:spaceId/profiles/:id/versions",
    { preHandler: authenticate },
    async (request) => {
      const { principal, spaceId } = await spaceOf(request);
      await authorize(principal, "write", spaceId);
      const { id } = request.params as { id: string };
      const profile = await deps.service.createVersion({
        spaceId,
        actorId: principal.userId,
        publicId: id,
        stages: stagesOf(bodyOf(request)),
      });
      return profileDto(profile, await spacePublicIdOf(principal.orgId, spaceId));
    },
  );

  app.post(
    "/v3/spaces/:spaceId/profiles/:id/activate",
    { preHandler: authenticate },
    async (request) => {
      const { principal, spaceId } = await spaceOf(request);
      await authorize(principal, "write", spaceId);
      const { id } = request.params as { id: string };
      await deps.service.activate(spaceId, id);
      return profileDto(await deps.service.get(spaceId, id), await spacePublicIdOf(principal.orgId, spaceId));
    },
  );

  app.get("/v3/spaces/:spaceId/profiles", { preHandler: authenticate }, async (request) => {
    const { principal, spaceId } = await spaceOf(request);
    await authorize(principal, "read", spaceId);
    const spacePublicId = await spacePublicIdOf(principal.orgId, spaceId);
    const profiles = await deps.service.list(spaceId);
    return { items: profiles.map((profile) => profileDto(profile, spacePublicId)), nextCursor: null };
  });

  app.get(
    "/v3/spaces/:spaceId/profiles/effective",
    { preHandler: authenticate },
    async (request) => {
      const { principal, spaceId } = await spaceOf(request);
      await authorize(principal, "read", spaceId);
      const { contentKind } = request.query as { contentKind?: string };
      const profile = await deps.service.effective(spaceId, contentKind as ContentKind);
      return profile === undefined
        ? null
        : profileDto(profile, await spacePublicIdOf(principal.orgId, spaceId));
    },
  );

  app.get("/v3/spaces/:spaceId/profiles/:id", { preHandler: authenticate }, async (request) => {
    const { principal, spaceId } = await spaceOf(request);
    await authorize(principal, "read", spaceId);
    const { id } = request.params as { id: string };
    return profileDto(await deps.service.get(spaceId, id), await spacePublicIdOf(principal.orgId, spaceId));
  });
}

