import { sql } from "kysely";
import { AppError, type Db, type NamespacePluginGate } from "@corekg/framework";
import type { ExtractionAccess } from "../application/ports.js";

/**
 * Consumption-time recheck for extraction runs. A run enqueued while access was
 * valid must stop if the namespace was archived, the semantic.graph plugin was
 * disabled, or the source document was deleted before the worker picks it up.
 */
export function createExtractionAccess(deps: {
  db: Db;
  gate: NamespacePluginGate;
}): ExtractionAccess {
  return {
    async requireRunnable({ orgId, namespaceId, documentId }): Promise<void> {
      const namespace = await sql<{ status: string }>`
        select status from namespaces where id = ${namespaceId} and org_id = ${orgId}
      `.execute(deps.db);
      if (namespace.rows[0]?.status !== "active") {
        throw new AppError("permission_denied", 403, "namespace_not_accessible");
      }
      await deps.gate.requireEnabled(namespaceId, "semantic.graph");
      const document = await sql<{ status: string }>`
        select status from documents
        where id = ${documentId} and org_id = ${orgId} and namespace_id = ${namespaceId}
      `.execute(deps.db);
      if (document.rows[0]?.status !== "active") {
        throw new AppError("permission_denied", 403, "document_not_accessible");
      }
    },
  };
}
