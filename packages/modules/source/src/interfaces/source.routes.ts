import type { AclAction, ResourceType } from "@corekg/shared";
import { AppError, type AppServer } from "@corekg/framework";
import type { FastifyRequest } from "fastify";
import type { SourceService } from "../application/source-service.js";
import type { Source, SyncRecord } from "../domain/source.js";

export interface SourcePrincipal {
  kind: "user" | "api_key";
  userId: number;
  orgId: number;
  apiKeyId?: number | undefined;
  sysRole?: string | undefined;
}

export interface SourceAuthenticator {
  authenticate(request: FastifyRequest): Promise<void>;
  principalOf(request: FastifyRequest): SourcePrincipal;
}

export interface SpaceDirectoryLike {
  resolve(orgId: number, publicIds: string[]): Promise<number[]>;
  publicIds(orgId: number, ids: number[]): Promise<Map<number, string>>;
}

export interface AuthorizerLike {
  require(input: {
    principal: SourcePrincipal;
    action: AclAction;
    resourceType: ResourceType;
    resourceId: number;
    namespaceId?: number;
    /** @deprecated use namespaceId */
    spaceId?: number;
  }): Promise<void>;
}

export interface SourceRouteDeps {
  service: SourceService;
  authenticator: SourceAuthenticator;
  spaces: SpaceDirectoryLike;
  authorizer: AuthorizerLike;
}

export function registerSourceRoutes(app: AppServer, deps: SourceRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;

  const authorize = async (
    request: FastifyRequest,
    action: AclAction,
    resourceType: ResourceType,
    resourceId: number,
    namespaceId: number,
  ): Promise<void> => {
    await deps.authorizer.require({
      principal: principalOf(request),
      action,
      resourceType,
      resourceId,
      namespaceId,
    });
  };

  const resolveNamespace = async (
    request: FastifyRequest,
    publicId: string | undefined,
  ): Promise<number> => {
    if (publicId === undefined || publicId === "") {
      throw invalid("namespace_id_required");
    }
    const [namespaceId] = await deps.spaces.resolve(principalOf(request).orgId, [publicId]);
    if (namespaceId === undefined) {
      throw notFound();
    }
    return namespaceId;
  };

  const namespacePublicIdOf = async (orgId: number, namespaceId: number): Promise<string> => {
    const publicId = (await deps.spaces.publicIds(orgId, [namespaceId])).get(namespaceId);
    if (publicId === undefined) {
      throw notFound();
    }
    return publicId;
  };

  const namespaceField = (value: Record<string, unknown>): string | undefined => {
    const namespaceId = stringField(value, "namespace_id");
    return namespaceId === undefined || namespaceId === ""
      ? stringField(value, "space_id")
      : namespaceId;
  };

  const sourceOf = async (
    request: FastifyRequest,
    publicId: string,
  ): Promise<Source> => {
    const principal = principalOf(request);
    const source = await deps.service.get(principal.orgId, publicId);
    await authorize(request, "write", "source", source.id, source.namespaceId);
    return source;
  };

  app.post("/v3/sources", { preHandler: authenticate }, async (request, reply) => {
    const principal = principalOf(request);
    const body = objectOf(request.body);
    const namespaceId = await resolveNamespace(request, namespaceField(body));
    await authorize(request, "write", "space", namespaceId, namespaceId);
    const source = await deps.service.create({
      orgId: principal.orgId,
      userId: principal.userId,
      namespaceId,
      values: {
        namespaceId,
        sourceType: requiredString(body, "source_type"),
        name: requiredString(body, "name"),
        config: body.config ?? {},
        ...(body.sync_mode === undefined
          ? {}
          : { syncMode: requiredString(body, "sync_mode") }),
        ...(body.schedule_cron === undefined
          ? {}
          : { scheduleCron: requiredString(body, "schedule_cron") }),
      },
    });
    return reply
      .status(201)
      .send(sourceDto(source, await namespacePublicIdOf(principal.orgId, namespaceId)));
  });

  app.get("/v3/sources", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const query = objectOf(request.query);
    const namespaceId = await resolveNamespace(request, namespaceField(query));
    await authorize(request, "read", "space", namespaceId, namespaceId);
    const items = await deps.service.list(namespaceId);
    const namespacePublicId = await namespacePublicIdOf(principal.orgId, namespaceId);
    return { items: items.map((source) => sourceDto(source, namespacePublicId)) };
  });

  app.get("/v3/sources/:id", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const source = await deps.service.get(principal.orgId, paramId(request));
    await authorize(request, "read", "source", source.id, source.namespaceId);
    return sourceDto(
      source,
      await namespacePublicIdOf(principal.orgId, source.namespaceId),
    );
  });

  app.patch("/v3/sources/:id", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const source = await sourceOf(request, paramId(request));
    const body = objectOf(request.body);
    const updated = await deps.service.update(principal.orgId, source.publicId, {
      ...(body.name === undefined ? {} : { name: requiredString(body, "name") }),
      ...(body.config === undefined ? {} : { config: body.config }),
      ...(body.sync_mode === undefined ? {} : { syncMode: requiredString(body, "sync_mode") }),
      ...(body.schedule_cron === undefined
        ? {}
        : { scheduleCron: requiredString(body, "schedule_cron") }),
      ...(body.status === undefined ? {} : { status: requiredString(body, "status") }),
    });
    return sourceDto(
      updated,
      await namespacePublicIdOf(principal.orgId, updated.namespaceId),
    );
  });

  app.delete(
    "/v3/sources/:id",
    { preHandler: authenticate },
    async (request, reply) => {
      const source = await sourceOf(request, paramId(request));
      await deps.service.softDelete(principalOf(request).orgId, source.publicId);
      return reply.status(204).send();
    },
  );

  app.post(
    "/v3/sources/:id/sync",
    { preHandler: authenticate },
    async (request, reply) => {
      const source = await sourceOf(request, paramId(request));
      const { record, jobId } = await deps.service.sync(
        principalOf(request).orgId,
        source.publicId,
      );
      return reply.status(202).send({
        record: syncRecordDto(record),
        job_id: jobId,
      });
    },
  );
}

