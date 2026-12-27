import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { PublishRecordActorType, PublishTarget } from "../domain/curation.js";
import type {
  CandidateStore,
  CurationRepository,
  GraphDirectory,
  GraphRef,
  PublicationWriter,
  PublishRecord,
  ReviewCandidate,
  ReviewFilters,
} from "./ports.js";

export interface ApproveResult {
  decision: "approved" | "conflicted" | "rejected" | "already";
  targetType: PublishTarget | null;
  targetPublicId: string | null;
  reason: string;
}

export class CurationService {
  constructor(
    private readonly candidates: CandidateStore,
    private readonly directory: GraphDirectory,
    private readonly writer: PublicationWriter,
    private readonly repository: CurationRepository,
  ) {}

  async listReviews(
    orgId: Id,
    graphPublicId: string,
    filters: ReviewFilters,
  ): Promise<{ items: ReviewCandidate[]; nextCursor: string | null }> {
    const graph = await this.graph(orgId, graphPublicId);
    return this.candidates.list({
      orgId,
      namespaceId: graphNamespaceId(graph),
      // Default keeps the review queue semantics; explicit status opts out.
      status: filters.status ?? "proposed",
      targetType: filters.targetType,
      hasValidationErrors: filters.hasValidationErrors,
      minConfidence: filters.minConfidence,
      maxConfidence: filters.maxConfidence,
      cursor: filters.cursor,
      limit: filters.limit,
    });
  }

  async getCandidate(orgId: Id, publicId: string): Promise<ReviewCandidate> {
    const candidate = await this.candidates.find(orgId, publicId);
    if (candidate === undefined) {
      throw new AppError("not_found", 404, "candidate not found");
    }
    return candidate;
  }

  async approve(
    orgId: Id,
    candidate: ReviewCandidate,
    callerId: Id,
    reason: string,
    actorType: PublishRecordActorType = "user",
  ): Promise<ApproveResult> {
    if (candidate.status === "published") {
      return { decision: "already", targetType: null, targetPublicId: null, reason: "" };
    }
    if (candidate.status === "rejected") {
      throw new AppError("candidate_not_publishable", 409, "candidate_not_publishable");
    }
    const outcome = await this.writer.publish({
      orgId,
      namespaceId: candidate.namespaceId,
      createdBy: callerId,
      targetType: candidate.targetType,
      payload: asRecord(candidate.payload),
      confidence: candidate.confidence,
      evidenceIds: candidate.evidenceIds,
    });

    if (outcome.status === "invalid") {
      // Persist the errors for the review queue; status/decision stay untouched.
      await this.candidates.setValidationErrors(candidate.id, outcome.errors);
      throw new AppError("candidate_validation_failed", 422, "candidate_validation_failed", {
        errors: outcome.errors,
      });
    }
    if (outcome.status === "unsupported") {
      throw new AppError("not_publishable", 409, outcome.reason);
    }
    if (outcome.status === "conflict") {
      await this.candidates.setStatus(candidate.id, "conflicted");
      await this.repository.decide({
        orgId,
        namespaceId: candidate.namespaceId,
        candidateId: candidate.id,
        decision: "conflicted",
        reason: `conflicts with ${outcome.existingPublicId}`,
        decidedBy: callerId,
      });
      return {
        decision: "conflicted",
        targetType: null,
        targetPublicId: outcome.existingPublicId,
        reason: `conflicts with ${outcome.existingPublicId}`,
      };
    }

    await this.candidates.setStatus(candidate.id, "published");
    await this.repository.decide({
      orgId,
      namespaceId: candidate.namespaceId,
      candidateId: candidate.id,
      decision: "approved",
      reason,
      decidedBy: callerId,
    });
    const record = await this.repository.insertPublishRecord({
      orgId,
      namespaceId: candidate.namespaceId,
      targetType: outcome.targetType,
      targetId: outcome.targetId,
      targetPublicId: outcome.publicId,
      version: outcome.version,
      action: "publish",
      publishedBy: callerId,
      evidenceIds: candidate.evidenceIds,
      reason,
      snapshotBefore: outcome.snapshotBefore ?? null,
      snapshotAfter: outcome.snapshotAfter ?? null,
      effectiveOntologyVersionId: outcome.effectiveOntologyVersionId ?? null,
      actorType,
      auto: false,
      policyHash: null,
    });
    await this.candidates.recordPublications({
      candidateId: candidate.id,
      publishRecordId: record.id,
      objects: [
        {
          targetType: outcome.targetType,
          targetId: outcome.targetId,
          publicId: outcome.publicId,
          linkKind: outcome.linkKind,
        },
        ...outcome.related,
      ],
    });
    return {
      decision: "approved",
      targetType: outcome.targetType,
      targetPublicId: outcome.publicId,
      reason,
    };
  }

