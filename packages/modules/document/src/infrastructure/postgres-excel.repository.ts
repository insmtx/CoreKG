import { sql } from "kysely";
import { AppError, createId, type Db } from "@corekg/framework";
import type { ExcelTableRepository, ExcelVersionRef, Trx } from "../application/ports.js";
import {
  buildExcelColumns,
  excelDataTableName,
  isExcelDataTableName,
  readOnlySelectError,
  type ExcelColumn,
  type ExcelSheet,
  type ExcelSheetInput,
} from "../domain/excel.js";

interface SheetRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  document_id: string;
  document_version_id: string;
  sheet_index: number;
  sheet_name: string;
  header_row: number;
  total_rows: string;
  total_columns: number;
  columns: ExcelColumn[];
  data_table: string;
  status: ExcelSheet["status"];
}

const sheetOf = (row: SheetRow): ExcelSheet => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id),
  documentId: Number(row.document_id),
  documentVersionId: Number(row.document_version_id),
  sheetIndex: row.sheet_index,
  sheetName: row.sheet_name,
  headerRow: row.header_row,
  totalRows: Number(row.total_rows),
  totalColumns: row.total_columns,
  columns: row.columns,
  dataTable: row.data_table,
  status: row.status,
});

const INSERT_BATCH = 500;

const invalid = (message: string): AppError => new AppError("invalid_argument", 400, message);

