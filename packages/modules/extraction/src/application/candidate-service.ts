import {
  candidatePayloadSchemas,
  verifyEvidenceSpan,
  type CandidateValidationError,
  type EvidenceSpan,
} from "@corekg/contracts";
import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import { sha256Hex } from "./extraction-output.js";
import type {
  Candidate,
  CandidatePayload,
  CandidatePublication,
  CandidateView,
  EntityPayload,
  EventPayload,
  FactPayload,
  RelationPayload,
  SourceCandidateView,
} from "../domain/extraction.js";
import type {
  CandidateRunListFilter,
  CandidateValidator,
  ExtractionRepository,
} from "./ports.js";

export interface CandidateEditRequestInput {
  orgId: Id;
  publicId: string;
  payload: unknown;
  version: number;
  reason?: string;
  editedBy: Id;
}

export interface CandidateDetail {
  candidate: CandidateView;
  publications: CandidatePublication[];
}

/**
 * Candidate detail/edit use cases (design §6.4, Task 2.4 ruling 5). Edits are
 * all-or-nothing: schema, evidence-span and EOV validation run before the
 * repository's locked edit transaction; any failure persists nothing.
 */
export class CandidateService {
  constructor(
    private readonly repository: ExtractionRepository,
    private readonly validator?: CandidateValidator,
  ) {}

  async detail(orgId: Id, publicId: string): Promise<CandidateDetail> {
    const candidate = await this.repository.findCandidateView(orgId, publicId);
    if (candidate === undefined) {
      throw new AppError("not_found", 404, "candidate not found");
    }
    return { candidate, publications: await this.repository.listPublications(candidate.id) };
  }

  async listForRun(
    orgId: Id,
    runPublicId: string,
    filter: CandidateRunListFilter,
  ): Promise<{ items: CandidateView[]; nextCursor: string | null }> {
    const run = await this.repository.findRun(orgId, runPublicId);
    if (run === undefined) {
      throw new AppError("not_found", 404, "extraction run not found");
    }
    const page = await this.repository.listCandidatesPage(run.id, filter);
    const ids = [...new Set(page.items.flatMap((candidate) => candidate.evidenceIds))];
    const evidence = await this.repository.evidenceByIds(orgId, run.namespaceId, ids);
    return {
      items: page.items.map((candidate) => ({
        ...candidate,
        evidence: candidate.evidenceIds.flatMap((id) => {
          const item = evidence.get(id);
          return item === undefined ? [] : [item];
        }),
      })),
      nextCursor: page.nextCursor,
    };
  }

  async edit(input: CandidateEditRequestInput): Promise<CandidateDetail> {
    const candidate = await this.repository.findCandidateByPublicId(input.orgId, input.publicId);
    if (candidate === undefined) {
      throw new AppError("not_found", 404, "candidate not found");
    }
    const parsed = candidatePayloadSchemas[candidate.targetType].safeParse(input.payload);
    if (!parsed.success) {
      throw validationFailed(
        parsed.error.issues.map((issue) => ({
          code: "invalid_payload",
          field: issue.path.join("."),
          message: issue.message,
        })),
      );
    }
    const run = await this.repository.findRunById(candidate.runId);
    if (run === undefined) {
      throw new Error("candidate run row missing");
    }

    const spans = parsed.data.evidence_spans;
    let evidenceIds = candidate.evidenceIds;
    let resolvedSpans: EvidenceSpan[] | undefined;
    if (spans !== undefined) {
      if (spans.length === 0) {
        evidenceIds = [];
        resolvedSpans = [];
      } else {
        const verified = await this.verifySpans(candidate, run.documentVersionId, run.documentVersionPublicId, spans);
        evidenceIds = verified.evidenceIds;
        resolvedSpans = spans;
      }
    } else {
      resolvedSpans = (candidate.payload as { evidence_spans?: EvidenceSpan[] }).evidence_spans;
    }

    let payload = withSpans(
      normalizePayload(candidate.targetType, parsed.data),
      resolvedSpans,
    );
    let eovId: Id | null = run.effectiveOntologyVersionId;
    if (this.validator !== undefined) {
      const outcome = await this.validator.validate({
        orgId: input.orgId,
        namespaceId: candidate.namespaceId,
        graphId: run.graphId,
        targetType: candidate.targetType,
        payload,
      });
      if (outcome.errors.length > 0) {
        throw validationFailed(outcome.errors);
      }
      payload = outcome.payload;
      eovId = outcome.effectiveOntologyVersionId;
    }

    await this.repository.editCandidate({
      orgId: input.orgId,
      namespaceId: candidate.namespaceId,
      candidateId: candidate.id,
      payload,
      version: input.version,
      ...(input.reason === undefined ? {} : { reason: input.reason }),
      editedBy: input.editedBy,
      validation: { payload, errors: [], effectiveOntologyVersionId: eovId },
      evidenceIds,
    });
    return this.detail(input.orgId, input.publicId);
  }

