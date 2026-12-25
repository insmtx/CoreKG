import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { PermissionService } from "./application/permission-service.js";

export interface RetrievalAclSubject {
  orgId: number;
  type: "user" | "api_key";
  id: number;
}

export interface RetrievalAclPort {
  filterNamespaces(input: {
    subject: RetrievalAclSubject;
    namespaceId: number;
  }): Promise<{
    deniedDocumentIds: number[];
    departmentIds?: number[];
    companyId?: number;
  }>;
  /** Returns the subset of candidate documents the subject may read. */
  canReadDocuments(input: {
    subject: RetrievalAclSubject;
    documents: Array<{ documentId: number; namespaceId: number }>;
  }): Promise<Set<number>>;
}

/**
 * Retrieval-specific ACL adapter. Namespace filtering uses the normal RBAC
 * check; document denies are pushed into SQL, and only truncated candidates
 * fall back to per-document checks.
 */
export function createRetrievalAcl(service: PermissionService): RetrievalAclPort {
  const subjectOf = async (subject: RetrievalAclSubject) => {
    const namespaceIds = await service.reachableNamespaceIds({
      orgId: subject.orgId,
      subjectType: subject.type,
      subjectId: subject.id,
      action: "read",
    });
    const scope = await service.subjectScope({
      orgId: subject.orgId,
      subjectType: subject.type,
      subjectId: subject.id,
    });
    return {
      type: subject.type,
      id: subject.id,
      orgId: subject.orgId,
      namespaceIds,
      ...scope,
    };
  };

  return {
    async filterNamespaces({ subject, namespaceId }) {
      const base = await subjectOf(subject);
      const reachable = new Set(base.namespaceIds);
      let allowed = reachable.has(namespaceId);
      if (allowed) {
        const decision = await service.check({
          subject: { ...base, namespaceIds: [namespaceId] },
          resource: { type: "space", id: namespaceId, namespaceId },
          action: "read",
        });
        allowed = decision.allowed;
      }
      if (!allowed) {
        throw new AppError("permission_denied", 403, "namespace_read_denied");
      }
      const deniedDocumentIds = await service.deniedResourceIds({
        subject: { ...base, namespaceIds: [namespaceId] },
        namespaceIds: [namespaceId],
        resourceType: "document",
        action: "read",
      });
      return {
        deniedDocumentIds,
        departmentIds: base.departmentIds,
        companyId: base.companyId,
      };
    },

    async canReadDocuments({ subject, documents }) {
      const base = await subjectOf(subject);
      const readable = new Set<Id>();
      const cache = new Map<string, boolean>();
      for (const document of documents) {
        const key = `${document.namespaceId}:${document.documentId}`;
        let allowed = cache.get(key);
        if (allowed === undefined) {
          const decision = await service.check({
            subject: { ...base, namespaceIds: [document.namespaceId] },
            resource: {
              type: "document",
              id: document.documentId,
              namespaceId: document.namespaceId,
            },
            action: "read",
          });
          allowed = decision.allowed;
          cache.set(key, allowed);
        }
        if (allowed) {
          readable.add(document.documentId);
        }
      }
      return readable;
    },
  };
}