  async reject(
    orgId: Id,
    candidate: ReviewCandidate,
    callerId: Id,
    reason: string,
  ): Promise<ApproveResult> {
    await this.candidates.setStatus(candidate.id, "rejected");
    await this.repository.decide({
      orgId,
      namespaceId: candidate.namespaceId,
      candidateId: candidate.id,
      decision: "rejected",
      reason,
      decidedBy: callerId,
    });
    return { decision: "rejected", targetType: null, targetPublicId: null, reason };
  }

  async batchPublish(
    orgId: Id,
    graphPublicId: string,
    candidatePublicIds: string[],
    callerId: Id,
    reason: string,
    actorType: PublishRecordActorType = "user",
  ): Promise<ApproveResult[]> {
    const graph = await this.graph(orgId, graphPublicId);
    const results: ApproveResult[] = [];
    for (const publicId of candidatePublicIds) {
      const candidate = await this.getCandidate(orgId, publicId);
      if (candidate.namespaceId !== graphNamespaceId(graph)) {
        throw new AppError("not_found", 404, "candidate not found");
      }
      results.push(await this.approve(orgId, candidate, callerId, reason, actorType));
    }
    return results;
  }

  async deprecate(
    orgId: Id,
    graphPublicId: string,
    input: {
      targetType: string;
      targetPublicId?: string;
      targetId?: Id;
      reason: string;
    },
    callerId: Id,
    actorType: PublishRecordActorType = "user",
  ): Promise<void> {
    if (
      input.targetType !== "entity" &&
      input.targetType !== "relation" &&
      input.targetType !== "fact" &&
      input.targetType !== "event"
    ) {
      throw new AppError(
        "invalid_argument",
        400,
        "target_type must be entity, relation, fact or event",
      );
    }
    const graph = await this.graph(orgId, graphPublicId);
    const namespaceId = graphNamespaceId(graph);
    const deprecated = await this.writer.deprecate({
      orgId,
      namespaceId: namespaceId,
      targetType: input.targetType,
      ...(input.targetPublicId === undefined ? {} : { targetPublicId: input.targetPublicId }),
      ...(input.targetId === undefined ? {} : { targetId: input.targetId }),
      actorId: callerId,
      reason: input.reason,
    });
    if (deprecated === undefined) {
      throw new AppError("not_found", 404, "target not found");
    }
    await this.repository.insertPublishRecord({
      orgId,
      namespaceId,
      targetType: input.targetType,
      targetId: deprecated.targetId,
      targetPublicId: deprecated.targetPublicId,
      version: deprecated.version,
      action: "deprecate",
      publishedBy: callerId,
      evidenceIds: [],
      reason: input.reason,
      snapshotBefore: deprecated.snapshotBefore ?? null,
      snapshotAfter: deprecated.snapshotAfter ?? null,
      effectiveOntologyVersionId: deprecated.effectiveOntologyVersionId ?? null,
      actorType,
      auto: false,
      policyHash: null,
    });
  }

  async history(
    orgId: Id,
    graphPublicId: string,
    limit: number,
  ): Promise<PublishRecord[]> {
    const graph = await this.graph(orgId, graphPublicId);
    const page = await this.repository.listPublishRecords({
      orgId,
      namespaceId: graphNamespaceId(graph),
      limit,
    });
    return page.items;
  }

  private async graph(orgId: Id, publicId: string): Promise<GraphRef> {
    const graph = await this.directory.find(orgId, publicId);
    if (graph === undefined) {
      throw new AppError("not_found", 404, "graph not found");
    }
    return graph;
  }
}

function graphNamespaceId(graph: GraphRef): Id {
  const namespaceId = graph.namespaceId;
  if (namespaceId === undefined || namespaceId <= 0) {
    throw new AppError("internal_error", 500, "graph namespace missing");
  }
  return namespaceId;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}
