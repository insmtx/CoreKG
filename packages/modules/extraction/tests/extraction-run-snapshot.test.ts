import { createHash, randomUUID } from "node:crypto";
import { sql } from "kysely";
import { describe, expect, it } from "vitest";
import {
  allowAllPluginGate,
  createServer,
  PostgresJobQueue,
  type Db,
} from "@corekg/framework";
import { createGraphDirectory, createOntologyReader } from "@corekg/semantic";
import { ExtractionService } from "../src/application/extraction-service.js";
import { CandidateService } from "../src/application/candidate-service.js";
import { ExtractionRunner } from "../src/application/extraction-runner.js";
import { EXTRACT_QUEUE } from "../src/application/extraction-enqueuer.js";
import {
  buildExtractionMessages,
  canonicalHash,
  EXTRACTION_PROMPT_TEMPLATE_V1,
  hashPayload,
  sanitizeFailureText,
} from "../src/application/extraction-output.js";
import { PostgresExtractionRepository } from "../src/infrastructure/postgres-extraction.repository.js";
import { createExtractionAccess } from "../src/infrastructure/extraction-access.js";
import { createModelProfileDirectory } from "../src/infrastructure/model-profile-directory.js";
import type {
  ExtractionModelProfile,
  ExtractionModelProvider,
  ModelProfileDirectory,
} from "../src/application/ports.js";
import { registerExtractionRoutes } from "../src/interfaces/extraction.routes.js";
import { describeDb, useTestDb } from "./support/db.js";

const id = (): string => randomUUID().replaceAll("-", "").slice(0, 12);
const sha256 = (value: string): string => createHash("sha256").update(value).digest("hex");

interface Fixture {
  orgId: number;
  userId: number;
  namespaceId: number;
  graphId: number;
  graphPublicId: string;
  ontologyId: number;
  personClassId: number;
  documentId: number;
  documentPublicId: string;
  versionId: number;
  versionPublicId: string;
}

async function seed(db: Db): Promise<Fixture> {
  const orgId = Number(
    (await sql<{ id: string }>`insert into organizations (public_id, name) values (${id()}, ${id()}) returning id`.execute(db)).rows[0]!.id,
  );
  const userId = Number(
    (await sql<{ id: string }>`insert into users (public_id, org_id, email) values (${id()}, ${orgId}, ${`${id()}@example.test`}) returning id`.execute(db)).rows[0]!.id,
  );
  const namespaceId = Number(
    (await sql<{ id: string }>`insert into namespaces (public_id, org_id, name) values (${id()}, ${orgId}, ${id()}) returning id`.execute(db)).rows[0]!.id,
  );
  const ontologyId = Number(
    (await sql<{ id: string }>`insert into ontologies (public_id, layer, org_id, name) values (${id()}, 'customer', ${orgId}, ${id()}) returning id`.execute(db)).rows[0]!.id,
  );
  const personClassId = Number(
    (await sql<{ id: string }>`insert into ontology_classes (ontology_id, name) values (${ontologyId}, 'Person') returning id`.execute(db)).rows[0]!.id,
  );
  const graphPublicId = id();
  const graphId = Number(
    (await sql<{ id: string }>`insert into knowledge_graphs (public_id, org_id, namespace_id, ontology_id, name, status) values (${graphPublicId}, ${orgId}, ${namespaceId}, ${ontologyId}, ${id()}, 'active') returning id`.execute(db)).rows[0]!.id,
  );
  const documentPublicId = id();
  const documentId = Number(
    (await sql<{ id: string }>`insert into documents (public_id, org_id, namespace_id, title, status) values (${documentPublicId}, ${orgId}, ${namespaceId}, 'Snapshot Doc', 'active') returning id`.execute(db)).rows[0]!.id,
  );
  const versionPublicId = id();
  const versionId = Number(
    (await sql<{ id: string }>`
      insert into document_versions (public_id, org_id, namespace_id, document_id, version_no, content_hash, storage_uri, parse_status, status)
      values (${versionPublicId}, ${orgId}, ${namespaceId}, ${documentId}, 1, ${"a".repeat(64)}, 's3://x', 'parsed', 'active') returning id
    `.execute(db)).rows[0]!.id,
  );
  await sql`update documents set current_version_id = ${versionId} where id = ${documentId}`.execute(db);
  return {
    orgId, userId, namespaceId, graphId, graphPublicId, ontologyId, personClassId,
    documentId, documentPublicId, versionId, versionPublicId,
  };
}