  async listSourceCandidates(input: {
    orgId: Id;
    namespaceId: Id;
    targetType: Candidate["targetType"];
    targetPublicId: string;
  }): Promise<SourceCandidateView[]> {
    return this.repository.listSourceCandidates(input);
  }

  /** Spans must point at the run's own document version passages (ruling 5). */
  private async verifySpans(
    candidate: Candidate,
    documentVersionId: Id,
    documentVersionPublicId: string,
    spans: EvidenceSpan[],
  ): Promise<{ evidenceIds: Id[] }> {
    const passages = await this.repository.passagesForVersion(documentVersionId);
    const errors: CandidateValidationError[] = [];
    const passageIds: Id[] = [];
    for (const [index, span] of spans.entries()) {
      const field = `evidence_spans[${index}]`;
      if (span.document_version_id !== documentVersionPublicId) {
        errors.push({ code: "passage_scope_mismatch", field });
        continue;
      }
      const passage = passages.find((item) => item.publicId === span.passage_public_id);
      if (passage === undefined) {
        errors.push({ code: "passage_not_found", field });
        continue;
      }
      if (sha256Hex(passage.content) !== span.passage_content_hash) {
        errors.push({ code: "passage_hash_mismatch", field });
        continue;
      }
      const verified = verifyEvidenceSpan({
        passageContent: passage.content,
        quote: span.quote,
        startOffset: span.start_offset,
        endOffset: span.end_offset,
      });
      if (!verified.ok) {
        errors.push({ code: verified.code, field });
        continue;
      }
      passageIds.push(passage.id);
    }
    if (errors.length > 0) {
      throw validationFailed(errors);
    }
    const evidenceMap = await this.repository.evidenceIdsForPassages({
      orgId: candidate.orgId,
      namespaceId: candidate.namespaceId,
      passageIds,
    });
    const evidenceIds: Id[] = [];
    for (const passageId of passageIds) {
      const evidenceId = evidenceMap.get(passageId);
      if (evidenceId === undefined) {
        throw new AppError("evidence_missing", 422, "evidence_missing", {
          errors: [{ code: "evidence_missing", field: "evidence_spans" }],
        });
      }
      evidenceIds.push(evidenceId);
    }
    return { evidenceIds };
  }
}

function validationFailed(errors: CandidateValidationError[]): AppError {
  return new AppError("candidate_validation_failed", 422, "candidate_validation_failed", { errors });
}

/** Fill stored-shape defaults so PATCH input round-trips with GET detail. */
function normalizePayload(
  targetType: Candidate["targetType"],
  parsed: Record<string, unknown>,
): CandidatePayload {
  switch (targetType) {
    case "entity": {
      const p = parsed as Omit<EntityPayload, "class_id" | "properties"> & {
        class_id?: Id | null;
        properties?: Record<string, unknown>;
      };
      return {
        class: p.class,
        class_id: p.class_id ?? null,
        name: p.name,
        properties: p.properties ?? {},
      };
    }
    case "relation": {
      const p = parsed as Omit<RelationPayload, "type_id" | "subject_tag_id" | "object_tag_id" | "properties"> & {
        type_id?: Id | null;
        subject_tag_id?: Id | null;
        object_tag_id?: Id | null;
        properties?: Record<string, unknown>;
      };
      return {
        type: p.type,
        type_id: p.type_id ?? null,
        subject_name: p.subject_name,
        object_name: p.object_name,
        subject_tag_id: p.subject_tag_id ?? null,
        object_tag_id: p.object_tag_id ?? null,
        properties: p.properties ?? {},
      };
    }
    case "fact": {
      const p = parsed as Omit<FactPayload, "subject_tag_id"> & { subject_tag_id?: Id | null };
      return { ...p, subject_tag_id: p.subject_tag_id ?? null };
    }
    case "event": {
      const p = parsed as Omit<EventPayload, "subject_tag_id" | "properties"> & {
        subject_tag_id?: Id | null;
        properties?: Record<string, unknown>;
      };
      return { ...p, subject_tag_id: p.subject_tag_id ?? null, properties: p.properties ?? {} };
    }
  }
}

function withSpans(payload: CandidatePayload, spans: EvidenceSpan[] | undefined): CandidatePayload {
  if (spans === undefined) {
    return payload;
  }
  return { ...payload, evidence_spans: spans };
}
