import type { Db } from "@corekg/framework";
import { sql } from "kysely";

export interface ChunkAcl {
  visibility: "space" | "restricted";
  aclRead: number[];
  aclDeptRead: number[];
  aclOrg: boolean;
  aclTruncated: boolean;
}

export interface ChunkAclResolver {
  resolve(input: {
    orgId: number;
    namespaceId: number;
    documentId: number;
  }): Promise<ChunkAcl>;
}

const DEFAULT_CHUNK_ACL: ChunkAcl = {
  visibility: "space",
  aclRead: [],
  aclDeptRead: [],
  aclOrg: false,
  aclTruncated: false,
};

/**
 * Computes chunk ACL columns at index time from the document's explicit
 * resource ACL plus the namespace default (company scope). Document denies set
 * `aclTruncated` so retrieval falls back to per-document checks (fail closed).
 */
export function createChunkAclResolver(db: Db): ChunkAclResolver {
  return {
    async resolve({ orgId, namespaceId, documentId }) {
      const namespace = await sql<{ public_scope: string }>`
        select public_scope from namespaces
        where id = ${namespaceId} and org_id = ${orgId}
      `.execute(db);
      const rows = await sql<{
        subject_type: string;
        subject_id: string;
        effect: string;
      }>`
        select subject_type, subject_id, effect from resource_acl
        where org_id = ${orgId}
          and namespace_id = ${namespaceId}
          and resource_type = 'document'
          and resource_id = ${documentId}
          and action = 'read'
          and (expires_at is null or expires_at > now())
      `.execute(db);
      const aclRead = new Set<number>();
      const aclDeptRead = new Set<number>();
      let aclOrg = namespace.rows[0]?.public_scope === "company";
      let aclTruncated = false;
      for (const row of rows.rows) {
        if (row.effect === "deny") {
          aclTruncated = true;
          continue;
        }
        if (row.subject_type === "company") {
          aclOrg = true;
          continue;
        }
        const subjectId = Number(row.subject_id);
        if (!Number.isInteger(subjectId)) {
          continue;
        }
        if (row.subject_type === "department") {
          aclDeptRead.add(subjectId);
        } else if (
          row.subject_type === "user" ||
          row.subject_type === "api_key" ||
          row.subject_type === "group" ||
          row.subject_type === "service_account"
        ) {
          aclRead.add(subjectId);
        }
      }
      if (
        aclRead.size === 0 &&
        aclDeptRead.size === 0 &&
        !aclOrg &&
        !aclTruncated
      ) {
        return { ...DEFAULT_CHUNK_ACL, aclRead: [], aclDeptRead: [] };
      }
      return {
        visibility: "space",
        aclRead: [...aclRead].sort((a, b) => a - b),
        aclDeptRead: [...aclDeptRead].sort((a, b) => a - b),
        aclOrg,
        aclTruncated,
      };
    },
  };
}