function quoted(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

export class PostgresExcelRepository implements ExcelTableRepository {
  constructor(private readonly db: Db) {}

  async importSheets(
    trx: Trx,
    version: ExcelVersionRef,
    sheets: ExcelSheetInput[],
  ): Promise<ExcelSheet[]> {
    const namespaceId = version.namespaceId ?? 0;
    const existing = await sql<SheetRow>`
      select * from excel_sheets where document_version_id = ${version.documentVersionId}
    `.execute(trx);
    for (const row of existing.rows) {
      if (isExcelDataTableName(row.data_table)) {
        await sql.raw(`drop table if exists ${quoted(row.data_table)}`).execute(trx);
      }
    }
    await sql`
      delete from excel_sheets where document_version_id = ${version.documentVersionId}
    `.execute(trx);

    // Only the newest import is readable; old tables are dropped to avoid drift.
    // shortcut: switching back to an older Excel version is not supported until
    // version-scoped re-import exists.
    const previous = await sql<SheetRow>`
      select * from excel_sheets
      where document_id = ${version.documentId} and document_version_id <> ${version.documentVersionId}
        and status = 'active'
    `.execute(trx);
    for (const row of previous.rows) {
      if (isExcelDataTableName(row.data_table)) {
        await sql.raw(`drop table if exists ${quoted(row.data_table)}`).execute(trx);
      }
    }
    await sql`
      update excel_sheets set status = 'invalid', updated_at = now()
      where document_id = ${version.documentId} and document_version_id <> ${version.documentVersionId}
        and status = 'active'
    `.execute(trx);

    const created: ExcelSheet[] = [];
    for (const sheet of sheets) {
      const idRow = await sql<{ id: string }>`
        select nextval(pg_get_serial_sequence('excel_sheets', 'id')) as id
      `.execute(trx);
      const id = Number(idRow.rows[0]!.id);
      const dataTable = excelDataTableName(id);
      const table = quoted(dataTable);
      const columns = sheet.columns.length === 0
        ? buildExcelColumns([""])
        : sheet.columns;
      await sql.raw(this.createTableSql(table, columns)).execute(trx);
      await this.insertRows(trx, table, columns, sheet.rows);

      const inserted = await sql<SheetRow>`
        insert into excel_sheets (
          id, public_id, org_id, namespace_id, document_id, document_version_id,
          sheet_index, sheet_name, header_row, total_rows, total_columns,
          columns, data_table
        ) values (
          ${id}, ${createId()}, ${version.orgId}, ${namespaceId},
          ${version.documentId}, ${version.documentVersionId}, ${sheet.index},
          ${sheet.name}, ${sheet.headerRow}, ${sheet.rows.length}, ${columns.length},
          ${JSON.stringify(columns)}::jsonb, ${dataTable}
        )
        returning *
      `.execute(trx);
      created.push(sheetOf(inserted.rows[0]!));
    }
    return created;
  }

  async listSheets(documentId: number): Promise<ExcelSheet[]> {
    const result = await sql<SheetRow>`
      select * from excel_sheets
      where document_id = ${documentId} and status = 'active'
      order by sheet_index
    `.execute(this.db);
    return result.rows.map(sheetOf);
  }

  async listSheetsByNamespace(
    orgId: number,
    namespaceId: number,
  ): Promise<Array<{ sheet: ExcelSheet; documentPublicId: string; documentTitle: string }>> {
    const result = await sql<SheetRow & { document_public_id: string; document_title: string }>`
      select s.*, d.public_id as document_public_id, d.title as document_title
      from excel_sheets s
      join documents d on d.id = s.document_id
      where s.org_id = ${orgId} and s.namespace_id = ${namespaceId}
        and s.status = 'active' and d.status = 'active'
      order by d.id, s.sheet_index
    `.execute(this.db);
    return result.rows.map((row) => ({
      sheet: sheetOf(row),
      documentPublicId: row.document_public_id,
      documentTitle: row.document_title,
    }));
  }

  async findSheet(orgId: number, publicId: string): Promise<ExcelSheet | undefined> {
    const result = await sql<SheetRow>`
      select * from excel_sheets
      where org_id = ${orgId} and public_id = ${publicId} and status = 'active'
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : sheetOf(result.rows[0]);
  }

  async findSheets(orgId: number, publicIds: string[]): Promise<ExcelSheet[]> {
    if (publicIds.length === 0) {
      return [];
    }
    const result = await sql<SheetRow>`
      select * from excel_sheets
      where org_id = ${orgId} and status = 'active'
        and public_id in (${sql.join(publicIds.map((id) => sql`${id}`), sql`, `)})
      order by sheet_index
    `.execute(this.db);
    return result.rows.map(sheetOf);
  }

  async readRows(
    sheet: ExcelSheet,
    offset: number,
    limit: number,
  ): Promise<{ columns: ExcelColumn[]; rows: string[][] }> {
    if (!Number.isInteger(offset) || offset < 0) {
      throw invalid("invalid_offset");
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      throw invalid("limit_must_be_1_to_200");
    }
    if (!isExcelDataTableName(sheet.dataTable)) {
      throw invalid("invalid_data_table");
    }
    const result = await sql<Record<string, unknown>>`
      select * from ${sql.raw(quoted(sheet.dataTable))}
      order by row_no asc limit ${limit} offset ${offset}
    `.execute(this.db);
    return {
      columns: sheet.columns,
      rows: result.rows.map((row) =>
        sheet.columns.map((column) => textCell(row[column.name])),
      ),
    };
  }

  async runSelect(
    query: string,
    allowedTables: string[],
  ): Promise<{ columns: string[]; rows: string[][] }> {
    const error = readOnlySelectError(query, allowedTables);
    if (error !== undefined) {
      throw invalid(error);
    }
    const wrapped = `select * from (${query.replace(/;+\s*$/, "")}) as excel_result limit 200`;
    return this.db.transaction().execute(async (trx) => {
      await sql`set transaction read only`.execute(trx);
      await sql`set local statement_timeout = '30s'`.execute(trx);
      const result = await sql.raw(wrapped).execute(trx);
      const rows = result.rows as Array<Record<string, unknown>>;
      const columns = rows[0] === undefined ? [] : Object.keys(rows[0]);
      return {
        columns,
        rows: rows.map((row) => columns.map((column) => textCell(row[column]))),
      };
    });
  }

  async purgeDocument(trx: Trx, documentId: number): Promise<void> {
    const rows = await sql<SheetRow>`
      select * from excel_sheets where document_id = ${documentId}
    `.execute(trx);
    for (const row of rows.rows) {
      if (isExcelDataTableName(row.data_table)) {
        await sql.raw(`drop table if exists ${quoted(row.data_table)}`).execute(trx);
      }
    }
    await sql`delete from excel_sheets where document_id = ${documentId}`.execute(trx);
  }

  sheetDdl(sheets: ExcelSheet[]): string[] {
    return sheets.map((sheet) => {
      const columns = sheet.columns.map((column) => `${quoted(column.name)} text`).join(", ");
      return `create table ${sheet.dataTable} (row_no bigint primary key, ${columns});`;
    });
  }

  private createTableSql(table: string, columns: ExcelColumn[]): string {
    const body = columns.map((column) => `${quoted(column.name)} text`).join(", ");
    return `create table ${table} (row_no bigint primary key, ${body})`;
  }

  private async insertRows(
    trx: Trx,
    table: string,
    columns: ExcelColumn[],
    rows: Array<Array<string | null>>,
  ): Promise<void> {
    const names = columns.map((column) => quoted(column.name)).join(", ");
    for (let start = 0; start < rows.length; start += INSERT_BATCH) {
      const batch = rows.slice(start, start + INSERT_BATCH);
      const values = batch.map((row, index) => {
        const cells = columns.map((_, column) => row[column] ?? null);
        return sql`(${start + index + 1}, ${sql.join(
          cells.map((cell) => sql`${cell}`),
          sql`, `,
        )})`;
      });
      await sql`
        insert into ${sql.raw(table)} (row_no, ${sql.raw(names)}) values
        ${sql.join(values, sql`, `)}
      `.execute(trx);
    }
  }
}

function textCell(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}
