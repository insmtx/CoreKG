import { EVIDENCE_ERROR_CODES, type CandidateValidationError } from "@corekg/contracts";
import type { Id } from "@corekg/shared";
import type {
  BlockOutputSnapshot,
  CandidatePayload,
  ExtractionBlock,
  ExtractionRun,
} from "../domain/extraction.js";
import {
  buildExtractionMessages,
  hashPayload,
  parseExtractionOutput,
  sanitizeFailureText,
  sha256Hex,
  type CandidateDraft,
} from "./extraction-output.js";
import type {
  CandidateValidator,
  ChatGateway,
  ExtractionAccess,
  ExtractionGraph,
  ExtractionRepository,
  GraphDirectory,
  NewCandidate,
  OntologyReader,
  PassageRecord,
} from "./ports.js";

export interface PassageEvidenceInput {
  orgId: Id;
  namespaceId: Id;
  documentId: Id;
  documentVersionId: Id;
  passageId: Id;
  blockId: string;
  page: number | null;
  bbox: unknown;
  content: string;
}

/** Structural match for the evidence module's passage writer. */
export interface PassageEvidenceWriter {
  writePassages(items: PassageEvidenceInput[]): Promise<void>;
}

export interface ExtractionRunnerDeps {
  repository: ExtractionRepository;
  directory: GraphDirectory;
  ontology: OntologyReader;
  gateway: ChatGateway;
  evidence: PassageEvidenceWriter;
  access: ExtractionAccess;
  /** Semantic validation; absent degrades to parse-only candidates. */
  validator?: CandidateValidator;
  concurrency?: number;
  maxBatchTokens?: number;
}

const DEFAULT_MAX_BATCH_TOKENS = 4000;

export class ExtractionRunner {
  private readonly concurrency: number;
  private readonly maxBatchTokens: number;

  constructor(private readonly deps: ExtractionRunnerDeps) {
    this.concurrency = deps.concurrency ?? 3;
    this.maxBatchTokens = deps.maxBatchTokens ?? DEFAULT_MAX_BATCH_TOKENS;
  }

  /** Legacy `{runId}` entry point: block rows when present, runtime batching otherwise. */
  async run(runId: Id): Promise<void> {
    const run = await this.deps.repository.findRunById(runId);
    if (run === undefined) {
      throw new Error("extraction_run_not_found");
    }
    // Only queued/failed runs execute; succeeded or in-flight runs are replays.
    if (run.status !== "queued" && run.status !== "failed") {
      return;
    }
    // Recheck at consumption time: access may have been revoked since enqueue.
    await this.deps.access.requireRunnable({
      orgId: run.orgId,
      namespaceId: run.namespaceId,
      documentId: run.documentId,
    });
    const graph = await this.deps.directory.findById(run.graphId);
    if (graph === undefined) {
      await this.fail(run, "graph not found");
      return;
    }
    const blocks = await this.deps.repository.listBlocks(run.id);
    if (blocks.length > 0) {
      for (const block of blocks) {
        if (block.status === "queued") {
          await this.executeBlock(run, graph, block, false);
        }
      }
      return;
    }
    await this.runLegacy(run, graph);
  }

  /** Block-level entry point; duplicate or stale-attempt deliveries are no-ops. */
  async runBlock(
    runId: Id,
    blockIndex: number,
    input: { inputHash: string; attempt: number },
  ): Promise<void> {
    const run = await this.deps.repository.findRunById(runId);
    if (run === undefined) {
      throw new Error("extraction_run_not_found");
    }
    // Recheck before any write: revoked access must leave the run untouched.
    await this.deps.access.requireRunnable({
      orgId: run.orgId,
      namespaceId: run.namespaceId,
      documentId: run.documentId,
    });
    const claimed = await this.deps.repository.claimBlock({
      runId,
      blockIndex,
      inputHash: input.inputHash,
      attempt: input.attempt,
    });
    if (!claimed) {
      return;
    }
    const graph = await this.deps.directory.findById(run.graphId);
    if (graph === undefined) {
      await this.settleFailure(run, blockIndex, input, "graph not found");
      return;
    }
    const block = (await this.deps.repository.listBlocks(run.id)).find(
      (item) => item.blockIndex === blockIndex,
    );
    if (block === undefined) {
      return;
    }
    await this.executeBlock(run, graph, block, true);
  }

