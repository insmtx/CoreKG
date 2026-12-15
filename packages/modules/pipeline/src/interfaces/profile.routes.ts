import type { AclAction, ResourceType } from "@corekg/shared";
import { AppError, type AppServer } from "@corekg/framework";
import type { FastifyRequest } from "fastify";
import type { ProfileService } from "../application/profile-service.js";
import type { ContentKind, ProcessingProfile, StageSpec } from "../domain/profile.js";
import type { PluginKind } from "@corekg/framework";

export interface ProfilePrincipal {
  kind: "user" | "api_key";
  userId: number;
  orgId: number;
  apiKeyId?: number | undefined;
  sysRole?: string | undefined;
}

export interface ProfileAuthenticator {
  authenticate(request: FastifyRequest): Promise<void>;
  principalOf(request: FastifyRequest): ProfilePrincipal;
}

export interface ProfileSpaceDirectoryLike {
  resolve(orgId: number, publicIds: string[]): Promise<number[]>;
  publicIds(orgId: number, ids: number[]): Promise<Map<number, string>>;
}

export interface ProfileAuthorizerLike {
  require(input: {
    principal: ProfilePrincipal;
    action: AclAction;
    resourceType: ResourceType;
    resourceId: number;
    spaceId: number;
  }): Promise<void>;
}

export interface ProfileRouteDeps {
  service: ProfileService;
  authenticator: ProfileAuthenticator;
  spaces: ProfileSpaceDirectoryLike;
  authorizer: ProfileAuthorizerLike;
}

const invalid = (message = "invalid_request"): AppError =>
  new AppError("invalid_argument", 400, message);

const KINDS: ReadonlySet<string> = new Set([
  "source",
  "parser",
  "transform",
  "index",
  "publisher",
]);

function objectOf(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stringField(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

function contentKindOf(raw: unknown): ContentKind {
  if (raw === undefined || raw === "") {
    return "text";
  }
  if (raw === "text" || raw === "excel") {
    return raw;
  }
  throw invalid("invalid_content_kind");
}

function stagesOf(raw: unknown): StageSpec[] {
  if (!Array.isArray(raw)) {
    throw invalid("stages_required");
  }
  return raw.map((item) => {
    const stage = objectOf(item);
    const kind = stringField(stage, "kind");
    const plugin = stringField(stage, "plugin");
    if (kind === undefined || !KINDS.has(kind) || plugin === undefined) {
      throw invalid("invalid_stage");
    }
    const config = stage.config === undefined ? {} : stage.config;
    if (typeof config !== "object" || config === null || Array.isArray(config)) {
      throw invalid("invalid_stage_config");
    }
    return { kind: kind as PluginKind, plugin, config: config as Record<string, unknown> };
  });
}

function profileDto(profile: ProcessingProfile) {
  return {
    id: profile.publicId,
    name: profile.name,
    version: profile.version,
    content_kind: profile.contentKind,
    stages: profile.stages,
    corpus_governance: profile.corpusGovernance ?? {},
    is_default: profile.isDefault,
    status: profile.status ?? "active",
  };
}

export function registerProfileRoutes(app: AppServer, deps: ProfileRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;

  const spaceIdOf = async (request: FastifyRequest, raw: unknown): Promise<number> => {
    const publicId = typeof raw === "string" && raw !== "" ? raw : undefined;
    if (publicId === undefined) {
      throw invalid("space_id_required");
    }
    const [spaceId] = await deps.spaces.resolve(principalOf(request).orgId, [publicId]);
    if (spaceId === undefined) {
      throw new AppError("not_found", 404, "space_not_found");
    }
    return spaceId;
  };

  const authorize = async (
    request: FastifyRequest,
    action: AclAction,
    spaceId: number,
  ): Promise<void> => {
    await deps.authorizer.require({
      principal: principalOf(request),
      action,
      resourceType: "space",
      resourceId: spaceId,
      spaceId,
    });
  };

  const spacePublicId = async (orgId: number, spaceId: number): Promise<string | null> => {
    const ids = await deps.spaces.publicIds(orgId, [spaceId]);
    return ids.get(spaceId) ?? null;
  };

  const withSpace = async (
    request: FastifyRequest,
    profile: ProcessingProfile,
  ) => {
    const publicSpaceId = await spacePublicId(principalOf(request).orgId, profile.spaceId);
    return { ...profileDto(profile), space_id: publicSpaceId };
  };

  app.get("/v3/processing-profiles", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const query = objectOf(request.query);
    const spaceId = await spaceIdOf(request, query.space_id);
    await authorize(request, "read", spaceId);
    const items = await deps.service.list(spaceId);
    const publicSpaceId = await spacePublicId(principal.orgId, spaceId);
    return {
      items: items.map((profile) => ({
        ...profileDto(profile),
        space_id: publicSpaceId,
      })),
    };
  });

  app.post("/v3/processing-profiles", { preHandler: authenticate }, async (request, reply) => {
    const principal = principalOf(request);
    const body = objectOf(request.body);
    const spaceId = await spaceIdOf(request, body.space_id);
    await authorize(request, "write", spaceId);
    const name = stringField(body, "name");
    if (name === undefined) {
      throw invalid("name_required");
    }
    const profile = await deps.service.create({
      orgId: principal.orgId,
      spaceId,
      actorId: principal.userId,
      name,
      contentKind: contentKindOf(body.content_kind),
      stages: stagesOf(body.stages),
      ...(body.corpus_governance === undefined
        ? {}
        : { corpusGovernance: body.corpus_governance }),
    });
    return reply.status(201).send(await withSpace(request, profile));
  });

  app.get("/v3/processing-profiles/:id", { preHandler: authenticate }, async (request) => {
    const { id } = request.params as { id: string };
    const query = objectOf(request.query);
    const spaceId = await spaceIdOf(request, query.space_id);
    await authorize(request, "read", spaceId);
    const profile = await deps.service.get(spaceId, id);
    return withSpace(request, profile);
  });

  app.put("/v3/processing-profiles/:id", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    const body = objectOf(request.body);
    const query = objectOf(request.query);
    const spaceId = await spaceIdOf(request, body.space_id ?? query.space_id);
    await authorize(request, "write", spaceId);
    const profile = await deps.service.createVersion({
      orgId: principal.orgId,
      spaceId,
      actorId: principal.userId,
      publicId: id,
      stages: stagesOf(body.stages),
      ...(body.corpus_governance === undefined
        ? {}
        : { corpusGovernance: body.corpus_governance }),
    });
    return withSpace(request, profile);
  });

  app.post(
    "/v3/processing-profiles/:id/activate",
    { preHandler: authenticate },
    async (request) => {
      const principal = principalOf(request);
      const { id } = request.params as { id: string };
      const body = objectOf(request.body);
      const query = objectOf(request.query);
      const spaceId = await spaceIdOf(request, body.space_id ?? query.space_id);
      await authorize(request, "write", spaceId);
      const profile = await deps.service.activate({
        orgId: principal.orgId,
        spaceId,
        publicId: id,
      });
      return withSpace(request, profile);
    },
  );
}
