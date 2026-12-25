import { createHash } from "node:crypto";
import { AppError, createId } from "@corekg/framework";
import { hasLocator, type Evidence, type VerifyResult } from "../domain/evidence.js";
import type { EvidenceRepository, NewEvidence, Trx } from "./ports.js";

const INVALID = (message: string): AppError => new AppError("invalid_argument", 400, message);
const NOT_FOUND = (): AppError => new AppError("evidence_not_found", 404, "evidence_not_found");

export class EvidenceService {
  constructor(private readonly repository: EvidenceRepository) {}

  /**
   * Locator-idempotent batch insert: an existing evidence for the same
   * `(space, version, block, type)` is returned instead of duplicated.
   */
  async createBatch(items: NewEvidence[], trx?: Trx): Promise<Evidence[]> {
    const created: Evidence[] = [];
    for (const item of items) {
      if (item.content.trim() === "") {
        throw INVALID("content_required");
      }
      const contentHash = sha256(item.content);
      const namespaceId = item.namespaceId;
      if (namespaceId === undefined) {
        throw INVALID("namespace_id_required");
      }
      const inserted = await this.repository.insert({
        ...item,
        namespaceId: namespaceId,
        publicId: createId(),
        contentHash,
      }, trx);
      let evidence = inserted;
      if (evidence === undefined) {
        if (!hasLocator({ documentVersionId: item.documentVersionId ?? null, blockId: item.blockId ?? "" })) {
          throw INVALID("evidence_conflict_without_locator");
        }
        evidence = await this.repository.findByLocator({
          namespaceId,
          documentVersionId: item.documentVersionId as number,
          blockId: item.blockId ?? "",
          evidenceType: item.evidenceType,
        }, trx);
      }
      if (evidence === undefined) {
        throw INVALID("evidence_conflict_unresolved");
      }
      for (const link of item.links ?? []) {
        await this.repository.insertLink(evidence.id, {
          ...link,
          relation: link.relation === "" ? "supports" : link.relation,
        }, trx);
      }
      created.push(evidence);
    }
    return created;
  }

  /** Publish-time replacement: only the new run's passage evidence stays active. */
  async invalidateVersionPassages(
    trx: Trx,
    input: { namespaceId: number; documentVersionId: number },
  ): Promise<number> {
    return this.repository.invalidateVersionPassages(trx, input);
  }

  async get(orgId: number, publicId: string): Promise<Evidence> {
    const evidence = await this.repository.findByPublicId(orgId, publicId);
    if (evidence === undefined) {
      throw NOT_FOUND();
    }
    return evidence;
  }

  async listByTarget(
    orgId: number,
    targetType: string,
    targetId: number,
  ): Promise<Evidence[]> {
    return this.repository.listByTarget(orgId, targetType, targetId);
  }

  async invalidate(orgId: number, namespaceId: number, ids: number[]): Promise<number> {
    return this.repository.invalidate(orgId, namespaceId, ids);
  }

  /** Recomputes the hash stored at creation; a mismatch only flags, never rewrites. */
  async verifyHash(evidence: Evidence): Promise<VerifyResult> {
    const result = sha256(evidence.content) === evidence.contentHash ? "ok" : "mismatch";
    if (result === "mismatch") {
      await this.repository.setStatus(evidence.id, "suspect");
    }
    return result;
  }
}

function sha256(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}
