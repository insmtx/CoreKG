import { z } from "zod";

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
  document_title: string;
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

export const excelAskSchema = z.object({
  namespace_id: z.string().min(1),
  sheet_ids: z.array(z.string().min(1)).min(1).max(20),
  question: z.string().trim().min(1).max(2000),
});

export type ExcelAskRequest = z.infer<typeof excelAskSchema>;

export interface ExcelAskResponse {
  answer: string;
  sql: string;
  columns: string[];
  rows: string[][];
  sheets: Array<{ id: string; name: string }>;
}
