import { AppError, type AppServer } from "@corekg/framework";
import { isUploadKind } from "../domain/upload.js";
import type { UploadService } from "../application/upload-service.js";
import {
  readMultipart,
  type AuthorizerLike,
  type DocumentAuthenticator,
  type SpaceDirectoryLike,
} from "./document.routes.js";

export interface UploadRouteDeps {
  service: UploadService;
  authenticator: DocumentAuthenticator;
  spaces: SpaceDirectoryLike;
  authorizer: AuthorizerLike;
  publicBaseUrl?: string | undefined;
}

export function registerUploadRoutes(app: AppServer, deps: UploadRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;

  app.post("/v3/uploads", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const { file, fields } = await readMultipart(request);
    const kind = isUploadKind(fields.kind) ? fields.kind : "attachment";

    const namespacePublicId = fields.namespace_id ?? fields.space_id;
    let namespaceId = 0;
    if (namespacePublicId !== undefined && namespacePublicId !== "") {
      const [resolved] = await deps.spaces.resolve(principal.orgId, [namespacePublicId]);
      namespaceId = resolved as number;
      await deps.authorizer.require({
        principal,
        action: "write",
        resourceType: "space",
        resourceId: namespaceId,
        namespaceId,
      });
    }

    const record = await deps.service.create({
      orgId: principal.orgId,
      namespaceId,
      actorId: principal.userId,
      kind,
      purpose: fields.purpose ?? "",
      fileName: file.name,
      mimeType: file.mimeType,
      body: file.body,
    });
    const base =
      deps.publicBaseUrl ??
      `${request.protocol}://${request.headers.host ?? request.hostname}`;
    return {
      id: record.publicId,
      url: `${base}/v3/uploads/${record.publicId}/content`,
      filename: record.filename,
      size: record.size,
    };
  });

  app.get("/v3/uploads/:id/content", async (request, reply) => {
    const { id } = request.params as { id: string };
    const content = await deps.service.content(id);
    return reply
      .type(content.mimeType)
      .header("cache-control", "private, max-age=300")
      .header("content-disposition", `inline; filename="${safeFileName(content.filename)}"`)
      .send(content.body);
  });

  app.delete("/v3/uploads/:id", { preHandler: authenticate }, async (request, reply) => {
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    const record = await deps.service.getByPublicId(principal.orgId, id);
    if (record === undefined) {
      throw notFound();
    }
    if (record.createdBy !== principal.userId) {
      if (record.namespaceId === 0) {
        if (principal.sysRole !== "sys_admin") {
          throw new AppError("forbidden", 403, "forbidden");
        }
      } else {
        await deps.authorizer.require({
          principal,
          action: "write",
          resourceType: "space",
          resourceId: record.namespaceId,
          namespaceId: record.namespaceId,
        });
      }
    }
    await deps.service.remove(principal.orgId, id, principal.userId);
    return reply.status(204).send();
  });
}

const notFound = (): AppError => new AppError("not_found", 404, "upload_not_found");

function safeFileName(name: string): string {
  return name.replace(/["\\\r\n]/g, "_");
}