async function addPassage(
  db: Db,
  f: Fixture,
  sectionNo: number,
  content: string,
  tokenCount: number,
): Promise<{ id: number; publicId: string }> {
  const publicId = id();
  const row = await sql<{ id: string }>`
    insert into passages (public_id, org_id, namespace_id, document_id, document_version_id, section_no, content, token_count, block_refs)
    values (${publicId}, ${f.orgId}, ${f.namespaceId}, ${f.documentId}, ${f.versionId}, ${sectionNo}, ${content}, ${tokenCount}, '{}')
    returning id
  `.execute(db);
  return { id: Number(row.rows[0]!.id), publicId };
}

async function bindEov(db: Db, f: Fixture): Promise<{ publicId: string; contentHash: string }> {
  const publicId = id();
  const contentHash = "e".repeat(64);
  const row = await sql<{ id: string }>`
    insert into ontology_effective_versions (public_id, org_id, namespace_id, graph_id, content_hash, resolved_view)
    values (${publicId}, ${f.orgId}, ${f.namespaceId}, ${f.graphId}, ${contentHash}, '{}'::jsonb) returning id
  `.execute(db);
  await sql`update knowledge_graphs set ontology_binding_id = ${Number(row.rows[0]!.id)} where id = ${f.graphId}`.execute(db);
  return { publicId, contentHash };
}

function profileDirectory(
  profiles: Array<ExtractionModelProfile & { isPrimary?: boolean }>,
  providers: ExtractionModelProvider[],
): ModelProfileDirectory {
  return createModelProfileDirectory({
    getProfile: async (_orgId, publicId) => profiles.find((p) => p.publicId === publicId),
    primaryProfile: async (_orgId, scene) =>
      profiles.find((p) => p.scene === scene && p.status === "active" && p.isPrimary === true),
    getProviderById: async (_orgId, providerId) => providers.find((p) => (p as { id?: number }).id === providerId),
  });
}

const provider: ExtractionModelProvider & { id: number } = {
  id: 77,
  publicId: "prov77",
  name: "Test Provider",
  type: "openai_compatible",
};
const primaryProfile: ExtractionModelProfile & { isPrimary: boolean } = {
  id: 88,
  publicId: "mp88",
  scene: "extraction",
  status: "active",
  model: "gpt-test",
  version: 2,
  providerId: 77,
  isPrimary: true,
};

function serviceFor(
  db: Db,
  options: { modelProfiles?: ModelProfileDirectory; warn?: (message: string) => void } = {},
): ExtractionService {
  return new ExtractionService(
    new PostgresExtractionRepository(db),
    createGraphDirectory(db),
    {
      async submit(input) {
        const jobs = new PostgresJobQueue(db);
        const result = await jobs.submit({
          queue: EXTRACT_QUEUE,
          jobType: "graph.extract",
          orgId: input.orgId,
          idempotencyKey: `extract-block:${input.runId}:${input.blockIndex}:${input.inputHash}:${input.attempt}`,
          payload: { runId: input.runId, blockIndex: input.blockIndex, inputHash: input.inputHash, attempt: input.attempt },
          maxAttempts: 3,
        });
        return { created: result.created };
      },
    },
    {
      ontology: createOntologyReader(db),
      ...(options.modelProfiles === undefined ? {} : { modelProfiles: options.modelProfiles }),
      ...(options.warn === undefined ? {} : { warn: options.warn }),
    },
  );
}

