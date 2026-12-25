import {
  AppError,
  ExternalOperationService,
  ExternalOperationUnknownError,
  createId,
  externalRequestHash,
  getRequestContext,
  withTransaction,
  type OutboxWriter,
} from "@corekg/framework";
import { documentIrSchema } from "@corekg/contracts";
import { chunkPassages, resolveChunkerStrategy } from "./chunker-strategy.js";
import {
  CHUNKER_VERSION,
  DEFAULT_EMBED_BATCH_SIZE,
  EMBED_DIMENSIONS,
  MAX_EMBED_BATCH_SIZE,
  type PassageDraft,
} from "../domain/passage.js";
import {
  DEFAULT_CHUNK_ACL,
  type BuildResult,
  type ChunkAcl,
  type ExternalOperationRunner,
  type PassageServiceDeps,
  type PassageVersionContext,
  type ReembedCandidate,
  type StoredChunk,
  type Trx,
} from "./ports.js";

const NOT_FOUND = (): AppError => new AppError("version_not_found", 404, "version_not_found");
const UNSUPPORTED = (reason: string): AppError =>
  new AppError("index_failed", 409, reason);
const VECTOR_MISSING = (): AppError =>
  new AppError("vector_unavailable", 409, "pgvector_not_installed");
const SUPERSEDED = (): AppError => new AppError("run_superseded", 409, "run_superseded");

const EMPTY: BuildResult = {
  passageCount: 0,
  chunkCount: 0,
  embeddedCount: 0,
  failedCount: 0,
  profileId: null,
};

export class PassageService {
  private readonly outbox: OutboxWriter;
  private readonly now: () => Date;
  private readonly embedBatchSize: number;
  private readonly externalOperations: ExternalOperationRunner;

  constructor(private readonly deps: PassageServiceDeps) {
    this.outbox = deps.outbox;
    this.now = deps.now ?? (() => new Date());
    this.embedBatchSize = normalizeEmbedBatchSize(deps.embedBatchSize);
    this.externalOperations =
      deps.externalOperations ?? new ExternalOperationService({ db: deps.db });
  }

  /**
   * Builds passages/chunks for one parsed text version, writes vectors when an
   * embedding profile and pgvector exist, then makes the version current.
   * With `runId` the build is staged for that pipeline run: rows stay invisible
   * and the version's global index state is only touched by the fenced publish.
   */
  async buildVersion(input: {
    versionId: number;
    actorId?: number;
    publish?: boolean;
    chunkerVersion?: string;
    allowInactive?: boolean;
    runId?: number;
  }): Promise<BuildResult> {
    const chunkerVersion = input.chunkerVersion ?? CHUNKER_VERSION;
    const strategy = resolveChunkerStrategy(chunkerVersion);
    if (strategy === undefined) {
      throw new AppError("invalid_argument", 400, "chunker_version_invalid");
    }
    const staged = input.runId !== undefined;
    const version = await this.deps.repository.findVersionContext(input.versionId);
    if (version === undefined) {
      throw NOT_FOUND();
    }
    // A re-delivered staged build must not downgrade this run's published rows.
    if (staged && version.publishedRunId === input.runId) {
      throw new AppError("run_already_published", 409, "run_already_published");
    }
    if (
      version.parseStatus !== "parsed" ||
      (version.versionStatus !== "active" && input.allowInactive !== true)
    ) {
      return EMPTY;
    }

    const profile = await this.deps.gateway.primaryProfile(version.orgId, "embedding");
    if (profile !== undefined && profile.dimensions !== EMBED_DIMENSIONS) {
      if (!staged) {
        await this.fail(version.versionId, "embedding_dimension_unsupported");
      }
      throw UNSUPPORTED("embedding_dimension_unsupported");
    }

    let indexed = false;
    const startedAt = this.now().getTime();
    try {
      const ir = await this.loadIr(version);
      if (ir.document_version_id !== version.versionId) {
        throw new AppError("ir_version_mismatch", 409, "ir_version_mismatch");
      }
      if (!staged) {
        await this.deps.documents.setIndexStatus({
          versionId: version.versionId,
          status: "indexing",
        });
      }

      const passages = chunkPassages(ir, chunkerVersion);
      const useVectors =
        profile !== undefined && (await this.deps.repository.vectorsAvailable());
      const profileId = useVectors ? (profile?.id ?? null) : null;
      const chunkAcl = await this.resolveChunkAcl(version);
      const saved = await withTransaction(this.deps.db, (trx) =>
        this.deps.repository.saveVersion(trx, {
          version,
          passages,
          chunkerVersion,
          profileId,
          chunkStatus: useVectors ? "pending" : "lexical",
          chunkAcl,
          runId: input.runId ?? null,
          status: staged ? "staged" : "active",
        }),
      );

      const embedded = useVectors
        ? await this.embedChunks(
            version,
            profileId as number,
            saved.chunks,
            staged ? undefined : chunkerVersion,
            input.runId,
          )
        : { embeddedCount: 0, failedCount: 0 };

      if (staged) {
        // Staged products are invisible; evidence, index status and the switch
        // all belong to the fenced publish transaction.
        return {
          passageCount: passages.length,
          chunkCount: saved.chunks.length,
          embeddedCount: embedded.embeddedCount,
          failedCount: embedded.failedCount,
          profileId,
        };
      }

      await this.deps.documents.setIndexStatus({
        versionId: version.versionId,
        status: "indexed",
      });
      await this.deps.documents.recordIndexStats?.({
        versionId: version.versionId,
        chunkCount: saved.chunks.length,
        durationMs: this.now().getTime() - startedAt,
      });
      await this.writeEvidence(version, saved.passageIds, passages);
      if (input.publish !== false) {
        await this.publishBuilt(
          version,
          input.actorId ?? 0,
          profileId,
          passages.length,
          input.allowInactive === true,
        );
      }
      indexed = true;
      return {
        passageCount: passages.length,
        chunkCount: saved.chunks.length,
        embeddedCount: embedded.embeddedCount,
        failedCount: embedded.failedCount,
        profileId,
      };
    } catch (error) {
      // An unknown external result may already have written vectors; leave the
      // version in indexing instead of terminally failing it.
      if (!indexed && !staged && !(error instanceof ExternalOperationUnknownError)) {
        await this.fail(version.versionId, messageOf(error));
      }
      throw error;
    }
  }