function sourceDto(source: Source, namespacePublicId: string): Record<string, unknown> {
  return {
    id: source.publicId,
    namespace_id: namespacePublicId,
    space_id: namespacePublicId,
    source_type: source.sourceType,
    name: source.name,
    config: source.config,
    sync_mode: source.syncMode,
    schedule_cron: source.scheduleCron,
    sync_status: source.syncStatus,
    last_sync_at: source.lastSyncAt?.toISOString() ?? null,
    status: source.status,
    created_at: source.createdAt.toISOString(),
  };
}

function syncRecordDto(record: SyncRecord): Record<string, unknown> {
  return {
    id: record.publicId,
    source_id: record.sourceId,
    mode: record.mode,
    result: record.result,
    created_count: record.createdCount,
    updated_count: record.updatedCount,
    deleted_count: record.deletedCount,
    failed_count: record.failedCount,
    error: record.error,
    started_at: record.startedAt.toISOString(),
    finished_at: record.finishedAt?.toISOString() ?? null,
  };
}

function paramId(request: FastifyRequest): string {
  return (request.params as { id: string }).id;
}

function objectOf(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  return value as Record<string, unknown>;
}

function stringField(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  return typeof value === "string" ? value : undefined;
}

function requiredString(body: Record<string, unknown>, key: string): string {
  const value = stringField(body, key);
  if (value === undefined || value.trim() === "") {
    throw invalid(`${key}_required`);
  }
  return value;
}

const invalid = (message: string): AppError => new AppError("invalid_argument", 400, message);
const notFound = (): AppError => new AppError("source_not_found", 404, "source_not_found");
