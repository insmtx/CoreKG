import type { Id } from "@corekg/shared";
import type { ExtractionRun } from "../domain/extraction.js";
import {
  buildExtractionMessages,
  hashPayload,
  parseExtractionOutput,
} from "./extraction-output.js";
import type {
  ChatGateway,
  ExtractionAccess,
  ExtractionRepository,
  GraphDirectory,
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
        });
        const parsed = parseExtractionOutput({ content: result.content, vocabulary });
        const evidenceIds = await this.ensureEvidence(run, batch);
        const candidates = parsed.candidates.map((draft) => ({
          targetType: draft.targetType,
          payload: draft.payload,
          payloadHash: hashPayload(draft.targetType, draft.payload),
          confidence: draft.confidence,
          evidenceIds,
        }));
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

  private async ensureEvidence(run: ExtractionRun, batch: PassageRecord[]): Promise<Id[]> {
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
    const ids = new Set<Id>();
    for (const passage of batch) {
      const evidenceId = map.get(passage.id);
      if (evidenceId !== undefined) {
        ids.add(evidenceId);
      }
    }
    return [...ids];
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