function runnerFor(db: Db, gateway: { chat: (input: never) => Promise<{ content: string }> }): ExtractionRunner {
  return new ExtractionRunner({
    repository: new PostgresExtractionRepository(db),
    directory: createGraphDirectory(db),
    ontology: createOntologyReader(db),
    gateway: gateway as never,
    evidence: { writePassages: async () => undefined },
    access: createExtractionAccess({ db, gate: allowAllPluginGate }),
  });
}

const validOutput = JSON.stringify({
  entities: [{ name: "Alice", class: "Person", confidence: 0.9 }],
  relations: [],
});

describe("sanitizeFailureText", () => {
  it("redacts bearer tokens and key/value secrets and truncates", () => {
    const text = sanitizeFailureText("upstream 500 Authorization: Bearer super-secret-token api_key=abc123 token: xyz");
    expect(text).not.toContain("super-secret-token");
    expect(text).not.toContain("abc123");
    expect(text).not.toContain("xyz");
    expect(text).toContain("[REDACTED]");
    const long = sanitizeFailureText("x".repeat(5000));
    expect(long.length).toBeLessThanOrEqual(2001);
  });
});

describe("canonicalHash", () => {
  it("is stable across object key order", () => {
    expect(canonicalHash({ a: 1, b: [2, 3] })).toBe(canonicalHash({ b: [2, 3], a: 1 }));
  });
});