  private async executeBlock(
    run: ExtractionRun,
    graph: ExtractionGraph,
    block: ExtractionBlock,
    alreadyClaimed: boolean,
  ): Promise<void> {
    const claim = {
      runId: run.id,
      blockIndex: block.blockIndex,
      inputHash: block.inputHash,
      attempt: block.attempt,
    };
    if (!alreadyClaimed) {
      // Legacy whole-run delivery claims through the same atomic transition.
      const claimed = await this.deps.repository.claimBlock(claim);
      if (!claimed) {
        return;
      }
    }
    try {
      const vocabulary = await this.deps.ontology.read(graph.ontologyId);
      const byId = new Map(
        (await this.deps.repository.passagesForVersion(run.documentVersionId))
          .filter((passage) => passage.content.trim() !== "")
          .map((passage) => [passage.id, passage]),
      );
      const batch = block.passageIds
        .map((id) => byId.get(id))
        .filter((passage): passage is PassageRecord => passage !== undefined);
      const result = await this.deps.gateway.chat({
        orgId: run.orgId,
        scene: "extraction",
        messages: buildExtractionMessages(vocabulary, batch),
        temperature: 0,
        maxTokens: 2000,
        ...(run.modelProfileId === null ? {} : { profileId: run.modelProfileId }),
      });
      const parsed = parseExtractionOutput({
        content: result.content,
        vocabulary,
        passages: batch,
        documentVersionId: run.documentVersionPublicId,
      });
      const evidenceByPassage = await this.ensureEvidence(run, batch);
      const candidates = await this.toNewCandidates(run, parsed.candidates, batch, evidenceByPassage);
      if (candidates.length > 0) {
        await this.deps.repository.insertCandidates(run, candidates);
      }
      const outputSnapshot: BlockOutputSnapshot = {
        schema_version: 1,
        raw_response: result.content,
        parsed: {
          candidates: candidates.map((candidate) => ({
            target_type: candidate.targetType,
            payload: candidate.payload,
            confidence: candidate.confidence,
            payload_hash: candidate.payloadHash,
          })),
          failures: parsed.failures,
        },
        failures: parsed.failures,
      };
      await this.deps.repository.settleBlock({
        ...claim,
        status: "succeeded",
        outputSnapshot,
        outputContentHash: sha256Hex(result.content),
      });
    } catch (error) {
      await this.settleFailure(run, block.blockIndex, claim, sanitizeFailureText(messageOf(error)));
    }
  }

  private async settleFailure(
    run: ExtractionRun,
    blockIndex: number,
    claim: { inputHash: string; attempt: number },
    error: string,
  ): Promise<void> {
    await this.deps.repository.settleBlock({
      runId: run.id,
      blockIndex,
      inputHash: claim.inputHash,
      attempt: claim.attempt,
      status: "failed",
      error,
      outputSnapshot: {
        schema_version: 1,
        raw_response: "",
        parsed: { candidates: [], failures: [] },
        failures: [],
        error,
      },
      outputContentHash: null,
    });
  }

  /** Pre-block runs: batch at consumption time, aggregate in memory. */
  private async runLegacy(run: ExtractionRun, graph: ExtractionGraph): Promise<void> {
    const vocabulary = await this.deps.ontology.read(graph.ontologyId);
    const passages = (await this.deps.repository.passagesForVersion(run.documentVersionId)).filter(
      (passage) => passage.content.trim() !== "",
    );
    if (passages.length === 0) {
      await this.deps.repository.updateRun(run.id, {
        status: "succeeded",
        blockTotal: 0,
        blockDone: 0,
        error: "no_passages",
      });
      return;
    }

    const batches = batchPassages(passages, this.maxBatchTokens);
    await this.deps.repository.updateRun(run.id, {
      status: "running",
      blockTotal: batches.length,
      blockDone: 0,
      failedBlocks: [],
      failures: [],
      error: "",
    });

    let done = 0;
    const failedBlocks: number[] = [];
    const failures: unknown[] = [];

    await runPool(batches, this.concurrency, async (batch, index) => {
      try {
        const result = await this.deps.gateway.chat({
          orgId: run.orgId,
          scene: "extraction",
          messages: buildExtractionMessages(vocabulary, batch),
          temperature: 0,
          maxTokens: 2000,
          ...(run.modelProfileId === null ? {} : { profileId: run.modelProfileId }),
        });
        const parsed = parseExtractionOutput({
          content: result.content,
          vocabulary,
          passages: batch,
          documentVersionId: run.documentVersionPublicId,
        });
        const evidenceByPassage = await this.ensureEvidence(run, batch);
        const candidates = await this.toNewCandidates(run, parsed.candidates, batch, evidenceByPassage);
        if (candidates.length > 0) {
          await this.deps.repository.insertCandidates(run, candidates);
        }
        if (parsed.failures.length > 0) {
          failures.push({ block: index, failures: parsed.failures });
        }
        done += 1;
        await this.deps.repository.updateRun(run.id, { blockDone: done });
      } catch (error) {
        failedBlocks.push(index);
        failures.push({ block: index, error: messageOf(error) });
        await this.deps.repository.updateRun(run.id, {
          failedBlocks: [...failedBlocks],
          failures: [...failures],
        });
      }
    });

    const failed = failedBlocks.length === batches.length;
    await this.deps.repository.updateRun(run.id, {
      status: failed ? "failed" : "succeeded",
      blockDone: done,
      failedBlocks,
      failures,
      error: failed ? "all blocks failed" : "",
    });
  }

