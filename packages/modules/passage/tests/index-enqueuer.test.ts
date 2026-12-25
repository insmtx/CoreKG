import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ConsumerRegistry, createDb, destroyDb, runMigrations, type Db } from "@corekg/framework";
import { createPassageIndexEnqueuer } from "../src/application/index-enqueuer.js";
import { registerPassageConsumers } from "../src/application/consumers.js";
import { CHUNKER_VERSION } from "../src/domain/passage.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `passage_enqueue_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");

describe.skipIf(!url)("passage index enqueuer", () => {
  let db: Db;

  beforeAll(async () => {
    const admin = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);
    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema},public`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const admin = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  it("submits one index job per version", async () => {
    const enqueuer = createPassageIndexEnqueuer(db);
    expect(await enqueuer.submit(42)).toEqual({ created: true });
    expect(await enqueuer.submit(42)).toEqual({ created: false });

    const rows = await sql<{ queue: string; job_type: string; payload: unknown; count: string }>`
      select queue, job_type, payload, count(*) over () as count
      from jobs where idempotency_key = ${`index:42:${CHUNKER_VERSION}`}
    `.execute(db);
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]!.queue).toBe("index");
    expect(rows.rows[0]!.job_type).toBe("document.index");
    expect(rows.rows[0]!.payload).toEqual({ versionId: 42 });
  });

  it("enqueues parsed text and Excel versions", async () => {
    const enqueuer = createPassageIndexEnqueuer(db);
    const registry = new ConsumerRegistry();
    const invalidated: number[] = [];
    registerPassageConsumers(registry, {
      enqueuer,
      service: {
        invalidateDocument: async ({ documentId }: { documentId: number }) => {
          invalidated.push(documentId);
          return 0;
        },
      } as unknown as import("../src/application/passage-service.js").PassageService,
    });
    const handler = registry.consumersFor("document.parsed")[0]!.handler;

    await handler(event("text", 55));
    await handler(event("excel", 56));

    const ids = await sql<{ payload: { versionId: number } }>`
      select payload from jobs where job_type = 'document.index' order by id
    `.execute(db);
    expect(ids.rows.map((row) => row.payload.versionId)).toEqual([42, 55, 56]);

    const deleted = registry.consumersFor("document.deleted")[0]!.handler;
    await deleted({ ...event("text", 0), event_type: "document.deleted", payload: { document_id: "77" } });
    expect(invalidated).toEqual([77]);
  });
});

function event(kind: "text" | "excel", versionId: number) {
  return {
    event_id: randomBytes(8).toString("hex"),
    event_type: "document.parsed" as const,
    event_version: 1,
    aggregate_type: "document",
    aggregate_id: "1",
    aggregate_version: 1,
    org_id: "1",
    namespace_id: "1",
    occurred_at: new Date().toISOString(),
    trace_id: randomBytes(8).toString("hex"),
    payload: {
      kind,
      document_id: "1",
      version_id: String(versionId),
      ...(kind === "text" ? { ir_version: "1.0", block_count: 1 } : { sheets: [] }),
    },
  };
}
