import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { sql } from "kysely";
import { EntityService } from "../src/application/entity-service.js";
import { OntologyResolver } from "../src/application/ontology-resolver.js";
import { OntologyService } from "../src/application/ontology-service.js";
import { PostgresEntityRepository, PostgresEntityTransactions } from "../src/infrastructure/postgres-entity.repository.js";
import { PostgresGraphRepository } from "../src/infrastructure/postgres-graph.repository.js";
import { PostgresOntologyRepository } from "../src/infrastructure/postgres-ontology.repository.js";
import { PostgresOntologyResolutionStore } from "../src/infrastructure/postgres-ontology-resolver.js";
import { spaceReader } from "./support/acl.js";
import { describeDb, useTestDb } from "./support/db.js";
import { createBoundGraph } from "./support/fixtures.js";

const BORN = "2026-01-15T08:30:00.000Z";

/**
 * Runs the v3.6_0006 fact backfill statement verbatim against legacy rows.
 * A fresh schema per file keeps the backfill's version-1 insert conflict-free.
 */
describeDb("revision backfill (real PG)", () => {
  const getDb = useTestDb();

  it("backfills facts with and without a fact_values row", async () => {
    const db = getDb();
    const f = await createBoundGraph(db);
    const { authority } = await spaceReader(db, f);
    const ontology = new OntologyService(
      new PostgresOntologyRepository(db),
      new OntologyResolver(new PostgresOntologyResolutionStore(db)),
      new PostgresGraphRepository(db),
    );
    const entityRepository = new PostgresEntityRepository(db);
    const entities = new EntityService(entityRepository, ontology, authority, new PostgresEntityTransactions(db));
    const alice = await entities.create({
      orgId: f.orgId, namespaceId: f.namespaceId, class: "Person", name: "Alice",
      properties: { name: "Alice" }, createdBy: f.userId, status: "published",
    });

    const typed = await sql<{ id: string }>`
      insert into facts (public_id, org_id, namespace_id, subject_id, predicate, object_type, object_value, valid_from, created_by, status)
      values ('backfill0001', ${f.orgId}, ${f.namespaceId}, ${alice.id}, 'birthday', 'time', ${BORN}, ${new Date("2026-01-01T00:00:00Z")}, ${f.userId}, 'published')
      returning id
    `.execute(db);
    const typedId = Number(typed.rows[0]!.id);
    await sql`
      insert into fact_values (fact_id, value_type, time_value) values (${typedId}, 'time', ${new Date(BORN)})
    `.execute(db);
    const bare = await sql<{ id: string }>`
      insert into facts (public_id, org_id, namespace_id, subject_id, predicate, object_type, object_value, valid_from, created_by, status)
      values ('backfill0002', ${f.orgId}, ${f.namespaceId}, ${alice.id}, 'description', 'string', 'legacy text', ${new Date("2026-01-01T00:00:00Z")}, ${f.userId}, 'deprecated')
      returning id
    `.execute(db);
    const bareId = Number(bare.rows[0]!.id);

    const migration = readFileSync(
      new URL("../../../../database/migrations/v3.6_0006__create_fact_event_revisions.sql", import.meta.url),
      "utf8",
    );
    // Split on statement-terminating semicolons only; comments contain ";".
    const backfill = migration.split(/;\r?\n/).find((statement) => statement.includes("INSERT INTO fact_revisions"));
    expect(backfill).toBeDefined();
    await sql.raw(backfill!).execute(db);

    const rows = await sql<{ fact_id: string; version: number; change_kind: string; superseded_at: Date | null; value: { type: string; value: unknown } }>`
      select fact_id, version, change_kind, superseded_at, value from fact_revisions
    `.execute(db);
    expect(rows.rows).toHaveLength(2);
    const byFact = new Map(rows.rows.map((row) => [Number(row.fact_id), row]));
    // Typed row keeps the fact_values projection (time as an ISO string).
    const typedRow = byFact.get(typedId)!;
    expect(typedRow.version).toBe(1);
    expect(typedRow.change_kind).toBe("publish");
    expect(typedRow.superseded_at).toBeNull();
    expect(typedRow.value.type).toBe("time");
    expect(new Date(typedRow.value.value as string).toISOString()).toBe(BORN);
    // Legacy row without fact_values falls back to the canonical text.
    const bareRow = byFact.get(bareId)!;
    expect(bareRow.change_kind).toBe("deprecate");
    expect(bareRow.value).toEqual({ type: "string", value: "legacy text" });
  });
});
