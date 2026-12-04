/** Wire shapes for Excel sheet viewing, table QA and database source browsing. */

export interface ExcelColumnResponse {
  /** Header text as written in the sheet (may be empty). */
  source_name: string;
  /** Physical column name used in generated SQL: c1, c2, ... */
  name: string;
  type: string;
}

export interface ExcelSheetResponse {
  id: string;
  document_id: string;
  sheet_index: number;
  name: string;
  header_row: number;
  total_rows: number;
  total_columns: number;
  columns: ExcelColumnResponse[];
}

export interface ExcelSheetListResponse {
  items: ExcelSheetResponse[];
}

export interface ExcelRowsResponse {
  columns: ExcelColumnResponse[];
  rows: string[][];
  offset: number;
  limit: number;
  total: number;
}

export interface ExcelAskRequest {
  space_id: string;
  sheet_ids: string[];
  question: string;
}

export interface ExcelAskResponse {
  answer: string;
  sql: string;
  columns: string[];
  rows: string[][];
  sheets: Array<{ id: string; name: string }>;
}

export interface DbTableResponse {
  name: string;
  primary_key: string;
  columns: string[];
}

export interface DbTableListResponse {
  items: DbTableResponse[];
}

export interface DbRowsResponse {
  columns: string[];
  rows: string[][];
  offset: number;
  limit: number;
}
