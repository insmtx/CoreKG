import { AppError, type AppServer } from "@corekg/framework";
import type { Id, ResourceType } from "@corekg/shared";
import type { FastifyRequest } from "fastify";
import type { DocumentService } from "../application/document-service.js";
import type {
  AuthorizerLike,
  DocumentAuthenticator,
} from "./document.routes.js";

export interface ResourceAclView {
  scope: "company" | "custom";
  bans: Id[];
  allows: Id[];
}

/** Wire shape: member public ids, never internal user ids. */
export interface ResourceAclDto {
  scope: "company" | "custom";
  bans: string[];
  allows: string[];
}

export interface ResourceAclAdminLike {
  read(target: {
    orgId: Id;
    namespaceId?: Id;
    /** @deprecated use namespaceId */
    spaceId?: Id;
    resourceType: ResourceType;
    resourceId: Id;
  }): Promise<ResourceAclView>;
  replaceBans(input: {
    orgId: Id;
    namespaceId?: Id;
    /** @deprecated use namespaceId */
    spaceId?: Id;
    resourceType: ResourceType;
    resourceId: Id;
    actorId: Id;
    bans: Id[];
  }): Promise<ResourceAclView>;
}

/** Structural copy of tenancy's `MemberDirectory`; the backend injects it. */
export interface MemberDirectoryLike {
  userIdsByPublicIds(orgId: Id, publicIds: string[]): Promise<Map<string, Id>>;
  publicIdsByUserIds(orgId: Id, userIds: Id[]): Promise<Map<Id, string>>;
}

export interface AclRouteDeps {
  service: DocumentService;
  authenticator: DocumentAuthenticator;
  authorizer: AuthorizerLike;
  acl: ResourceAclAdminLike;
  members: MemberDirectoryLike;
}

const MAX_BANS = 1000;

export function registerAclRoutes(app: AppServer, deps: AclRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;

  const targetOf = async (request: FastifyRequest) => {
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    const document = await deps.service.getByPublicId(principal.orgId, id);
    await deps.authorizer.require({
      principal,
      action: "write",
      resourceType: "document",
      resourceId: document.id,
      namespaceId: document.namespaceId,
    });
    return { principal, document };
  };

  const view = async (orgId: Id, state: ResourceAclView): Promise<ResourceAclDto> => {
    const publicIds = await deps.members.publicIdsByUserIds(orgId, [
      ...state.bans,
      ...state.allows,
    ]);
    const toPublic = (ids: Id[]): string[] =>
      ids
        .map((id) => publicIds.get(id))
        .filter((id): id is string => id !== undefined);
    return { scope: state.scope, bans: toPublic(state.bans), allows: toPublic(state.allows) };
  };

  app.get("/v3/documents/:id/acl", { preHandler: authenticate }, async (request) => {
    const { principal, document } = await targetOf(request);
    const state = await deps.acl.read({
      orgId: principal.orgId,
      namespaceId: document.namespaceId,
      resourceType: "document",
      resourceId: document.id,
    });
    return view(principal.orgId, state);
  });

  app.put("/v3/documents/:id/acl", { preHandler: authenticate }, async (request) => {
    const { principal, document } = await targetOf(request);
    const bans = bansOf(request.body);
    const publicIds = [...new Set(bans)];
    const userIds = await deps.members.userIdsByPublicIds(principal.orgId, publicIds);
    if (userIds.size !== publicIds.length) {
      throw invalid("unknown_member_id");
    }
    const state = await deps.acl.replaceBans({
      orgId: principal.orgId,
      namespaceId: document.namespaceId,
      resourceType: "document",
      resourceId: document.id,
      actorId: principal.userId,
      bans: publicIds.map((publicId) => userIds.get(publicId) as Id),
    });
    return view(principal.orgId, state);
  });
}

function bansOf(body: unknown): string[] {
  if (typeof body !== "object" || body === null) {
    throw invalid("bans_required");
  }
  const bans = (body as { bans?: unknown }).bans;
  if (!Array.isArray(bans) || bans.some((id) => typeof id !== "string" || id === "")) {
    throw invalid("bans_required");
  }
  if (bans.length > MAX_BANS) {
    throw invalid("too_many_bans");
  }
  return bans as string[];
}

const invalid = (message: string): AppError => new AppError("invalid_argument", 400, message);