  /**
   * Publishes a built version: switches the document's current version,
   * invalidates the previous one and emits `passage.created` for text versions.
   * Excel versions only switch the current version.
   */
  async publishVersion(input: {
    versionId: number;
    actorId?: number;
    pipeline?: { runId: number; stepNo: number; attemptNo: number };
  }): Promise<void> {
    const version = await this.deps.repository.findVersionContext(input.versionId);
    if (version === undefined) {
      throw NOT_FOUND();
    }
    const runId = input.pipeline?.runId;
    if (runId !== undefined) {
      // Fenced pipeline publish: fence validation, activation, evidence,
      // index state, the switch and all effect events commit or roll back
      // together inside the switch transaction.
      const passageCount =
        version.contentKind === "text"
          ? await this.deps.repository.countRunPassages(version.versionId, runId)
          : undefined;
      await this.publishBuilt(
        version,
        input.actorId ?? 0,
        null,
        passageCount,
        false,
        runId,
        async (trx) => {
          await this.assertPublishFence(trx, version.versionId, runId);
          if (version.contentKind === "text") {
            await this.deps.repository.activateRunPassages(trx, {
              versionId: version.versionId,
              runId,
            });
            await this.writeRunEvidence(trx, version, runId);
          }
          await this.deps.documents.markPublishedInTransaction(trx, {
            versionId: version.versionId,
            runId,
          });
        },
      );
      return;
    }
    if (version.versionStatus !== "active") {
      return;
    }
    if (version.contentKind === "excel") {
      if (version.parseStatus !== "parsed") {
        return;
      }
      await this.deps.documents.setIndexStatus({
        versionId: version.versionId,
        status: "indexed",
      });
      await this.publishBuilt(version, input.actorId ?? 0, null, undefined, false);
      return;
    }
    if (version.parseStatus !== "parsed") {
      return;
    }
    const passageCount = await this.deps.repository.countPassages(version.versionId);
    await this.publishBuilt(version, input.actorId ?? 0, null, passageCount, false);
  }

  /**
   * Publish fence (design §6.3): the run must still be running, own this
   * version and carry the latest generation. A version reset by a newer
   * run/reparse also fails the fence — unlike the legacy silent no-op, the
   * pipeline step must fail explicitly instead of completing unpublished.
   */
  private async assertPublishFence(trx: Trx, versionId: number, runId: number): Promise<void> {
    const locked = await this.deps.repository.lockVersionForPublish(trx, versionId);
    if (locked === undefined) {
      throw NOT_FOUND();
    }
    const run = await this.deps.repository.findRunForPublish(trx, runId);
    if (
      run === undefined ||
      run.documentVersionId !== versionId ||
      run.status !== "running" ||
      run.fenceToken !== locked.generation
    ) {
      throw SUPERSEDED();
    }
    if (locked.versionStatus !== "active" || locked.parseStatus !== "parsed") {
      throw SUPERSEDED();
    }
  }

