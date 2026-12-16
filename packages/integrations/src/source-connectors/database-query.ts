// shortcut: 词法级 SQL 校验，不做完整 SQL 解析；需要完整语法覆盖时引入 SQL parser。
// Remaining lexical limits (fail closed, never bypass the whitelist): `;` and comment
// markers are rejected even inside string literals, and MySQL-style `\'` escapes are not
// recognized, so queries using them are rejected rather than under-scanned.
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
const FROM_JOIN = /\b(?:from|join)\b/g;
const WORD = /[a-z_][a-z0-9_]*/y;
const TABLE_TOKEN =
  /(?:"[^"]*"|`[^`]+`|[a-z_][a-z0-9_]*)(?:\.(?:"[^"]*"|`[^`]+`|[a-z_][a-z0-9_]*))?/y;
/** Words that can never be a table alias, so scanning the FROM list stops there. */
const NON_ALIAS = new Set([
  "and",
  "all",
  "except",
  "fetch",
  "for",
  "full",
  "group",
  "having",
  "inner",
  "intersect",
  "join",
  "left",
  "natural",
  "not",
  "on",
  "or",
  "order",
  "returning",
  "right",
  "select",
  "semi",
  "tablesample",
  "union",
  "using",
  "values",
  "where",
  "window",
]);

/** Rejects anything that is not a single readonly SELECT over whitelisted tables. */
export function validateDatabaseQuery(sql: string, allowedTables: readonly string[]): void {
  if (typeof sql !== "string") {
    throw READ_ONLY("invalid_query");
  }
  const trimmed = sql.trim();
  if (trimmed === "" || Buffer.byteLength(trimmed) > DEFAULT_READONLY_LIMITS.maxSqlBytes) {
    throw READ_ONLY("invalid_query");
  }
  if (
    trimmed.includes(";") ||
    trimmed.includes("--") ||
    trimmed.includes("/*") ||
    trimmed.includes("*/")
  ) {
    throw READ_ONLY("read_only_statement");
  }
  // Literals are opaque values: strip them before keyword/CTE/table scanning.
  const lowered = stripLiterals(trimmed).toLowerCase();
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
  for (const match of lowered.matchAll(FROM_JOIN)) {
    parseTableList(lowered, (match.index ?? 0) + match[0].length, allowed);
  }
}

function stripLiterals(sql: string): string {
  let out = "";
  let i = 0;
  for (;;) {
    const quote = sql.indexOf("'", i);
    if (quote === -1) {
      return out + sql.slice(i);
    }
    out += sql.slice(i, quote);
    let j = quote + 1;
    for (;;) {
      if (j >= sql.length) {
        throw READ_ONLY("invalid_query");
      }
      if (sql[j] !== "'") {
        j += 1;
      } else if (sql[j + 1] === "'") {
        j += 2;
      } else {
        j += 1;
        break;
      }
    }
    out += " ";
    i = j;
  }
}

function parseTableList(text: string, start: number, allowed: ReadonlySet<string>): void {
  let i = parseTableRef(text, start, allowed);
  for (;;) {
    const comma = skipSpace(text, i);
    if (text[comma] !== ",") {
      return;
    }
    const next = parseTableRef(text, comma + 1, allowed);
    if (next <= comma) {
      return;
    }
    i = next;
  }
}

/** Consumes one table reference (name, group or subquery) plus its alias. */
function parseTableRef(
  text: string,
  index: number,
  allowed: ReadonlySet<string>,
): number {
  const i = skipSpace(text, index);
  if (text[i] === "(") {
    const end = matchingParen(text, i);
    const inner = text.slice(i + 1, end === -1 ? text.length : end).trim();
    // Subqueries are covered by the global from|join scan of their own text;
    // anything else in parens is a table reference or join group: scan its head.
    if (!/^(select|with)\b/.test(inner)) {
      parseTableList(inner, 0, allowed);
    }
    return end === -1 ? text.length : end + 1;
  }
  TABLE_TOKEN.lastIndex = i;
  const token = TABLE_TOKEN.exec(text);
  if (token === null) {
    return i;
  }
  const table = lastSegment(token[0]);
  if (table !== "" && !allowed.has(table)) {
    throw READ_ONLY("table_not_allowed");
  }
  let next = i + token[0].length;
  const after = wordAt(text, skipSpace(text, next));
  if (after !== null) {
    if (after.word === "as") {
      const alias = wordAt(text, skipSpace(text, after.end));
      if (alias !== null) {
        next = alias.end;
      }
    } else if (!NON_ALIAS.has(after.word)) {
      next = after.end;
    }
  }
  return next;
}

function matchingParen(text: string, start: number): number {
  let depth = 0;
  for (let i = start; i < text.length; i += 1) {
    if (text[i] === "(") {
      depth += 1;
    } else if (text[i] === ")") {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

function wordAt(text: string, index: number): { word: string; end: number } | null {
  WORD.lastIndex = index;
  const match = WORD.exec(text);
  return match === null ? null : { word: match[0], end: index + match[0].length };
}

function skipSpace(text: string, index: number): number {
  let i = index;
  while (i < text.length && /\s/.test(text[i] ?? "")) {
    i += 1;
  }
  return i;
}

function lastSegment(token: string): string {
  const last = token.split(".").at(-1) ?? "";
  return last.replace(/^["`]/, "").replace(/["`]$/, "");
}
