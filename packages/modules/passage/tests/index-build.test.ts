import { describe, expect, it } from "vitest";
import { documentIrSchema } from "@corekg/contracts";
import type { Db, OutboxWriter } from "@corekg/framework";
import type { ModelGatewayService } from "@corekg/model-gateway";
import { PassageService } from "../src/application/passage-service.js";
import type {
  EvidenceWriter,
  PassageEvidence,
  PassageRepository,
  PassageServiceDeps,
  PassageVersionContext,
  Trx,
} from "../src/application/ports.js";

// Minimal in-memory deps: transaction passthrough, repository recording calls.
const fakeDb = {
  transaction: () => ({ execute: (fn: (trx: Trx) => Promise<unknown>) => fn({} as Trx) }),
} as unknown as Db;

const VERSION_ID = 7;
const PREVIOUS_VERSION_ID = 9;

function irOf(versionId: number) {
  return documentIrSchema.parse({
    ir_version: "1.0",
    document_version_id: versionId,
    metadata: {
      title: "Policy",
      language: "zh",
      page_count: 1,
      parser: "test",
      parser_version: "1",
      partial: false,
    },
    blocks: [
      {
        id: "b1",
        order: 1,
        type: "heading",
        level: 1,
        text: "Policy",
        location: { page: 1, bbox: [0, 0, 10, 10] },
      },
      {
        id: "b2",
        order: 2,
        type: "paragraph",
        text: "reimbursement policy text",
        location: { page: 1, bbox: [0, 10, 10, 20] },
      },
    ],
  });
}

function setup(
  options: {
    previousVersionId?: number | null;
    profile?: { id: number; dimensions: number; scene: "embedding" };
  } = {},
) {
  const statuses: string[] = [];
  const switches: Array<{
    versionId: number;
    actorId: number;
    embeddingProfileId: number | null;
  }> = [];
  const events: Array<{ event_type: string; payload: Record<string, unknown> }> = [];
  const invalidated: number[] = [];
  const evidence: PassageEvidence[] = [];
  const counts = { countPassages: 0 };
  let savedPassages = 0;

  const version: PassageVersionContext = {
    versionId: VERSION_ID,
    documentId: 3,
    orgId: 1,
    spaceId: 2,
    versionNo: 1,
    documentPublicId: "doc-public",
    versionPublicId: "ver-public",
    irUri: "file:///tmp/ir.json",
    contentKind: "text",
    parseStatus: "parsed",
    versionStatus: "active",
    indexStatus: "pending",
  };

  const repository = {
    findVersionContext: async (versionId: number) =>
      versionId === VERSION_ID
        ? version
        : versionId === options.previousVersionId
          ? { ...version, versionId, versionNo: 0, versionStatus: "superseded" }
          : undefined,
    vectorsAvailable: async () => options.profile !== undefined,
    saveVersion: async (
      _trx: Trx,
      input: { passages: Array<{ chunks: Array<{ content: string }> }> },
    ) => {
      savedPassages = input.passages.length;
      const passageIds = input.passages.map((_, index) => 100 + index);
      const chunks = input.passages.flatMap((passage, passageIndex) =>
        passage.chunks.map((chunk, chunkIndex) => ({
          chunkId: passageIndex * 10 + chunkIndex,
          passageId: 100 + passageIndex,
          content: chunk.content,
        })),
      );
      return { passageIds, chunks };
    },
    countPassages: async () => {
      counts.countPassages += 1;
      return savedPassages;
    },
    setChunkStatuses: async () => {},
    upsertVectors: async () => {},
    invalidateVersion: async (_trx: Trx, versionId: number) => {
      invalidated.push(versionId);
      return 1;
    },
  } as unknown as PassageRepository;

  const deps: PassageServiceDeps = {
    db: fakeDb,
    storage: {
      get: async () => Buffer.from(JSON.stringify(irOf(VERSION_ID))),
      keyOf: (uri: string) => uri.replace("file://", ""),
    } as unknown as PassageServiceDeps["storage"],
    repository,
    outbox: {
      append: async (
        _trx: Trx,
        event: { event_type: string; payload: Record<string, unknown> },
      ) => {
        events.push({ event_type: event.event_type, payload: event.payload });
      },
    } as unknown as OutboxWriter,
    documents: {
      setIndexStatus: async ({ status }: { status: string }) => {
        statuses.push(status);
      },
      switchCurrentVersion: async (input: {
        versionId: number;
        actorId: number;
        embeddingProfileId: number | null;
      }) => {
        switches.push({
          versionId: input.versionId,
          actorId: input.actorId,
          embeddingProfileId: input.embeddingProfileId,
        });
        return { previousVersionId: options.previousVersionId ?? null };
      },
    } as unknown as PassageServiceDeps["documents"],
    gateway: {
      primaryProfile: async () => options.profile,
    } as unknown as ModelGatewayService,
    evidence: {
      writePassages: async (items: PassageEvidence[]) => {
        evidence.push(...items);
      },
    } as EvidenceWriter,
    now: () => new Date("2026-12-08T00:00:00Z"),
  };

  return {
    service: new PassageService(deps),
    statuses,
    switches,
    events,
    invalidated,
    evidence,
    counts,
    saved: () => savedPassages,
  };
}