describeDb("extraction run snapshots and block-level retries", () => {
  const db = useTestDb();

  it("trigger persists a reproducible snapshot, plans blocks and enqueues block jobs", async () => {
    const handle = db();
    const f = await seed(handle);
    const p1 = await addPassage(handle, f, 1, "Alice works at Acme", 3000);
    const p2 = await addPassage(handle, f, 2, "Bob works at Acme", 3000);
    const eov = await bindEov(handle, f);
    const warnings: string[] = [];
    const service = serviceFor(handle, {
      modelProfiles: profileDirectory([primaryProfile], [provider]),
      warn: (message) => warnings.push(message),
    });

    const runs = await service.trigger(f.orgId, f.graphPublicId, {
      documentIds: undefined,
      documentVersionIds: undefined,
      createdBy: f.userId,
    });
    expect(runs).toHaveLength(1);
    const run = runs[0]!;
    expect(run.status).toBe("queued");
    expect(run.blockTotal).toBe(2);
    expect(run.blocks.map((b) => b.status)).toEqual(["queued", "queued"]);
    expect(run.blocks.map((b) => b.attempt)).toEqual([1, 1]);
    expect(run.modelProfileId).toBe(primaryProfile.id);
    expect(run.effectiveOntologyVersionId).not.toBeNull();

    const snapshot = run.runSnapshot;
    expect(snapshot.schema_version).toBe(1);
    expect(snapshot.document_version_id).toBe(f.versionPublicId);
    expect(snapshot.document_content_hash).toBe("a".repeat(64));
    expect(snapshot.passage_set_hash).toBe(
      canonicalHash([
        { public_id: p1.publicId, content_hash: sha256("Alice works at Acme") },
        { public_id: p2.publicId, content_hash: sha256("Bob works at Acme") },
      ]),
    );
    expect(snapshot.effective_ontology_version_id).toBe(eov.publicId);
    expect(snapshot.effective_ontology_content_hash).toBe(eov.contentHash);
    expect(snapshot.model_profile_id).toBe(primaryProfile.publicId);
    expect(snapshot.model).toBe("gpt-test");
    expect(snapshot.model_version).toBe("2");
    expect(snapshot.provider_id).toBe("prov77");
    expect(snapshot.provider_name).toBe("Test Provider");
    expect(snapshot.provider_type).toBe("openai_compatible");
    expect(snapshot.prompt_version).toBe("v1");
    expect(snapshot.prompt_template_hash).toBe(sha256(EXTRACTION_PROMPT_TEMPLATE_V1));
    expect(snapshot.parameters).toEqual({
      temperature: 0,
      max_tokens: 2000,
      max_batch_tokens: 4000,
      max_input_chars: 200000,
    });
    expect(snapshot.output_schema_version).toBe(1);
    expect(snapshot.pipeline_version).toBe("v1");
    expect(warnings).toEqual([]);

    // Block input hashes are the canonical rendered messages per block.
    const vocabulary = await createOntologyReader(handle).read(f.ontologyId);
    const passages = await new PostgresExtractionRepository(handle).passagesForVersion(f.versionId);
    const expectedHashes = [
      canonicalHash(buildExtractionMessages(vocabulary, [passages[0]!])),
      canonicalHash(buildExtractionMessages(vocabulary, [passages[1]!])),
    ];
    expect(run.blocks.map((b) => b.inputHash)).toEqual(expectedHashes);
    expect(snapshot.rendered_prompt_hash).toBe(
      canonicalHash([
        buildExtractionMessages(vocabulary, [passages[0]!]),
        buildExtractionMessages(vocabulary, [passages[1]!]),
      ]),
    );

    const jobs = await sql<{ idempotency_key: string; payload: { runId: number; blockIndex: number; attempt: number } }>`
      select idempotency_key, payload from jobs where queue = ${EXTRACT_QUEUE} order by idempotency_key
    `.execute(handle);
    expect(jobs.rows.map((row) => row.idempotency_key)).toEqual([
      `extract-block:${run.id}:0:${expectedHashes[0]}:1`,
      `extract-block:${run.id}:1:${expectedHashes[1]}:1`,
    ]);
    expect(jobs.rows[0]!.payload).toMatchObject({ runId: run.id, blockIndex: 0, attempt: 1 });

    // Replay returns the same run without new jobs.
    const replay = await service.trigger(f.orgId, f.graphPublicId, {
      documentIds: undefined,
      documentVersionIds: undefined,
      createdBy: f.userId,
    });
    expect(replay[0]!.id).toBe(run.id);
    const jobCount = await sql<{ count: string }>`
      select count(*)::text as count from jobs
      where queue = ${EXTRACT_QUEUE} and payload->>'runId' = ${String(run.id)}
    `.execute(handle);
    expect(Number(jobCount.rows[0]!.count)).toBe(2);
  });

  it("marks model fields unresolved and warns when no profile can be resolved", async () => {
    const handle = db();
    const f = await seed(handle);
    await addPassage(handle, f, 1, "Alice works at Acme", 5);
    const warnings: string[] = [];
    const service = serviceFor(handle, {
      modelProfiles: profileDirectory([], []),
      warn: (message) => warnings.push(message),
    });
    const [run] = await service.trigger(f.orgId, f.graphPublicId, {
      documentIds: undefined,
      documentVersionIds: undefined,
      createdBy: f.userId,
    });
    expect(run!.runSnapshot.model_profile_id).toBeNull();
    for (const field of ["model", "model_version", "provider_id", "provider_name", "provider_type"] as const) {
      expect(run!.runSnapshot[field]).toBe("unresolved");
    }
    expect(warnings.length).toBeGreaterThan(0);

    // No directory injected at all: still no failure, unresolved + warning.
    const other = await seed(handle);
    await addPassage(handle, other, 1, "Alice works at Acme", 5);
    const bareWarnings: string[] = [];
    const bare = serviceFor(handle, { warn: (message) => bareWarnings.push(message) });
    const [bareRun] = await bare.trigger(other.orgId, other.graphPublicId, {
      documentIds: undefined,
      documentVersionIds: undefined,
      createdBy: other.userId,
    });
    expect(bareRun!.runSnapshot.model).toBe("unresolved");
    expect(bareWarnings.length).toBeGreaterThan(0);
  });

  it("validates explicit model profile selection", async () => {
    const handle = db();
    const f = await seed(handle);
    await addPassage(handle, f, 1, "Alice works at Acme", 5);
    const qaProfile: ExtractionModelProfile & { isPrimary?: boolean } = { ...primaryProfile, id: 89, publicId: "mp89", scene: "qa", isPrimary: false };
    const disabled: ExtractionModelProfile & { isPrimary?: boolean } = { ...primaryProfile, id: 90, publicId: "mp90", status: "disabled", isPrimary: false };
    const service = serviceFor(handle, {
      modelProfiles: profileDirectory([primaryProfile, qaProfile, disabled], [provider]),
    });
    const trigger = (modelProfileId: string) =>
      service.trigger(f.orgId, f.graphPublicId, {
        documentIds: undefined,
        documentVersionIds: undefined,
        modelProfileId,
        createdBy: f.userId,
      });
    await expect(trigger("missing")).rejects.toMatchObject({ code: "model_profile_not_found", status: 404 });
    await expect(trigger("mp90")).rejects.toMatchObject({ code: "model_profile_not_found", status: 404 });
    await expect(trigger("mp89")).rejects.toMatchObject({ code: "model_profile_scene_mismatch", status: 400 });
    const [run] = await trigger("mp88");
    expect(run!.modelProfileId).toBe(88);
    expect(run!.runSnapshot.model_profile_id).toBe("mp88");
  });

  it("persists raw model output, parsed candidates and hashes per block", async () => {
    const handle = db();
    const f = await seed(handle);
    await addPassage(handle, f, 1, "Alice works at Acme", 5);
    const raw = JSON.stringify({
      entities: [{ name: "Alice", class: "Person", confidence: 0.9 }, { name: "Ghost", class: "Spirit" }],
      relations: [],
    });
    const calls: unknown[] = [];
    const gateway = { chat: async (input: never) => { calls.push(input); return { content: raw }; } };
    const service = serviceFor(handle, { modelProfiles: profileDirectory([primaryProfile], [provider]) });
    const [run] = await service.trigger(f.orgId, f.graphPublicId, {
      documentIds: undefined,
      documentVersionIds: undefined,
      createdBy: f.userId,
    });
    const runner = runnerFor(handle, gateway);
    const block = run!.blocks[0]!;
    await runner.runBlock(run!.id, 0, { inputHash: block.inputHash, attempt: 1 });

    const repo = new PostgresExtractionRepository(handle);
    const [settled] = await repo.listBlocks(run!.id);
    expect(settled!.status).toBe("succeeded");
    expect(settled!.outputSnapshot!.raw_response).toBe(raw);
    expect(settled!.outputSnapshot!.parsed.candidates).toHaveLength(2);
    expect(settled!.outputSnapshot!.parsed.candidates[0]).toMatchObject({
      target_type: "entity",
      payload_hash: hashPayload("entity", { class: "Person", class_id: f.personClassId, name: "Alice", properties: {} }),
    });
    // Unknown classes stay candidates with validation errors, not failures.
    expect(settled!.outputSnapshot!.parsed.failures).toEqual([]);
    expect(settled!.outputContentHash).toBe(sha256(raw));

    const refreshed = await repo.findRunById(run!.id);
    expect(refreshed!.status).toBe("succeeded");
    expect(refreshed!.blockDone).toBe(1);
    expect(refreshed!.failures).toEqual([]);
    expect(refreshed!.outputSnapshotRef!.storage).toBe("block_rows");
    expect(refreshed!.outputSnapshotRef!.blocks).toEqual([
      { block_index: 0, input_hash: block.inputHash, status: "succeeded", output_content_hash: sha256(raw) },
    ]);
    expect(refreshed!.outputSnapshotRef!.content_hash).toBe(
      canonicalHash(refreshed!.outputSnapshotRef!.blocks),
    );
    expect(await repo.listCandidates(run!.id)).toHaveLength(2);

    // Duplicate delivery of the same block attempt is a no-op.
    await runner.runBlock(run!.id, 0, { inputHash: block.inputHash, attempt: 1 });
    expect(calls).toHaveLength(1);
    expect(await repo.listCandidates(run!.id)).toHaveLength(2);
  });

  it("skips blocks over the input budget and keeps produced candidates", async () => {
    const handle = db();
    const f = await seed(handle);
    await addPassage(handle, f, 1, "0123456789", 3000);
    await addPassage(handle, f, 2, "0123456789", 3000);
    await addPassage(handle, f, 3, "0123456789", 3000);
    const gateway = { chat: async () => ({ content: validOutput }) };
    const service = serviceFor(handle);
    const [run] = await service.trigger(f.orgId, f.graphPublicId, {
      documentIds: undefined,
      documentVersionIds: undefined,
      maxInputChars: 15,
      createdBy: f.userId,
    });
    expect(run!.status).toBe("queued");
    expect(run!.blocks.map((b) => b.status)).toEqual(["queued", "skipped_budget", "skipped_budget"]);
    const jobs = await sql<{ count: string }>`
      select count(*)::text as count from jobs
      where queue = ${EXTRACT_QUEUE} and payload->>'runId' = ${String(run!.id)}
    `.execute(handle);
    expect(Number(jobs.rows[0]!.count)).toBe(1);

    const runner = runnerFor(handle, gateway);
    await runner.runBlock(run!.id, 0, { inputHash: run!.blocks[0]!.inputHash, attempt: 1 });
    const repo = new PostgresExtractionRepository(handle);
    const refreshed = await repo.findRunById(run!.id);
    expect(refreshed!.status).toBe("budget_exceeded");
    expect(refreshed!.error).toBe("input_budget_exceeded");
    expect(refreshed!.blockDone).toBe(1);
    expect(await repo.listCandidates(run!.id)).toHaveLength(1);
    expect(refreshed!.blocks.map((b) => b.status)).toEqual(["succeeded", "skipped_budget", "skipped_budget"]);

    // Every block over budget: run is budget_exceeded immediately, no jobs.
    const other = await seed(handle);
    await addPassage(handle, other, 1, "0123456789", 3000);
    const [allSkipped] = await service.trigger(other.orgId, other.graphPublicId, {
      documentIds: undefined,
      documentVersionIds: undefined,
      maxInputChars: 5,
      createdBy: other.userId,
    });
    expect(allSkipped!.status).toBe("budget_exceeded");
    expect(allSkipped!.error).toBe("input_budget_exceeded");
    expect(allSkipped!.blocks.map((b) => b.status)).toEqual(["skipped_budget"]);
    const otherJobs = await sql<{ count: string }>`
      select count(*)::text as count from jobs where queue = ${EXTRACT_QUEUE} and payload->>'runId' = ${String(allSkipped!.id)}
    `.execute(handle);
    expect(Number(otherJobs.rows[0]!.count)).toBe(0);
  });

  it("retries only failed and skipped blocks without duplicating candidates", async () => {
    const handle = db();
    const f = await seed(handle);
    const p1 = await addPassage(handle, f, 1, "Alice works at Acme", 3000);
    await addPassage(handle, f, 2, "Bob works at Acme", 3000);
    let failFirst = true;
    const calls: Array<{ blockIndex?: number }> = [];
    const gateway = {
      chat: async (input: { messages: Array<{ content: string }> }) => {
        const isFirst = input.messages[1]!.content.includes(`[passage:${p1.publicId}]`);
        calls.push({});
        if (isFirst && failFirst) {
          throw new Error("upstream 500 Authorization: Bearer super-secret-token");
        }
        return { content: validOutput };
      },
    };
    const service = serviceFor(handle);
    const [run] = await service.trigger(f.orgId, f.graphPublicId, {
      documentIds: undefined,
      documentVersionIds: undefined,
      createdBy: f.userId,
    });
    const runner = runnerFor(handle, gateway as never);
    await runner.runBlock(run!.id, 0, { inputHash: run!.blocks[0]!.inputHash, attempt: 1 });
    await runner.runBlock(run!.id, 1, { inputHash: run!.blocks[1]!.inputHash, attempt: 1 });

    const repo = new PostgresExtractionRepository(handle);
    const failedRun = await repo.findRunById(run!.id);
    expect(failedRun!.status).toBe("failed");
    expect(failedRun!.error).toBe("some blocks failed");
    expect(failedRun!.failedBlocks).toEqual([0]);
    const failedBlock = failedRun!.blocks[0]!;
    expect(failedBlock.status).toBe("failed");
    expect(failedBlock.error).toContain("[REDACTED]");
    expect(failedBlock.error).not.toContain("super-secret-token");
    expect(failedBlock.outputSnapshot!.error).not.toContain("super-secret-token");
    const candidatesBefore = await repo.listCandidates(run!.id);
    expect(candidatesBefore).toHaveLength(1);

    const retried = await service.retry(f.orgId, run!.publicId);
    expect(retried.status).toBe("queued");
    expect(retried.retryCount).toBe(1);
    expect(retried.blocks.map((b) => [b.blockIndex, b.status, b.attempt])).toEqual([
      [0, "queued", 2],
      [1, "succeeded", 1],
    ]);
    expect(retried.blocks[0]!.error).toBe("");
    expect(retried.blocks[0]!.outputSnapshot).toBeNull();
    expect(retried.blocks[0]!.outputContentHash).toBeNull();
    expect(retried.runSnapshot).toEqual(run!.runSnapshot);
    const retryJobs = await sql<{ idempotency_key: string }>`
      select idempotency_key from jobs where queue = ${EXTRACT_QUEUE} and idempotency_key like ${`extract-block:${run!.id}:%:2`}
    `.execute(handle);
    expect(retryJobs.rows.map((row) => row.idempotency_key)).toEqual([
      `extract-block:${run!.id}:0:${run!.blocks[0]!.inputHash}:2`,
    ]);

    // Stale attempt delivery is skipped; the new attempt succeeds.
    const callsBefore = calls.length;
    await runner.runBlock(run!.id, 0, { inputHash: run!.blocks[0]!.inputHash, attempt: 1 });
    expect(calls.length).toBe(callsBefore);
    failFirst = false;
    await runner.runBlock(run!.id, 0, { inputHash: run!.blocks[0]!.inputHash, attempt: 2 });
    const done = await repo.findRunById(run!.id);
    expect(done!.status).toBe("succeeded");
    expect(done!.retryCount).toBe(1);
    const candidatesAfter = await repo.listCandidates(run!.id);
    // Block 1's candidate is not duplicated; block 0 adds the same payload once.
    expect(candidatesAfter.filter((c) => "name" in c.payload && c.payload.name === "Alice").length).toBe(1);
    expect(done!.blocks.map((b) => b.status)).toEqual(["succeeded", "succeeded"]);
  });

  it("rejects retry for non-retryable states and unknown runs", async () => {
    const handle = db();
    const f = await seed(handle);
    await addPassage(handle, f, 1, "Alice works at Acme", 5);
    const service = serviceFor(handle);
    const [run] = await service.trigger(f.orgId, f.graphPublicId, {
      documentIds: undefined,
      documentVersionIds: undefined,
      createdBy: f.userId,
    });
    await expect(service.retry(f.orgId, run!.publicId)).rejects.toMatchObject({
      code: "extraction_run_not_retryable",
      status: 409,
    });
    await expect(service.retry(f.orgId, "missing")).rejects.toMatchObject({ code: "not_found", status: 404 });

    const repo = new PostgresExtractionRepository(handle);
    const block = run!.blocks[0]!;
    await repo.claimBlock({ runId: run!.id, blockIndex: 0, inputHash: block.inputHash, attempt: 1 });
    // Running runs are not retryable either.
    await expect(service.retry(f.orgId, run!.publicId)).rejects.toMatchObject({ status: 409 });

    await repo.settleBlock({
      runId: run!.id,
      blockIndex: 0,
      inputHash: block.inputHash,
      attempt: 1,
      status: "succeeded",
      outputSnapshot: {
        schema_version: 1,
        raw_response: validOutput,
        parsed: { candidates: [], failures: [] },
        failures: [],
      },
      outputContentHash: "f".repeat(64),
    });
    await expect(service.retry(f.orgId, run!.publicId)).rejects.toMatchObject({ status: 409 });
  });

  it("selects specific document versions and validates trigger input at the route", async () => {
    const handle = db();
    const f = await seed(handle);
    await addPassage(handle, f, 1, "Alice works at Acme", 5);
    // A newer current version without passages; the old version stays selectable.
    const newVersionPublicId = id();
    await sql`
      insert into document_versions (public_id, org_id, namespace_id, document_id, version_no, content_hash, storage_uri, parse_status, status)
      values (${newVersionPublicId}, ${f.orgId}, ${f.namespaceId}, ${f.documentId}, 2, ${"b".repeat(64)}, 's3://x', 'parsed', 'active')
    `.execute(handle);
    const newVersionId = Number(
      (await sql<{ id: string }>`select id from document_versions where public_id = ${newVersionPublicId}`.execute(handle)).rows[0]!.id,
    );
    await sql`update documents set current_version_id = ${newVersionId} where id = ${f.documentId}`.execute(handle);

    const service = serviceFor(handle);
    const [run] = await service.trigger(f.orgId, f.graphPublicId, {
      documentIds: undefined,
      documentVersionIds: [f.versionPublicId],
      createdBy: f.userId,
    });
    expect(run!.documentVersionId).toBe(f.versionId);
    expect(run!.runSnapshot.document_version_id).toBe(f.versionPublicId);

    const app = createServer({
      service: "extraction-snapshot-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    registerExtractionRoutes(app, {
      service,
      candidates: new CandidateService(new PostgresExtractionRepository(handle)),
      directory: createGraphDirectory(handle),
      authenticator: {
        authenticate: async () => undefined,
        principalOf: () => ({ orgId: f.orgId, userId: f.userId, kind: "user" as const }),
      },
      authorizer: { require: async () => undefined },
      gate: allowAllPluginGate,
    });
    const post = (payload: object) =>
      app.inject({ method: "POST", url: `/v3/graphs/${f.graphPublicId}/extractions`, payload });
    expect((await post({ document_ids: [f.documentPublicId], document_version_ids: [f.versionPublicId] })).statusCode).toBe(400);
    expect((await post({ prompt_version: "v2" })).statusCode).toBe(400);
    expect((await post({ max_input_chars: 0 })).statusCode).toBe(400);
    expect((await post({ max_input_chars: 2000001 })).statusCode).toBe(400);
    expect((await post({ document_ids: [] })).statusCode).toBe(400);

    const retryQueued = await app.inject({ method: "POST", url: `/v3/extractions/${run!.publicId}/retry` });
    expect(retryQueued.statusCode).toBe(409);
    expect(retryQueued.json()).toMatchObject({ code: "extraction_run_not_retryable" });
    const retryUnknown = await app.inject({ method: "POST", url: "/v3/extractions/missing/retry" });
    expect(retryUnknown.statusCode).toBe(404);

    const detail = await app.inject({ method: "GET", url: `/v3/extractions/${run!.publicId}` });
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toMatchObject({
      public_id: run!.publicId,
      document_id: f.documentPublicId,
      document_version_id: f.versionPublicId,
      document_title: "Snapshot Doc",
      prompt_version: "v1",
      max_input_chars: 200000,
      retry_count: 0,
      blocks: [{ block_index: 0, passage_count: 1, status: "queued", attempt: 1 }],
    });
    expect(detail.json().run_snapshot.schema_version).toBe(1);
    await app.close();
  });

  it("createRun replays on the NULLS NOT DISTINCT unique index", async () => {
    const handle = db();
    const f = await seed(handle);
    const repo = new PostgresExtractionRepository(handle);
    const input = {
      orgId: f.orgId,
      namespaceId: f.namespaceId,
      graphId: f.graphId,
      documentId: f.documentId,
      documentVersionId: f.versionId,
      pipelineVersion: "v1",
      promptVersion: "v1",
      createdBy: f.userId,
    };
    const first = await repo.createRun(input);
    expect(first.created).toBe(true);
    const replay = await repo.createRun(input);
    expect(replay.created).toBe(false);
    expect(replay.run.id).toBe(first.run.id);
    const withProfile = await repo.createRun({ ...input, modelProfileId: 999999 });
    expect(withProfile.created).toBe(true);
    expect(withProfile.run.id).not.toBe(first.run.id);
  });
});
