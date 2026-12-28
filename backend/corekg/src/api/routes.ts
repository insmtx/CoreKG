import { AppError, type AppServer } from "@corekg/framework";
import type { FastifyRequest } from "fastify";
import "@fastify/multipart";
import type { AuthorizerLike, DocumentService } from "@corekg/document";
import type { MemberDirectory, Principal, TenancyService, DepartmentService, Authenticator } from "@corekg/tenancy";
import type { ResourceAclService } from "@corekg/permission";
import type { PassageListPort } from "@corekg/passage";
import type { RetrievalService } from "@corekg/retrieval";

export interface ApiFacadeDeps {
  authenticator: Authenticator;
  authorizer: AuthorizerLike;
  tenancy: TenancyService;
  departments: DepartmentService;
  members: MemberDirectory;
  acl: ResourceAclService;
  documents: DocumentService;
  retrieval: RetrievalService;
  chunks: PassageListPort;
}

const MAX_LIMIT = 200;

export function registerApiFacadeRoutes(app: AppServer, deps: ApiFacadeDeps): void {
  const { authenticate, principalOf } = deps.authenticator;
  const authorize = (principal: Principal, action: "read" | "write", resourceType: "space" | "document", resourceId: number, namespaceId: number) =>
    deps.authorizer.require({ principal, action, resourceType, resourceId, namespaceId });

  app.get("/api/forest", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const items = await deps.tenancy.listNamespaces(principal);
    return { items: items.map((item) => forestDto(item)) };
  });

  app.post("/api/forest", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const body = objectOf(request.body);
    const name = requiredString(body, "name");
    const description = typeof body.description === "string" ? body.description : undefined;
    const namespace = await deps.tenancy.createNamespace(principal, {
      name,
      ...(description === undefined ? {} : { description }),
    });
    return forestDto(namespace);
  });

  app.patch("/api/forest/:id", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    const body = objectOf(request.body);
    let namespace = await deps.tenancy.getNamespace(principal, id);
    const patch: { name?: string; description?: string } = {};
    if (typeof body.name === "string") patch.name = body.name;
    if (typeof body.description === "string") patch.description = body.description;
    if (patch.name !== undefined || patch.description !== undefined) {
      namespace = await deps.tenancy.updateNamespace(principal, id, patch);
    }
    return forestDto(namespace);
  });

  app.delete("/api/forest/:id", { preHandler: authenticate }, async (request, reply) => {
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    await deps.tenancy.archiveNamespace(principal, id);
    return reply.status(204).send();
  });

  app.post("/api/forest/:id/file", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    const [namespaceId] = await deps.tenancy.resolveNamespaces(principal.orgId, [id]);
    await authorize(principal, "write", "space", namespaceId as number, namespaceId as number);
    const files = await readFiles(request);
    if (files.length === 0) {
      throw new AppError("invalid_argument", 400, "file_required");
    }
    const items: Array<Record<string, unknown>> = [];
    for (const file of files) {
      const result = await deps.documents.create({
        orgId: principal.orgId,
        namespaceId: namespaceId as number,
        actorId: principal.userId,
        parentId: null,
        title: file.name,
        fileName: file.name,
        mimeType: file.mimeType,
        body: file.body,
      });
      items.push({
        forest_id: id,
        file_id: result.document.publicId,
        document_id: result.document.publicId,
        version_no: result.version.versionNo,
        parse_status: result.version.parseStatus,
        index_status: result.version.indexStatus,
        created: result.created,
        ...(result.runId === undefined ? {} : { run_id: result.runId }),
        status_url: `/api/file/${encodeURIComponent(result.document.publicId)}`,
      });
    }
    return {
      items,
      ...(items[0]?.run_id === undefined ? {} : { run_id: items[0].run_id }),
    };
  });

  app.get("/api/file/:id", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    const document = await deps.documents.getByPublicId(principal.orgId, id);
    await authorize(principal, "read", "document", document.id, document.namespaceId);
    const versions = await deps.documents.versions(principal.orgId, document.namespaceId, id);
    const current =
      (document.currentVersionId === null
        ? undefined
        : versions.find((version) => version.id === document.currentVersionId)) ??
      versions[0];
    return {
      document: {
        id: document.publicId,
        forest_id: (
          await deps.tenancy.publicIdsOf(principal.orgId, [document.namespaceId])
        ).get(document.namespaceId),
        title: document.title,
        mime_type: document.mimeType,
        status: document.status,
        current_version_id: current?.publicId ?? null,
        created_at: document.createdAt.toISOString(),
      },
      version:
        current === undefined
          ? null
          : {
              id: current.publicId,
              version_no: current.versionNo,
              parse_status: current.parseStatus,
              index_status: current.indexStatus,
              status: current.status,
              parse_error: current.parseError,
              index_error: current.indexError,
              page_count: current.pageCount ?? 0,
              chunk_count: current.chunkCount ?? 0,
              parse_duration_ms: current.parseDurationMs ?? 0,
              index_duration_ms: current.indexDurationMs ?? 0,
              content_hash: current.contentHash,
              created_at: current.createdAt.toISOString(),
            },
      versions: versions.map((version) => ({
        id: version.publicId,
        version_no: version.versionNo,
        status: version.status,
        parse_status: version.parseStatus,
        index_status: version.indexStatus,
      })),
    };
  });

  app.delete("/api/file/:id", { preHandler: authenticate }, async (request, reply) => {
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    const document = await deps.documents.getByPublicId(principal.orgId, id);
    await authorize(principal, "write", "document", document.id, document.namespaceId);
    await deps.documents.softDelete(principal.orgId, document.namespaceId, principal.userId, id);
    return reply.status(204).send();
  });

  app.post("/api/file/:id/reparse", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    const document = await deps.documents.getByPublicId(principal.orgId, id);
    await authorize(principal, "write", "document", document.id, document.namespaceId);
    const body = objectOf(request.body);
    const idempotencyKey = body.idempotency_key;
    if (
      idempotencyKey !== undefined &&
      (typeof idempotencyKey !== "string" ||
        idempotencyKey.trim() === "" ||
        idempotencyKey.length > 128)
    ) {
      throw new AppError("invalid_argument", 400, "invalid_idempotency_key");
    }
    const result = await deps.documents.reparse({
      orgId: principal.orgId,
      namespaceId: document.namespaceId,
      actorId: principal.userId,
      publicId: id,
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
    });
    return {
      file_id: id,
      version_id: result.versionPublicId,
      run_id: result.runId,
    };
  });

  app.get("/api/file/:id/chunk", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    const document = await deps.documents.getByPublicId(principal.orgId, id);
    await authorize(principal, "read", "document", document.id, document.namespaceId);
    const query = objectOf(request.query);
    const versions = await deps.documents.versions(principal.orgId, document.namespaceId, id);
    const requestedVersion = stringField(query.version_id);
    const version =
      requestedVersion === undefined
        ? versions.find((candidate) => candidate.id === document.currentVersionId)
        : versions.find((candidate) => candidate.publicId === requestedVersion);
    if (version === undefined) {
      return { items: [], next_cursor: null };
    }
    const limit = Math.min(Math.max(integerField(query.limit) ?? 50, 1), MAX_LIMIT);
    const cursor = stringField(query.cursor);
    const chunkId = stringField(query.chunk_id);
    const page = await deps.chunks.listChunksByVersion({
      orgId: principal.orgId,
      namespaceId: document.namespaceId,
      versionId: version.id,
      limit,
      ...(cursor === undefined ? {} : { cursor }),
      ...(chunkId === undefined ? {} : { chunkPublicId: chunkId }),
    });
    return {
      version_id: version.publicId,
      items: page.items.map((item) => ({
        id: item.publicId,
        chunk_id: item.publicId,
        passage_id: item.passagePublicId,
        sequence: item.sequence,
        content: item.content,
        content_type: item.contentType,
        heading_path: item.headingPath,
        page_start: item.pageStart,
        page_end: item.pageEnd,
        token_count: item.tokenCount,
      })),
      next_cursor: page.nextCursor,
    };
  });

  app.post("/api/search", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const body = objectOf(request.body);
    const forestIds = arrayOfStrings(body.forest_ids ?? body.forest_id);
    if (forestIds.length !== 1) {
      throw new AppError("invalid_argument", 400, "forest_id_required");
    }
    const query = requiredString(body, "query");
    const [namespaceId] = await deps.tenancy.resolveNamespaces(principal.orgId, forestIds);
    if (namespaceId === undefined) {
      throw new AppError("not_found", 404, "namespace not found");
    }
    await authorize(principal, "read", "space", namespaceId, namespaceId);
    const aclSubject =
      principal.kind === "api_key"
        ? { type: "api_key" as const, id: principal.apiKeyId ?? principal.userId }
        : { type: "user" as const, id: principal.userId };
    const topK = integerField(body.top_k);
    const mode = stringField(body.mode);
    const result = await deps.retrieval.query({
      orgId: principal.orgId,
      namespaceId,
      query,
      aclSubject,
      ...(topK === undefined ? {} : { topK }),
      ...(mode === undefined ? {} : { mode: mode as never }),
      includeEvidence: body.include_evidence !== false,
    });
    return {
      mode: result.mode,
      degraded: result.degraded,
      took_ms: result.tookMs,
      items: result.items.map((item) => {
        if (item.kind === "qa") {
          return {
            kind: "qa" as const,
            qa_public_id: item.qaPublicId,
            namespace_id: String(item.namespaceId),
            question: item.question,
            content: item.content,
            scores: item.scores,
          };
        }
        if (item.kind !== "passage") {
          return {
            kind: item.kind,
            public_id: item.publicId,
            namespace_id: String(item.namespaceId),
            title: item.title,
            content: item.content,
            scores: item.scores,
            evidence: item.evidence.map((evidence) => ({
              public_id: evidence.publicId,
              type: evidence.type,
              page: evidence.page,
              block_id: evidence.blockId,
            })),
          };
        }
        return {
          kind: "passage" as const,
          passage_public_id: item.passagePublicId,
          document_public_id: item.documentPublicId,
          document_version_public_id: item.documentVersionPublicId,
          content: item.content,
          content_type: item.contentType,
          heading_path: item.headingPath,
          page_start: item.pageStart,
          page_end: item.pageEnd,
          scores: item.scores,
          evidence: item.evidence.map((evidence) => ({
            public_id: evidence.publicId,
            type: evidence.type,
            page: evidence.page,
            block_id: evidence.blockId,
          })),
          ...(item.contentBlocks === undefined
            ? {}
            : { content_blocks: item.contentBlocks }),
        };
      }),
    };
  });

  app.post("/api/grant", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const body = objectOf(request.body);
    const resourceType = stringField(body.resource_type) ?? "forest";
    const resourcePublicId = requiredString(body, "resource_id");
    const subjectType = stringField(body.subject_type);
    if (subjectType !== "user" && subjectType !== "department" && subjectType !== "company") {
      throw new AppError("invalid_argument", 400, "subject_type_invalid");
    }
    const effect = body.effect === "deny" ? "deny" : "allow";
    let namespaceId: number;
    let aclResourceType: "space" | "document";
    let aclResourceId: number;
    if (resourceType === "forest" || resourceType === "space") {
      const [id] = await deps.tenancy.resolveNamespaces(principal.orgId, [resourcePublicId]);
      namespaceId = id as number;
      aclResourceType = "space";
      aclResourceId = namespaceId;
      await authorize(principal, "write", "space", namespaceId, namespaceId);
    } else if (resourceType === "file" || resourceType === "document") {
      const document = await deps.documents.getByPublicId(principal.orgId, resourcePublicId);
      namespaceId = document.namespaceId;
      aclResourceType = "document";
      aclResourceId = document.id;
      await authorize(principal, "write", "document", document.id, namespaceId);
    } else {
      throw new AppError("invalid_argument", 400, "resource_type_invalid");
    }
    let subjectId: number;
    if (subjectType === "company") {
      subjectId = principal.orgId;
    } else {
      const subjectPublicId = requiredString(body, "subject_id");
      if (subjectType === "user") {
        const ids = await deps.members.userIdsByPublicIds(principal.orgId, [subjectPublicId]);
        const userId = ids.get(subjectPublicId);
        if (userId === undefined) {
          throw new AppError("invalid_argument", 400, "unknown_subject_id");
        }
        subjectId = userId;
      } else {
        const [departmentId] = await deps.departments.resolveIds(principal.orgId, [subjectPublicId]);
        subjectId = departmentId as number;
      }
    }
    await deps.acl.grant({
      orgId: principal.orgId,
      namespaceId,
      resourceType: aclResourceType,
      resourceId: aclResourceId,
      subjectType,
      subjectId,
      action: "read",
      effect,
      actorId: principal.userId,
    });
    return { ok: true, resource_type: resourceType, subject_type: subjectType, effect };
  });
}

function forestDto(namespace: { publicId: string; name: string; description: string; status: string; createdAt: Date }) {
  return {
    id: namespace.publicId,
    name: namespace.name,
    description: namespace.description,
    status: namespace.status,
    created_at: namespace.createdAt.toISOString(),
  };
}

async function readFiles(request: FastifyRequest): Promise<Array<{ name: string; mimeType: string; body: Buffer }>> {
  const files: Array<{ name: string; mimeType: string; body: Buffer }> = [];
  if (!request.isMultipart()) {
    throw new AppError("invalid_argument", 400, "multipart_required");
  }
  for await (const part of request.parts()) {
    if (part.type === "file") {
      files.push({
        name: part.filename || "file",
        mimeType: part.mimetype || "application/octet-stream",
        body: await part.toBuffer(),
      });
    }
  }
  return files;
}

function objectOf(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function requiredString(body: Record<string, unknown>, key: string): string {
  const value = stringField(body[key]);
  if (value === undefined) {
    throw new AppError("invalid_argument", 400, `${key}_required`);
  }
  return value;
}

function integerField(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : undefined;
}

function arrayOfStrings(value: unknown): string[] {
  if (typeof value === "string" && value !== "") return [value];
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item !== "");
}
