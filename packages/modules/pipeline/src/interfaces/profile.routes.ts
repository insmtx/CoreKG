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
    namespaceId?: number;
    /** @deprecated use namespaceId */
    spaceId?: number;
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

  const namespaceIdOf = async (request: FastifyRequest, raw: unknown): Promise<number> => {
    const publicId = typeof raw === "string" && raw !== "" ? raw : undefined;
    if (publicId === undefined) {
      throw invalid("namespace_id_required");
    }
    const [namespaceId] = await deps.spaces.resolve(principalOf(request).orgId, [publicId]);
    if (namespaceId === undefined) {
      throw new AppError("not_found", 404, "namespace_not_found");
    }
    return namespaceId;
  };

  const namespaceField = (value: Record<string, unknown>): unknown =>
    value.namespace_id ?? value.space_id;

  const authorize = async (
    request: FastifyRequest,
    action: AclAction,
    namespaceId: number,
  ): Promise<void> => {
    await deps.authorizer.require({
      principal: principalOf(request),
      action,
      resourceType: "space",
      resourceId: namespaceId,
      namespaceId,
      spaceId: namespaceId,
    });
  };

  const namespacePublicId = async (orgId: number, namespaceId: number): Promise<string | null> => {
    const ids = await deps.spaces.publicIds(orgId, [namespaceId]);
    return ids.get(namespaceId) ?? null;
  };

  const withNamespace = async (
    request: FastifyRequest,
    profile: ProcessingProfile,
  ) => {
    const publicId = await namespacePublicId(principalOf(request).orgId, profile.namespaceId);
    return { ...profileDto(profile), namespace_id: publicId, space_id: publicId };
  };

  app.get("/v3/processing-profiles", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const query = objectOf(request.query);
    const namespaceId = await namespaceIdOf(request, namespaceField(query));
    await authorize(request, "read", namespaceId);
    const items = await deps.service.list(namespaceId);
    const publicId = await namespacePublicId(principal.orgId, namespaceId);
    return {
      items: items.map((profile) => ({
        ...profileDto(profile),
        namespace_id: publicId,
        space_id: publicId,
      })),
    };
  });

  app.post("/v3/processing-profiles", { preHandler: authenticate }, async (request, reply) => {
    const principal = principalOf(request);
    const body = objectOf(request.body);
    const namespaceId = await namespaceIdOf(request, namespaceField(body));
    await authorize(request, "write", namespaceId);
    const name = stringField(body, "name");
    if (name === undefined) {
      throw invalid("name_required");
    }
    const profile = await deps.service.create({
      orgId: principal.orgId,
      namespaceId,
      actorId: principal.userId,
      name,
      contentKind: contentKindOf(body.content_kind),
      stages: stagesOf(body.stages),
      ...(body.corpus_governance === undefined
        ? {}
        : { corpusGovernance: body.corpus_governance }),
    });
    return reply.status(201).send(await withNamespace(request, profile));
  });

  app.get("/v3/processing-profiles/:id", { preHandler: authenticate }, async (request) => {
    const { id } = request.params as { id: string };
    const query = objectOf(request.query);
    const namespaceId = await namespaceIdOf(request, namespaceField(query));
    await authorize(request, "read", namespaceId);
    const profile = await deps.service.get(namespaceId, id);
    return withNamespace(request, profile);
  });

  app.put("/v3/processing-profiles/:id", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    const body = objectOf(request.body);
    const query = objectOf(request.query);
    const namespaceId = await namespaceIdOf(request, namespaceField(body) ?? namespaceField(query));
    await authorize(request, "write", namespaceId);
    const profile = await deps.service.createVersion({
      orgId: principal.orgId,
      namespaceId,
      actorId: principal.userId,
      publicId: id,
      stages: stagesOf(body.stages),
      ...(body.corpus_governance === undefined
        ? {}
        : { corpusGovernance: body.corpus_governance }),
    });
    return withNamespace(request, profile);
  });

  app.post(
    "/v3/processing-profiles/:id/activate",
    { preHandler: authenticate },
    async (request) => {
      const principal = principalOf(request);
      const { id } = request.params as { id: string };
      const body = objectOf(request.body);
      const query = objectOf(request.query);
      const namespaceId = await namespaceIdOf(request, namespaceField(body) ?? namespaceField(query));
      await authorize(request, "write", namespaceId);
      const profile = await deps.service.activate({
        orgId: principal.orgId,
        namespaceId,
        publicId: id,
      });
      return withNamespace(request, profile);
    },
  );
}