  /** Replaces the version's passage evidence with this run's, inside the publish tx. */
  private async writeRunEvidence(
    trx: Trx,
    version: PassageVersionContext,
    runId: number,
  ): Promise<void> {
    await this.deps.evidence.invalidateVersionPassages(trx, {
      namespaceId: version.namespaceId,
      documentVersionId: version.versionId,
    });
    const rows = await this.deps.repository.findRunPassagesForEvidence(trx, {
      versionId: version.versionId,
      runId,
    });
    // Passages do not store bbox; retrieval resolves citation boxes from the IR.
    await this.deps.evidence.writePassages(
      rows.map((row) => ({
        orgId: version.orgId,
        namespaceId: version.namespaceId,
        documentId: version.documentId,
        documentVersionId: version.versionId,
        passageId: row.passageId,
        blockId: row.blockId,
        page: row.page,
        bbox: null,
        content: row.content,
      })),
      trx,
    );
  }

  /** Rebuilds a superseded version from its stored IR, then makes it current again. */
  async rollbackVersion(input: { versionId: number; actorId?: number }): Promise<BuildResult> {
    const version = await this.deps.repository.findVersionContext(input.versionId);
    if (version === undefined) {
      throw NOT_FOUND();
    }
    if (version.versionStatus === "invalid") {
      throw new AppError("version_not_rollbackable", 409, "version_not_rollbackable");
    }
    if (version.contentKind !== "text") {
      throw new AppError("version_not_rollbackable", 409, "version_not_rollbackable");
    }
    if (version.parseStatus !== "parsed") {
      throw new AppError("version_not_indexed", 409, "version_not_indexed");
    }
    return this.buildVersion({
      versionId: version.versionId,
      actorId: input.actorId ?? 0,
      publish: true,
      allowInactive: true,
    });
  }

  private async publishBuilt(
    version: PassageVersionContext,
    actorId: number,
    embeddingProfileId: number | null,
    passageCount?: number,
    allowSuperseded = false,
    runId?: number,
    beforeSwitch?: (trx: Trx) => Promise<void>,
  ): Promise<void> {
    await this.deps.documents.switchCurrentVersion({
      orgId: version.orgId,
      namespaceId: version.namespaceId,
      actorId,
      documentId: version.documentId,
      versionId: version.versionId,
      embeddingProfileId,
      ...(allowSuperseded ? { allowSuperseded: true } : {}),
      ...(beforeSwitch === undefined ? {} : { beforeSwitch }),
      audit: {
        action: "passage.publish",
        reason: "passage.publish",
        after: {
          version_no: version.versionNo,
          content_kind: version.contentKind,
          passage_count: passageCount ?? 0,
          embedding_profile_id: embeddingProfileId,
        },
      },
      // Invalidate the previous version in the same transaction as the switch:
      // either the new version becomes current and old rows/vectors are gone,
      // or the switch rolls back and the old version keeps serving.
      onSwitched: async (trx, { previousVersionId }) => {
        // Fires for every successful switch, including first publish and republish.
        await this.emitInTransaction(trx, version, "document.published", {
          document_id: String(version.documentId),
          version_id: String(version.versionId),
          ...(runId === undefined ? {} : { run_id: String(runId) }),
        });
        // Rebuilding the version that is already current must not invalidate
        // the rows that were just written; old chunker_version rows were
        // already invalidated inside saveVersion.
        if (previousVersionId !== null && previousVersionId !== version.versionId) {
          await this.deps.repository.invalidateVersion(trx, previousVersionId);
          await this.emitInTransaction(trx, version, "passage.invalidated", {
            document_version_id: String(previousVersionId),
          });
        }
        // Pipeline publish keeps passage.created in the same atomic commit.
        if (runId !== undefined) {
          await this.emitInTransaction(trx, version, "passage.created", {
            document_version_id: String(version.versionId),
            passage_count: passageCount ?? 0,
          });
        }
      },
    });
    if (runId === undefined) {
      await this.emit(version, "passage.created", {
        document_version_id: String(version.versionId),
        passage_count: passageCount ?? 0,
      });
    }
  }

