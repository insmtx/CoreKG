import { describe, expect, it } from "vitest";
import { PostgresQueryCompiler, createQueryId } from "kysely";
import type { Db } from "@corekg/framework";
import {
  PostgresAuditRepository,
  buildAuditListWhere,
} from "../src/infrastructure/postgres-audit.repository.js";
import type { AuditLogQuery } from "../src/domain/audit-log.js";

interface Compiled {
  sql: string;
  parameters: readonly unknown[];
}

function compile(builder: ReturnType<typeof buildAuditListWhere>): Compiled {
  const compiled = new PostgresQueryCompiler().compileQuery(builder.toOperationNode(), createQueryId());
  return { sql: compiled.sql, parameters: compiled.parameters };
}

function fakeDb(rows: unknown[]): { db: Db; queries: Compiled[] } {
  const queries: Compiled[] = [];
  const executor = {
    transformQuery: (node: unknown) => node,
    compileQuery: (node: Parameters<PostgresQueryCompiler["compileQuery"]>[0]) =>
      new PostgresQueryCompiler().compileQuery(node, createQueryId()),
    executeQuery: async (compiled: Compiled) => {
      queries.push(compiled);
      return { rows, numAffectedRows: 0n };
    },
  };
  return {
    db: { getExecutor: () => executor } as unknown as Db,
    queries,
  };
}

const baseQuery: AuditLogQuery = { orgId: 7, limit: 50 };

describe("audit list SQL", () => {
  it("always scopes by org and adds every optional filter", () => {
    expect(compile(buildAuditListWhere(baseQuery))).toEqual({
      sql: "org_id = $1",
      parameters: [7],
    });

    const from = new Date("2026-12-01T00:00:00.000Z");
    const to = new Date("2026-12-18T00:00:00.000Z");
    const compiled = compile(
      buildAuditListWhere({
        orgId: 7,
        resourceType: "document",
        resourceId: 9,
        actorId: 5,
        deptId: 4,
        action: "document.delete",
        namespaceId: 3,
        from,
        to,
        cursor: { id: 99, createdAt: "2026-12-18 01:00:00.123456+00" },
        limit: 50,
      }),
    );

    expect(compiled.sql).toContain("org_id = $1");
    expect(compiled.sql).toContain("resource_type = $2");
    expect(compiled.sql).toContain("resource_id = $3");
    expect(compiled.sql).toContain("actor_id = $4");
    expect(compiled.sql).toContain("dept_id = $5");
    expect(compiled.sql).toContain("action = $6");
    expect(compiled.sql).toContain("namespace_id = $7");
    expect(compiled.sql).toContain("created_at >= $8");
    expect(compiled.sql).toContain("created_at <= $9");
    expect(compiled.sql).toContain("(created_at, id) < ($10::timestamptz, $11)");
    expect(compiled.parameters).toEqual([
      7,
      "document",
      9,
      5,
      4,
      "document.delete",
      3,
      from,
      to,
      "2026-12-18 01:00:00.123456+00",
      99,
    ]);
  });
});

describe("PostgresAuditRepository", () => {
  it("lists newest-first with a limit and maps database rows", async () => {
    const { db, queries } = fakeDb([
      {
        id: "11",
        org_id: "7",
        dept_id: "4",
        namespace_id: "3",
        actor_id: "5",
        action: "document.delete",
        resource_type: "document",
        resource_id: "9",
        before: { status: "active" },
        after: { status: "deleted" },
        decision: null,
        trace_id: "trace-1",
        created_at: new Date("2026-12-18T01:00:00.123Z"),
        created_at_text: "2026-12-18 01:00:00.123456+00",
      },
    ]);
    const repository = new PostgresAuditRepository(db);

    const items = await repository.list({ ...baseQuery, limit: 20 });

    expect(queries[0]?.sql).toContain("from audit_logs");
    expect(queries[0]?.sql).toContain("order by created_at desc, id desc");
    expect(queries[0]?.parameters).toEqual([7, 20]);
    expect(items).toEqual([
      {
        id: 11,
        orgId: 7,
        deptId: 4,
        namespaceId: 3,
        actorId: 5,
        action: "document.delete",
        resourceType: "document",
        resourceId: 9,
        before: { status: "active" },
        after: { status: "deleted" },
        decision: null,
        traceId: "trace-1",
        createdAt: new Date("2026-12-18T01:00:00.123Z"),
        createdAtCursor: "2026-12-18 01:00:00.123456+00",
      },
    ]);
  });

  it("looks up a single row with both org and id predicates", async () => {
    const { db, queries } = fakeDb([]);
    const repository = new PostgresAuditRepository(db);

    expect(await repository.findById(7, 42)).toBeUndefined();
    expect(queries[0]?.sql).toContain("org_id = $1 and id = $2");
    expect(queries[0]?.parameters).toEqual([7, 42]);
  });
});
