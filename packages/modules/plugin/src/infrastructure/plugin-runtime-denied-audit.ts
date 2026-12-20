import { sql } from "kysely";
import {
  withTransaction,
  writeAuditLog,
  type Db,
  type Logger,
} from "@corekg/framework";
import type { PluginRuntimeDeniedAudit } from "../application/plugin-runtime-auth.js";

/**
 * audit_logs.org_id has an FK, so denials without a resolved org (orgId 0) are
 * anchored via the public :ns slug when it maps to a real namespace; anything
 * unresolvable falls back to a structured log line. Metadata only — the raw
 * token/header never reaches either sink, and tokenId lands on `auth_ref`
 * because the framework redactor masks any key containing "token".
 */
export function createPluginRuntimeDeniedAudit(
  db: Db,
  logger: Logger,
): (entry: PluginRuntimeDeniedAudit) => Promise<void> {
  return async (entry) => {
    if (entry.orgId > 0) {
      await withTransaction(db, (trx) =>
        writeAuditLog(trx, {
          orgId: entry.orgId,
          namespaceId: entry.namespaceId,
          actorId: null,
          action: "plugin.runtime.denied",
          resourceType: "plugin_runtime",
          after: {
            reason: entry.reason,
            ...(entry.tokenId === undefined ? {} : { auth_ref: entry.tokenId }),
            ...(entry.pluginKey === undefined ? {} : { plugin_key: entry.pluginKey }),
            ...(entry.scope === undefined ? {} : { scope: entry.scope }),
          },
        }),
      );
      return;
    }
    const namespacePublicId = entry.namespacePublicId;
    if (typeof namespacePublicId === "string" && namespacePublicId !== "") {
      const found = await sql<{ id: string; org_id: string }>`
        select id, org_id from namespaces where public_id = ${namespacePublicId}
      `.execute(db);
      const row = found.rows[0];
      if (row !== undefined) {
        const namespaceId = Number(row.id);
        await withTransaction(db, (trx) =>
          writeAuditLog(trx, {
            orgId: Number(row.org_id),
            namespaceId,
            actorId: null,
            action: "plugin.runtime.denied",
            resourceType: "plugin_runtime",
            after: { reason: entry.reason, namespace_public_id: namespacePublicId },
          }),
        );
        return;
      }
    }
    logger.warn(
      {
        action: "plugin.runtime.denied",
        reason: entry.reason,
        namespace_public_id: namespacePublicId ?? null,
      },
      "plugin runtime denied",
    );
  };
}