  /** Fills lexical/failed chunks for one profile; safe to run repeatedly. */
  async reembed(input: {
    orgId: number;
    profileId: number;
    batchSize?: number;
  }): Promise<{ embedded: number; failed: number }> {
    const profile = await this.deps.gateway.profile(input.orgId, input.profileId);
    if (profile === undefined || profile.scene !== "embedding") {
      throw NOT_FOUND();
    }
    if (profile.dimensions !== EMBED_DIMENSIONS) {
      throw UNSUPPORTED("embedding_dimension_unsupported");
    }
    if (!(await this.deps.repository.vectorsAvailable())) {
      throw VECTOR_MISSING();
    }

    const limit = input.batchSize ?? 200;
    const candidates = await this.deps.repository.findReembedCandidates({
      orgId: input.orgId,
      profileId: input.profileId,
      limit,
    });
    let embedded = 0;
    let failed = 0;
    const groups = new Map<number, ReembedCandidate[]>();
    for (const candidate of candidates) {
      const group = groups.get(candidate.namespaceId) ?? [];
      group.push(candidate);
      groups.set(candidate.namespaceId, group);
    }
    for (const [namespaceId, group] of groups) {
      for (let offset = 0; offset < group.length; offset += this.embedBatchSize) {
        const batch = group.slice(offset, offset + this.embedBatchSize);
        const texts = batch.map((candidate) => candidate.content);
        const requestHash = externalRequestHash({
          orgId: input.orgId,
          profileId: input.profileId,
          namespaceId,
          chunkIds: batch.map((candidate) => candidate.chunkId),
          texts,
        });
        const result = await this.externalOperations.execute(
          {
            orgId: input.orgId,
            namespaceId,
            operationType: "embedding.create",
            operationKey: `passage:reembed:${input.orgId}:${input.profileId}:${namespaceId}:${batch[0]!.chunkId}:${batch.length}:${requestHash}`,
            requestHash,
          },
          () =>
            this.deps.gateway.embed({
              orgId: input.orgId,
              profileId: input.profileId,
              texts,
            }),
        );
        for (const [index, vector] of result.vectors.entries()) {
          const candidate = batch[index];
          if (candidate === undefined) {
            continue;
          }
          if (vector === null || vector.length !== EMBED_DIMENSIONS) {
            await this.deps.repository.markChunkFailed(candidate.chunkId);
            failed += 1;
            continue;
          }
          await this.deps.repository.markReembedded({
            chunkId: candidate.chunkId,
            profileId: input.profileId,
            embedding: vector,
          });
          embedded += 1;
        }
      }
    }
    return { embedded, failed };
  }

  /** Marks a version's passages/chunks invalid and drops its vectors. Idempotent. */
  async invalidateVersion(input: { versionId: number }): Promise<number> {
    const version = await this.deps.repository.findVersionContext(input.versionId);
    if (version === undefined) {
      return 0;
    }
    const invalidated = await withTransaction(this.deps.db, (trx) =>
      this.deps.repository.invalidateVersion(trx, input.versionId),
    );
    await this.emit(version, "passage.invalidated", {
      document_version_id: String(input.versionId),
    });
    return invalidated;
  }

  /** Cleans every version of a deleted document; the read path already filters. */
  async invalidateDocument(input: { documentId: number }): Promise<number> {
    const versionIds = await this.deps.repository.versionIdsForDocument(input.documentId);
    let total = 0;
    for (const versionId of versionIds) {
      total += await this.invalidateVersion({ versionId });
    }
    return total;
  }

  private async embedChunks(
    version: PassageVersionContext,
    profileId: number,
    chunks: StoredChunk[],
    chunkerVersion?: string,
    runId?: number,
  ): Promise<{ embeddedCount: number; failedCount: number }> {
    const vectors: Array<{ chunkId: number; profileId: number; embedding: number[] }> = [];
    const embeddedIds: number[] = [];
    const failedIds: number[] = [];
    for (let offset = 0; offset < chunks.length; offset += this.embedBatchSize) {
      const batch = chunks.slice(offset, offset + this.embedBatchSize);
      const texts = batch.map((chunk) => chunk.content);
      const requestHash = externalRequestHash({
        versionId: version.versionId,
        profileId,
        runId: runId ?? null,
        texts,
      });
      const result = await this.externalOperations.execute(
        {
          orgId: version.orgId,
          namespaceId: version.namespaceId,
          ...(runId === undefined ? {} : { pipelineRunId: runId }),
          operationType: "embedding.create",
          operationKey: `passage:embed:${version.versionId}:${profileId}:${offset}:${requestHash}${runId === undefined ? "" : `:run:${runId}`}`,
          requestHash,
        },
        () =>
          this.deps.gateway.embed({
            orgId: version.orgId,
            profileId,
            texts,
          }),
      );
      result.vectors.forEach((vector, index) => {
        const chunk = batch[index];
        if (chunk === undefined) {
          return;
        }
        if (vector === null || vector.length !== EMBED_DIMENSIONS) {
          failedIds.push(chunk.chunkId);
          return;
        }
        vectors.push({ chunkId: chunk.chunkId, profileId, embedding: vector });
        embeddedIds.push(chunk.chunkId);
      });
    }
    await this.deps.repository.upsertVectors(vectors);
    await withTransaction(this.deps.db, async (trx) => {
      await this.deps.repository.setChunkStatuses(trx, embeddedIds, "embedded");
      await this.deps.repository.setChunkStatuses(trx, failedIds, "failed");
      if (chunkerVersion !== undefined) {
        await this.deps.repository.finalizeChunkerVersion(
          trx,
          version.versionId,
          chunkerVersion,
        );
      }
    });
    return { embeddedCount: embeddedIds.length, failedCount: failedIds.length };
  }