describe("passage index build vs publish", () => {
  it("indexes without switching or emitting when publish is false", async () => {
    const { service, statuses, switches, events, invalidated, evidence } = setup();

    const result = await service.buildVersion({
      versionId: VERSION_ID,
      actorId: 4,
      publish: false,
    });

    expect(result.passageCount).toBeGreaterThan(0);
    expect(statuses).toEqual(["indexing", "indexed"]);
    expect(switches).toEqual([]);
    expect(events).toEqual([]);
    expect(invalidated).toEqual([]);
    expect(evidence).toHaveLength(result.passageCount);
  });

  it("publishVersion switches, invalidates the previous version and emits one created event", async () => {
    const { service, statuses, switches, events, invalidated, counts, saved } = setup({
      previousVersionId: PREVIOUS_VERSION_ID,
    });
    await service.buildVersion({ versionId: VERSION_ID, actorId: 4, publish: false });

    await service.publishVersion({ versionId: VERSION_ID, actorId: 4 });

    expect(statuses).toEqual(["indexing", "indexed"]);
    expect(switches).toEqual([
      { versionId: VERSION_ID, actorId: 4, embeddingProfileId: null },
    ]);
    expect(invalidated).toEqual([PREVIOUS_VERSION_ID]);
    expect(events.map((event) => event.event_type)).toEqual([
      "passage.invalidated",
      "passage.created",
    ]);
    expect(events[1]!.payload).toEqual({
      document_version_id: String(VERSION_ID),
      passage_count: saved(),
    });
    expect(counts.countPassages).toBe(1);
  });

  it("still publishes by default", async () => {
    const { service, switches, events, invalidated } = setup({
      previousVersionId: PREVIOUS_VERSION_ID,
    });

    await service.buildVersion({ versionId: VERSION_ID, actorId: 4 });

    expect(switches).toEqual([
      { versionId: VERSION_ID, actorId: 4, embeddingProfileId: null },
    ]);
    expect(invalidated).toEqual([PREVIOUS_VERSION_ID]);
    expect(events.filter((event) => event.event_type === "passage.created")).toHaveLength(1);
  });

  it("publishVersion derives the embedding profile when none is passed", async () => {
    const { service, switches } = setup({
      profile: { id: 5, dimensions: 1024, scene: "embedding" },
    });

    await service.publishVersion({ versionId: VERSION_ID, actorId: 4 });

    expect(switches).toEqual([
      { versionId: VERSION_ID, actorId: 4, embeddingProfileId: 5 },
    ]);
  });

  it("publishVersion rejects an unknown version", async () => {
    const { service } = setup();
    await expect(service.publishVersion({ versionId: 404 })).rejects.toMatchObject({
      status: 404,
    });
  });
});
