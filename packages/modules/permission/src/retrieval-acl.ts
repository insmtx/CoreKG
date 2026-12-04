import type { Id } from "@corekg/shared";
import type { PermissionService } from "./application/permission-service.js";

export interface RetrievalAclSubject {
  orgId: number;
  type: "user" | "api_key";
  id: number;
}

export interface RetrievalAclPort {
  filterSpaces(input: {
    subject: RetrievalAclSubject;
    spaceIds: number[];
  }): Promise<{
    allowedSpaceIds: number[];
    skippedSpaceIds: number[];
    deniedDocumentIds: number[];
  }>;
  /** Returns the subset of candidate documents the subject may read. */
  canReadDocuments(input: {
    subject: RetrievalAclSubject;
    documents: Array<{ documentId: number; spaceId: number }>;
  }): Promise<Set<number>>;
}

/**
 * Retrieval-specific ACL adapter. Space filtering uses the normal RBAC check;
 * document denies are pushed into SQL, and only truncated candidates fall back
 * to per-document checks.
 */
export function createRetrievalAcl(service: PermissionService): RetrievalAclPort {
  const subjectOf = async (subject: RetrievalAclSubject) => ({
    type: subject.type,
    id: subject.id,
    orgId: subject.orgId,
    spaceIds: await service.reachableSpaceIds({
      orgId: subject.orgId,
      subjectType: subject.type,
      subjectId: subject.id,
      action: "read",
    }),
  });

  return {
    async filterSpaces({ subject, spaceIds }) {
      const base = await subjectOf(subject);
      const reachable = new Set(base.spaceIds);
      const allowedSpaceIds: number[] = [];
      const skippedSpaceIds: number[] = [];
      for (const spaceId of spaceIds) {
        if (!reachable.has(spaceId)) {
          skippedSpaceIds.push(spaceId);
          continue;
        }
        const decision = await service.check({
          subject: { ...base, spaceIds: [spaceId] },
          resource: { type: "space", id: spaceId, spaceId },
          action: "read",
        });
        if (decision.allowed) {
          allowedSpaceIds.push(spaceId);
        } else {
          skippedSpaceIds.push(spaceId);
        }
      }
      const deniedDocumentIds =
        allowedSpaceIds.length === 0
          ? []
          : await service.deniedResourceIds({
              subject: { ...base, spaceIds: allowedSpaceIds },
              spaceIds: allowedSpaceIds,
              resourceType: "document",
              action: "read",
            });
      return { allowedSpaceIds, skippedSpaceIds, deniedDocumentIds };
    },

    async canReadDocuments({ subject, documents }) {
      const base = await subjectOf(subject);
      const readable = new Set<Id>();
      const cache = new Map<string, boolean>();
      for (const document of documents) {
        const key = `${document.spaceId}:${document.documentId}`;
        let allowed = cache.get(key);
        if (allowed === undefined) {
          const decision = await service.check({
            subject: { ...base, spaceIds: [document.spaceId] },
            resource: {
              type: "document",
              id: document.documentId,
              spaceId: document.spaceId,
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
