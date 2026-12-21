import type { AclAction, ResourceType } from "@corekg/shared";
import {
  workflowProfileCreateSchema,
  workflowProfileVersionSchema,
} from "@corekg/contracts";
import {
  allowAllPluginGate,
  AppError,
  type AppServer,
  type NamespacePluginGate,
} from "@corekg/framework";
import type { FastifyRequest } from "fastify";
import type { ProfileService } from "../application/profile-service.js";
import type { ContentKind, ProcessingProfile, StageSpec } from "../domain/profile.js";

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
  }): Promise<void>;
}

export interface ProfileRouteDeps {
  service: ProfileService;
  authenticator: ProfileAuthenticator;
  spaces: ProfileSpaceDirectoryLike;
  authorizer: ProfileAuthorizerLike;
  gate?: NamespacePluginGate;
}

const invalid = (message = "invalid_request"): AppError =>
  new AppError("invalid_argument", 400, message);

function objectOf(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function profileDto(profile: ProcessingProfile) {
  return {
    id: profile.publicId,
    name: profile.name,
    version: profile.version,
    content_kind: profile.contentKind,
    stages: profile.stages.map((stage) => ({
      kind: stage.kind,
      plugin: stage.plugin,
      config: stage.config,
    })),
    corpus_governance: profile.corpusGovernance ?? {},
    is_default: profile.isDefault,
    status: profile.status ?? "active",
  };
}

export function registerProfileRoutes(app: AppServer, deps: ProfileRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;
  const gate = deps.gate ?? allowAllPluginGate;

  const requireWorkflowEnabled = (namespaceId: number): Promise<void> =>
    gate.requireEnabled(namespaceId, "processing.workflow");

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
    value.namespace_id;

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
      namespaceId: namespaceId,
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
    return { ...profileDto(profile), namespace_id: publicId };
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
      })),
    };
  });

  app.post("/v3/processing-profiles", { preHandler: authenticate }, async (request, reply) => {
    const parsed = workflowProfileCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      throw invalid();
    }
    const principal = principalOf(request);
    const namespaceId = await namespaceIdOf(request, parsed.data.namespace_id);
    await authorize(request, "write", namespaceId);
    await requireWorkflowEnabled(namespaceId);
    const profile = await deps.service.create({
      orgId: principal.orgId,
      namespaceId,
      actorId: principal.userId,
      name: parsed.data.name,
      contentKind: (parsed.data.content_kind ?? "text") as ContentKind,
      stages: parsed.data.stages as StageSpec[],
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
    const merged = { ...objectOf(request.query), ...objectOf(request.body) };
    const parsed = workflowProfileVersionSchema.safeParse(merged);
    if (!parsed.success) {
      throw invalid();
    }
    const namespaceId = await namespaceIdOf(request, parsed.data.namespace_id);
    await authorize(request, "write", namespaceId);
    await requireWorkflowEnabled(namespaceId);
    const profile = await deps.service.createVersion({
      orgId: principal.orgId,
      namespaceId,
      actorId: principal.userId,
      publicId: id,
      stages: parsed.data.stages as StageSpec[],
      ...(parsed.data.corpus_governance === undefined
        ? {}
        : { corpusGovernance: parsed.data.corpus_governance }),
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
      await requireWorkflowEnabled(namespaceId);
      const profile = await deps.service.activate({
        orgId: principal.orgId,
        namespaceId,
        publicId: id,
      });
      return withNamespace(request, profile);
    },
  );
}