  private async resolveChunkAcl(version: PassageVersionContext): Promise<ChunkAcl> {
    if (this.deps.chunkAcl === undefined) {
      return { ...DEFAULT_CHUNK_ACL, aclRead: [], aclDeptRead: [] };
    }
    try {
      return await this.deps.chunkAcl.resolve({
        orgId: version.orgId,
        namespaceId: version.namespaceId,
        documentId: version.documentId,
      });
    } catch {
      // Fail closed when ACL resolution fails: mark truncated so retrieval
      // falls back to per-document checks instead of widening access.
      return {
        visibility: "space",
        aclRead: [],
        aclDeptRead: [],
        aclOrg: false,
        aclTruncated: true,
      };
    }
  }

  private async loadIr(version: PassageVersionContext) {
    if (version.irUri === "") {
      throw new AppError("ir_missing", 409, "ir_missing");
    }
    const bytes = await this.deps.storage.get(this.deps.storage.keyOf(version.irUri));
    let parsed: unknown;
    try {
      parsed = JSON.parse(bytes.toString("utf8"));
    } catch {
      throw new AppError("ir_invalid", 409, "ir_invalid");
    }
    return documentIrSchema.parse(parsed);
  }

  private async writeEvidence(
    version: PassageVersionContext,
    passageIds: number[],
    passages: PassageDraft[],
  ): Promise<void> {
    const items = passages.map((passage, index) => ({
      orgId: version.orgId,
      namespaceId: version.namespaceId,
      documentId: version.documentId,
      documentVersionId: version.versionId,
      passageId: passageIds[index] as number,
      blockId: passage.blockRefs[0] ?? "",
      page: passage.pageStart,
      bbox: passage.firstBbox,
      content: passage.content,
    }));
    await this.deps.evidence.writePassages(items);
  }

  private async fail(versionId: number, error: string): Promise<void> {
    await this.deps.documents.setIndexStatus({ versionId, status: "failed", error });
  }

  private async emit(
    version: PassageVersionContext,
    eventType: "passage.created" | "passage.invalidated" | "document.published",
    payload: Record<string, unknown>,
  ): Promise<void> {
    await withTransaction(this.deps.db, (trx) =>
      this.emitInTransaction(trx, version, eventType, payload),
    );
  }

  private async emitInTransaction(
    trx: Trx,
    version: PassageVersionContext,
    eventType: "passage.created" | "passage.invalidated" | "document.published",
    payload: Record<string, unknown>,
  ): Promise<void> {
    await this.outbox.append(trx, {
      event_id: createId(),
      event_type: eventType,
      event_version: 1,
      aggregate_type: "document",
      aggregate_id: String(version.documentId),
      aggregate_version: version.versionNo,
      org_id: String(version.orgId),
      namespace_id: String(version.namespaceId),
      occurred_at: this.now().toISOString(),
      trace_id: getRequestContext()?.traceId ?? createId(),
      payload,
    });
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function normalizeEmbedBatchSize(value: number | undefined): number {
  if (value === undefined || !Number.isInteger(value) || value < 1) {
    return DEFAULT_EMBED_BATCH_SIZE;
  }
  return Math.min(value, MAX_EMBED_BATCH_SIZE);
}

export function embedBatchSizeFromEnv(env: NodeJS.ProcessEnv | undefined): number {
  const raw = env?.EMBEDDING_BATCH_SIZE;
  if (raw === undefined || raw.trim() === "") {
    return DEFAULT_EMBED_BATCH_SIZE;
  }
  return normalizeEmbedBatchSize(Number(raw));
}
