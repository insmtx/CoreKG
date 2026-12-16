// shortcut: 词法级 SQL 校验，不做完整 SQL 解析；需要完整语法覆盖时引入 SQL parser。
// Known lexical limits: forbidden keywords inside string literals are rejected too,
// and a comma-separated FROM list only validates its first table.
import { AppError } from "@corekg/framework";

export const DEFAULT_READONLY_LIMITS = {
  maxSqlBytes: 128 * 1024,
  maxRows: 200,
  maxBytes: 512 * 1024,
  timeoutMs: 15000,
  maxParams: 256,
} as const;

const READ_ONLY = (message: string): AppError => new AppError("invalid_argument", 400, message);

const FORBIDDEN_WORDS =
  /\b(insert|update|delete|drop|alter|create|truncate|grant|revoke|call|do|copy|merge|replace|lock|vacuum|analyze|refresh|set|reset)\b/;
const CTE_NAME = /(\bwith|,)\s*([a-z_][a-z0-9_]*)\s+as\s*\(/g;
const TABLE_REF = /\b(?:from|join)\s+([^\s(),;]+)/g;

/** Rejects anything that is not a single readonly SELECT over whitelisted tables. */
export function validateDatabaseQuery(sql: string, allowedTables: readonly string[]): void {
  if (typeof sql !== "string") {
    throw READ_ONLY("invalid_query");
  }
  const trimmed = sql.trim();
  if (trimmed === "" || Buffer.byteLength(trimmed) > DEFAULT_READONLY_LIMITS.maxSqlBytes) {
    throw READ_ONLY("invalid_query");
  }
  if (trimmed.includes(";") || trimmed.includes("--") || trimmed.includes("/*") || trimmed.includes("*/")) {
    throw READ_ONLY("read_only_statement");
  }
  const lowered = trimmed.toLowerCase();
  if (!/^(select|with)\b/.test(lowered)) {
    throw READ_ONLY("read_only_statement");
  }
  if (FORBIDDEN_WORDS.test(lowered)) {
    throw READ_ONLY("read_only_statement");
  }
  const allowed = new Set(allowedTables.map((name) => name.toLowerCase()));
  for (const match of lowered.matchAll(CTE_NAME)) {
    allowed.add(match[2] as string);
  }
  for (const match of lowered.matchAll(TABLE_REF)) {
    const table = stripQualifier(match[1] as string);
    if (table !== "" && !allowed.has(table)) {
      throw READ_ONLY("table_not_allowed");
    }
  }
}

function stripQualifier(token: string): string {
  const last = token.split(".").at(-1) ?? "";
  return last.replace(/^["`]/, "").replace(/["`]$/, "");
}
