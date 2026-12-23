import { AppError, type AppServer } from "@corekg/framework";
import type { DocumentService } from "../application/document-service.js";
import type { AuthorizerLike, DocumentAuthenticator } from "./document.routes.js";

/** Structural copy of the passage module's read port; the backend injects it. */
export interface PassageListItem {
  publicId: string;
  sectionNo: number;
  content: string;
  contentType: string;
  headingPath: string[];
  pageStart: number | null;
  pageEnd: number | null;
}

export interface PassageListPort {
  listByVersion(input: {
    orgId: number;
    namespaceId: number;
    versionId: number;
    cursor?: string;
    limit: number;
  }): Promise<{ items: PassageListItem[]; nextCursor: string | null }>;
}

export interface PassagesRouteDeps {
  service: DocumentService;
  authenticator: DocumentAuthenticator;
  authorizer: AuthorizerLike;
  passages: PassageListPort;
}

const MAX_LIMIT = 200;
const NOT_FOUND = (): AppError => new AppError("not_found", 404, "document_not_found");

export function registerPassagesRoutes(app: AppServer, deps: PassagesRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;

  app.get("/v3/documents/:id/passages", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    const document = await deps.service.getByPublicId(principal.orgId, id);
    await deps.authorizer.require({
      principal,
      action: "read",
      resourceType: "document",
      resourceId: document.id,
      namespaceId: document.namespaceId,
    });

    const query = objectOf(request.query);
    const requested = stringField(query.version_id);
    let versionId: number;
    if (requested !== undefined) {
      const versions = await deps.service.versions(principal.orgId, document.namespaceId, id);
      const version = versions.find((candidate) => candidate.publicId === requested);
      if (version === undefined) {
        throw NOT_FOUND();
      }
      versionId = version.id;
    } else {
      if (document.currentVersionId === null) {
        return { items: [], next_cursor: null };
      }
      versionId = document.currentVersionId;
    }

    const limit = Math.min(Math.max(integerField(query.limit) ?? 50, 1), MAX_LIMIT);
    const cursor = stringField(query.cursor);
    const page = await deps.passages.listByVersion({
      orgId: principal.orgId,
      namespaceId: document.namespaceId,
      versionId,
      limit,
      ...(cursor === undefined ? {} : { cursor }),
    });
    return {
      items: page.items.map(itemDto),
      next_cursor: page.nextCursor,
    };
  });
}

function itemDto(item: PassageListItem): Record<string, unknown> {
  return {
    public_id: item.publicId,
    section_no: item.sectionNo,
    content: item.content,
    content_type: item.contentType,
    heading_path: item.headingPath,
    page_start: item.pageStart,
    page_end: item.pageEnd,
  };
}

function objectOf(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  return value as Record<string, unknown>;
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function integerField(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : undefined;
}