  /** Semantic validation + per-candidate evidence mapping (design §6.4). */
  private async toNewCandidates(
    run: ExtractionRun,
    drafts: CandidateDraft[],
    batch: PassageRecord[],
    evidenceByPassage: Map<Id, Id>,
  ): Promise<NewCandidate[]> {
    const passageByPublicId = new Map(batch.map((passage) => [passage.publicId, passage]));
    const candidates: NewCandidate[] = [];
    for (const draft of drafts) {
      let payload: CandidatePayload = draft.payload;
      let errors: CandidateValidationError[] = draft.validationErrors;
      let eovId: Id | null = run.effectiveOntologyVersionId;
      if (this.deps.validator !== undefined) {
        const outcome = await this.deps.validator.validate({
          orgId: run.orgId,
          namespaceId: run.namespaceId,
          graphId: run.graphId,
          targetType: draft.targetType,
          payload,
        });
        payload = outcome.payload;
        errors = [...errors, ...outcome.errors];
        eovId = outcome.effectiveOntologyVersionId;
      }
      // Evidence verification failures clear evidence ids; ontology errors keep them.
      const evidenceFailed = errors.some((error) => EVIDENCE_ERROR_CODES.has(error.code));
      const evidenceIds: Id[] = [];
      if (!evidenceFailed) {
        for (const publicId of draft.evidencePassagePublicIds) {
          const passage = passageByPublicId.get(publicId);
          const evidenceId = passage === undefined ? undefined : evidenceByPassage.get(passage.id);
          if (evidenceId !== undefined) {
            evidenceIds.push(evidenceId);
          }
        }
      }
      candidates.push({
        targetType: draft.targetType,
        payload,
        payloadHash: hashPayload(draft.targetType, payload),
        confidence: draft.confidence,
        evidenceIds,
        validationErrors: errors,
        effectiveOntologyVersionId: eovId,
      });
    }
    return candidates;
  }

  private async ensureEvidence(run: ExtractionRun, batch: PassageRecord[]): Promise<Map<Id, Id>> {
    const passageIds = batch.map((passage) => passage.id);
    let map = await this.deps.repository.evidenceIdsForPassages({
      orgId: run.orgId,
      namespaceId: run.namespaceId,
      passageIds,
    });
    const missing = batch.filter((passage) => !map.has(passage.id));
    if (missing.length > 0) {
      await this.deps.evidence.writePassages(
        missing.map((passage) => ({
          orgId: run.orgId,
          namespaceId: run.namespaceId,
          documentId: run.documentId,
          documentVersionId: run.documentVersionId,
          passageId: passage.id,
          blockId: passage.blockRefs[0] ?? passage.publicId,
          page: passage.pageStart,
          bbox: null,
          content: passage.content,
        })),
      );
      map = await this.deps.repository.evidenceIdsForPassages({
        orgId: run.orgId,
        namespaceId: run.namespaceId,
        passageIds,
      });
    }
    return map;
  }

  private async fail(run: ExtractionRun, message: string): Promise<void> {
    await this.deps.repository.updateRun(run.id, { status: "failed", error: message });
  }
}

export function batchPassages(passages: PassageRecord[], maxTokens: number): PassageRecord[][] {
  const batches: PassageRecord[][] = [];
  let current: PassageRecord[] = [];
  let tokens = 0;
  for (const passage of passages) {
    const cost = Math.max(passage.tokenCount, 1);
    if (current.length > 0 && tokens + cost > maxTokens) {
      batches.push(current);
      current = [];
      tokens = 0;
    }
    current.push(passage);
    tokens += cost;
  }
  if (current.length > 0) {
    batches.push(current);
  }
  return batches;
}

async function runPool<T>(
  items: T[],
  concurrency: number,
  work: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      await work(items[index]!, index);
    }
  });
  await Promise.all(workers);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "unknown error";
}