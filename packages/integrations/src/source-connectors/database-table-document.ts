/** Bounded table-to-Markdown rendering shared by database table sync. */

export const MAX_TABLE_SYNC_ROWS = 1000;
export const MAX_TABLE_SYNC_BYTES = 2 * 1024 * 1024;

export interface TableDocumentColumn {
  name: string;
  dataType: string;
  nullable: boolean;
  primaryKey: boolean;
}

export interface TableDocumentInput {
  table: string;
  columns: readonly TableDocumentColumn[];
  rows: readonly (readonly string[])[];
  truncated: boolean;
}

/** Deterministic Markdown: schema header first, then one table block of rows. */
export function renderTableDocument(input: TableDocumentInput): string {
  const lines = [
    `# ${inlineText(input.table)}`,
    "",
    "## Schema",
    "",
    "| Column | Type | Nullable | Primary Key |",
    "| --- | --- | --- | --- |",
    ...input.columns.map(
      (column) =>
        `| ${cellText(column.name)} | ${cellText(column.dataType)} | ${
          column.nullable ? "true" : "false"
        } | ${column.primaryKey ? "true" : "false"} |`,
    ),
    "",
    "## Rows",
    "",
    `| ${input.columns.map((column) => cellText(column.name)).join(" | ")} |`,
    `| ${input.columns.map(() => "---").join(" | ")} |`,
    ...input.rows.map((row) => `| ${row.map(cellText).join(" | ")} |`),
  ];
  if (input.rows.length === 0) {
    lines.push("", "No rows.");
  }
  if (input.truncated) {
    lines.push("", "Truncated: row or size limit reached.");
  }
  return `${lines.join("\n")}\n`;
}

function inlineText(value: string): string {
  return value.replaceAll(/\s+/g, " ").trim() || "table";
}

function cellText(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("|", "\\|")
    .replaceAll(/\r?\n/g, " ");
}
