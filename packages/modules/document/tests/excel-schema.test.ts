import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, destroyDb, runMigrations, type Db } from "@corekg/framework";
import { PostgresExcelRepository } from "../src/infrastructure/postgres-excel.repository.js";
import {
  buildExcelColumns,
  excelDataTableName,
  isExcelDataTableName,
  readOnlySelectError,
  type ExcelSheetInput,
} from "../src/domain/excel.js";
import type { ExcelVersionRef } from "../src/application/ports.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `excel_test_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");
const pid = (): string => randomBytes(6).toString("hex");

describe("excel domain rules", () => {
  it("only accepts generated data table names", () => {
    expect(excelDataTableName(7)).toBe("excel_data_7");
    expect(isExcelDataTableName("excel_data_7")).toBe(true);
    expect(isExcelDataTableName("excel_data_0")).toBe(false);
    expect(isExcelDataTableName("excel_data_7; drop table documents")).toBe(false);
    expect(() => excelDataTableName(0)).toThrow(/invalid_excel_sheet_id/);
  });

  it("allows one select over allowlisted tables only", () => {
    const allowed = ["excel_data_1"];
    expect(readOnlySelectError("select c1 from excel_data_1", allowed)).toBeUndefined();
    expect(readOnlySelectError("select * from documents", allowed)).toBe(
      "table_not_allowed",
    );
    expect(readOnlySelectError("delete from excel_data_1", allowed)).toBe(
      "select_only",
    );
    expect(readOnlySelectError("select 1; select 2", allowed)).toBe(
      "single_statement_only",
    );
    expect(readOnlySelectError("select 1 -- comment", allowed)).toBe(
      "comments_not_allowed",
    );
    expect(
      readOnlySelectError(
        "with t as (select * from excel_data_1) select * from t",
        allowed,
      ),
    ).toBeUndefined();
  });
});

describe.skipIf(!url)("excel sheet schema", () => {
  let db: Db;
  let repository: PostgresExcelRepository;
  let version: ExcelVersionRef;

  beforeAll(async () => {
    const root = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(root);
    await destroyDb(root);

    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));

    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${pid()}, 'Acme') returning id
    `.execute(db);
    const orgId = Number(org.rows[0]!.id);
    const workspace = await sql<{ id: string }>`
      insert into knowledge_workspaces (public_id, org_id, name)
      values (${pid()}, ${orgId}, 'Main') returning id
    `.execute(db);
    const space = await sql<{ id: string }>`
      insert into knowledge_spaces (public_id, org_id, workspace_id, name)
      values (${pid()}, ${orgId}, ${Number(workspace.rows[0]!.id)}, 'Team') returning id
    `.execute(db);
    const spaceId = Number(space.rows[0]!.id);
    const document = await sql<{ id: string }>`
      insert into documents (public_id, org_id, space_id, title, mime_type)
      values (${pid()}, ${orgId}, ${spaceId}, 'book.xlsx',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      returning id
    `.execute(db);
    const documentId = Number(document.rows[0]!.id);
    const documentVersion = await sql<{ id: string }>`
      insert into document_versions (
        public_id, org_id, space_id, document_id, version_no, content_hash,
        size, mime_type, storage_uri, content_kind
      ) values (${pid()}, ${orgId}, ${spaceId}, ${documentId}, 1, ${pid()},
        10, 'text/csv', 'local://book.csv', 'excel')
      returning id
    `.execute(db);
    version = {
      documentId,
      documentVersionId: Number(documentVersion.rows[0]!.id),
      orgId,
      spaceId,
    };
    repository = new PostgresExcelRepository(db);
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const root = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(root);
    await destroyDb(root);
  });

  const sheet = (rows: Array<Array<string | null>>): ExcelSheetInput => ({
    index: 0,
    name: "Sheet1",
    headerRow: 1,
    columns: buildExcelColumns(["name", "age"]),
    rows,
  });

  const importSheets = (sheets: ExcelSheetInput[]) =>
    db.transaction().execute((trx) => repository.importSheets(trx, version, sheets));

  it("imports a sheet into a generated table and reads it back", async () => {
    const [created] = await importSheets([sheet([["alice", "30"], ["bob", "41"]])]);
    expect(created).toBeDefined();
    expect(created!.dataTable).toMatch(/^excel_data_[0-9]+$/);
    expect(created!.columns.map((column) => column.name)).toEqual(["c1", "c2"]);

    const sheets = await repository.listSheets(version.documentId);
    expect(sheets).toHaveLength(1);
    expect(sheets[0]!.totalRows).toBe(2);
    await expect(repository.readRows(created!, 0, 10)).resolves.toEqual({
      columns: created!.columns,
      rows: [
        ["alice", "30"],
        ["bob", "41"],
      ],
    });
  });

  it("re-imports idempotently by dropping old data tables", async () => {
    const [created] = await importSheets([sheet([["carol", "22"]])]);
    const tables = await sql<{ table_name: string }>`
      select table_name from information_schema.tables
      where table_schema = current_schema() and table_name like 'excel_data_%'
    `.execute(db);
    expect(tables.rows).toHaveLength(1);
    expect(tables.rows[0]!.table_name).toBe(created!.dataTable);
    await expect(repository.readRows(created!, 0, 10)).resolves.toMatchObject({
      rows: [["carol", "22"]],
    });
  });

  it("enforces unique sheet position and active name", async () => {
    const [created] = await importSheets([sheet([["dave", "1"]])]);
    await expect(
      sql`
        insert into excel_sheets (
          public_id, org_id, space_id, document_id, document_version_id,
          sheet_index, sheet_name, columns, data_table
        ) values (${pid()}, ${version.orgId}, ${version.spaceId}, ${version.documentId},
          ${version.documentVersionId}, ${created!.sheetIndex}, 'Other',
          '[]'::jsonb, ${created!.dataTable})
      `.execute(db),
    ).rejects.toMatchObject({ code: "23505" });
  });

  it("caps reads at 200 rows and runs the select in a read-only transaction", async () => {
    const rows = Array.from({ length: 250 }, (_, index) => [`row${index}`, String(index)]);
    const [created] = await importSheets([sheet(rows)]);
    const result = await repository.runSelect(
      `select c1, c2 from ${created!.dataTable} order by row_no`,
      [created!.dataTable],
    );
    expect(result.columns).toEqual(["c1", "c2"]);
    expect(result.rows).toHaveLength(200);
    await expect(
      repository.runSelect(`select * from documents`, [created!.dataTable]),
    ).rejects.toMatchObject({ message: "table_not_allowed" });
    await expect(
      repository.runSelect(
        `delete from ${created!.dataTable}`,
        [created!.dataTable],
      ),
    ).rejects.toMatchObject({ message: "select_only" });
    expect(repository.sheetDdl([created!])[0]).toContain(
      `create table ${created!.dataTable}`,
    );
  });
});
