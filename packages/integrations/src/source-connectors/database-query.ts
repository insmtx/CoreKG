// shortcut: 词法级 SQL 校验，不做完整 SQL 解析；需要完整语法覆盖时引入 SQL parser。
// 白名单边界 fail-closed：跨方言无法可靠词法配对的结构一律 invalid_query——反斜杠、
// 非 `$<数字>` 形式的任意 `$`（含 $$、$tag$、非 ASCII 标签及字面量文本中的 $），
// 连同 `;`/`--`/`/*`/`*/`（即使在字符串字面量内）与 into/outfile/dumpfile 关键字；字符串内容不参与关键字/CTE/表名扫描（`''` 双写支持，
// 占位符 `$1` 允许）；引用标识符内的点属于名字本身（"a.b" ≠ schema a 下的表 b）；
// FROM 表引用后的未知 token、未闭合引号/括号、超过 16 层括号嵌套一律 invalid_query。
// 已知误杀：确需反斜杠或美元引用的合法查询（正则/路径字面量、E''）须改用参数占位符；
// 其余已知误拒：`WITH RECURSIVE`（CTE 正则漏名）、引号别名（`as "x"`）、`FROM ONLY t`、
// MySQL `#` 注释、`set_config` 函数（列入禁止词以防会话配置跨连接池残留）。
import { AppError } from "@corekg/framework";

export const DEFAULT_READONLY_LIMITS = {
  maxSqlBytes: 128 * 1024,
  maxRows: 200,
  maxBytes: 512 * 1024,
  timeoutMs: 15000,
  maxParams: 256,
} as const;

const READ_ONLY = (message: string): AppError => new AppError("invalid_argument", 400, message);
const INVALID = (): AppError => READ_ONLY("invalid_query");

const FORBIDDEN_WORDS =
  /\b(insert|update|delete|drop|alter|create|truncate|grant|revoke|call|do|copy|merge|replace|lock|vacuum|analyze|refresh|set_config|set|reset|into|outfile|dumpfile)\b/;
const CTE_NAME = /(\bwith|,)\s*([a-z_][a-z0-9_]*)\s+as\s*\(/g;
/** Only `$1`-style positional placeholders are safe; any other `$` fails closed. */
const UNSAFE_DOLLAR = /\$(?!\d)/;
const FROM_JOIN = /\b(?:from|join|straight_join)\b/g;
const WORD = /[a-z_][a-z0-9_]*/y;
const IDENT_PART = '(?:"[^"]*"|`[^`]+`|[a-z_][a-z0-9_]*)';
const TABLE_TOKEN = new RegExp(`${IDENT_PART}(?:\\.${IDENT_PART}){0,2}`, "y");
const MAX_REF_DEPTH = 16;

/** Words after a table ref that end the FROM list; the global scan keeps checking. */
const NON_ALIAS = new Set([
  "all",
  "and",
  "cross",
  "except",
  "fetch",
  "for",
  "from",
  "full",
  "group",
  "having",
  "inner",
  "intersect",
  "join",
  "left",
  "limit",
  "natural",
  "not",
  "offset",
  "on",
  "order",
  "or",
  "returning",
  "right",
  "select",
  "semi",
  "straight_join",
  "tablesample",
  "union",
  "using",
  "values",
  "where",
  "window",
  "with",
]);

/** MySQL index/partition hints: consume words up to the parenthesized list. */
const HINT_WORDS = new Set(["use", "force", "ignore", "partition"]);

/**
 * Rejects anything that is not a single readonly SELECT.
 * `allowedTables === null` skips table whitelist checks (interactive connection
 * with an empty whitelist), while still enforcing the read-only lexical rules.
 */
export function validateDatabaseQuery(
  sql: string,
  allowedTables: readonly string[] | null,
): void {
  if (typeof sql !== "string") {
    throw INVALID();
  }
  const trimmed = sql.trim();
  if (trimmed === "" || Buffer.byteLength(trimmed) > DEFAULT_READONLY_LIMITS.maxSqlBytes) {
    throw INVALID();
  }
  if (
    trimmed.includes(";") ||
    trimmed.includes("--") ||
    trimmed.includes("/*") ||
    trimmed.includes("*/")
  ) {
    throw READ_ONLY("read_only_statement");
  }
  // Backslashes and dollar quotes cannot be lexed safely across dialects; only
  // positional `$<digit>` placeholders stay allowed.
  if (trimmed.includes("\\") || UNSAFE_DOLLAR.test(trimmed)) {
    throw INVALID();
  }
  // Quoted segments never act as code: keyword/CTE scanning uses the fully opaque
  // form; table scanning uses the form that restores "quoted"/`quoted` identifiers.
  const lowered = stripQuoted(trimmed, false).toLowerCase();
  const opaque = stripQuoted(trimmed, true).toLowerCase();
  if (!/^(select|with)\b/.test(opaque)) {
    throw READ_ONLY("read_only_statement");
  }
  if (FORBIDDEN_WORDS.test(opaque)) {
    throw READ_ONLY("read_only_statement");
  }
  if (allowedTables === null) {
    return;
  }
  const allowed = new Set(allowedTables.map((name) => name.toLowerCase()));
  for (const match of opaque.matchAll(CTE_NAME)) {
    allowed.add(match[2] as string);
  }
  for (const match of lowered.matchAll(FROM_JOIN)) {
    parseTableList(lowered, (match.index ?? 0) + match[0].length, allowed, 0);
  }
}

/** Validates a single write/DDL statement for execution (driver protocol enforces the rest). */
export function assertSingleSqlStatement(sql: string): void {
  if (typeof sql !== "string") {
    throw INVALID();
  }
  const trimmed = sql.trim();
  if (trimmed === "" || Buffer.byteLength(trimmed) > DEFAULT_READONLY_LIMITS.maxSqlBytes) {
    throw INVALID();
  }
  const body = trimmed.replace(/;\s*$/, "");
  if (body.includes(";")) {
    throw INVALID();
  }
}

/** `'literal'` always becomes a space; when opaque, `"x"`/`` `x` `` too. */
function stripQuoted(sql: string, opaque: boolean): string {
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const quote = sql[i];
    if (quote === "'" || quote === '"' || quote === "`") {
      const end = closingQuote(sql, i, quote);
      out += quote === "'" || opaque ? " " : sql.slice(i, end);
      i = end;
    } else {
      out += quote;
      i += 1;
    }
  }
  return out;
}

/** Index just past the closing quote; doubled quotes are content, unterminated fails. */
function closingQuote(sql: string, start: number, quote: string): number {
  let j = start + 1;
  for (;;) {
    if (j >= sql.length) {
      throw INVALID();
    }
    if (sql[j] === quote) {
      if (sql[j + 1] === quote) {
        j += 2;
        continue;
      }
      return j + 1;
    }
    j += 1;
  }
}

/** Walks one FROM list: comma-separated refs with aliases/hints; unknown tokens fail. */
function parseTableList(
  text: string,
  start: number,
  allowed: ReadonlySet<string>,
  depth: number,
): void {
  let i = parseTableRef(text, start, allowed, depth);
  let aliasSeen = false;
  for (;;) {
    const j = skipSpace(text, i);
    if (j >= text.length) {
      return;
    }
    if (text[j] === ",") {
      i = parseTableRef(text, j + 1, allowed, depth);
      aliasSeen = false;
      continue;
    }
    if (text[j] === "(") {
      throw INVALID(); // function table after FROM, or malformed list
    }
    if (text[j] === ")") {
      return; // inner ref of a parenthesized group; parseGroup validated the head
    }
    const word = wordAt(text, j);
    if (word === null) {
      throw INVALID(); // digits, operators, stray punctuation: fail closed
    }
    if (HINT_WORDS.has(word.word)) {
      i = skipHint(text, j, word.word);
      continue;
    }
    if (word.word === "as") {
      const alias = wordAt(text, skipSpace(text, word.end));
      if (alias === null) {
        throw INVALID();
      }
      i = alias.end;
      aliasSeen = true;
      continue;
    }
    if (NON_ALIAS.has(word.word)) {
      return;
    }
    if (aliasSeen) {
      throw INVALID(); // two bare words after one ref cannot both be aliases
    }
    aliasSeen = true;
    i = word.end;
  }
}

/** Consumes one table reference (name, group or subquery), returns the end index. */
function parseTableRef(
  text: string,
  index: number,
  allowed: ReadonlySet<string>,
  depth: number,
): number {
  const i = skipSpace(text, index);
  if (text[i] === "(") {
    return parseGroup(text, i, allowed, depth);
  }
  TABLE_TOKEN.lastIndex = i;
  const token = TABLE_TOKEN.exec(text);
  if (token === null) {
    throw INVALID();
  }
  const afterToken = skipSpace(text, i + token[0].length);
  if (token[0] === "lateral" && text[afterToken] === "(") {
    return parseGroup(text, afterToken, allowed, depth);
  }
  const table = lastSegment(token[0]);
  if (!allowed.has(table)) {
    throw READ_ONLY("table_not_allowed");
  }
  return i + token[0].length;
}

function parseGroup(
  text: string,
  start: number,
  allowed: ReadonlySet<string>,
  depth: number,
): number {
  if (depth >= MAX_REF_DEPTH) {
    throw INVALID();
  }
  const end = matchingParen(text, start);
  if (end === -1) {
    throw INVALID();
  }
  const inner = text.slice(start + 1, end).trim();
  // Subqueries/values are covered by the global from|join scan of their own text;
  // anything else in parens is a table reference or join group: scan its head.
  if (!/^(select|with|values)\b/.test(inner)) {
    parseTableList(inner, 0, allowed, depth + 1);
  }
  return end + 1;
}

/** `use index for group (x)` style hint: consume words, skip one parenthesized list. */
function skipHint(text: string, start: number, word: string): number {
  let k = skipSpace(text, start + word.length);
  while (text[k] !== "(") {
    const part = wordAt(text, k);
    if (part === null) {
      throw INVALID();
    }
    k = skipSpace(text, part.end);
  }
  const end = matchingParen(text, k);
  if (end === -1) {
    throw INVALID();
  }
  return end + 1;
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

/** Last dot-separated part, where dots inside `"…"`/`` `…` `` belong to the name. */
function lastSegment(token: string): string {
  const parts: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (const ch of token) {
    if (quote !== null) {
      current += ch;
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "`") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === ".") {
      parts.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  parts.push(current);
  const last = parts.at(-1) ?? "";
  return last.replace(/^["`]/, "").replace(/["`]$/, "");
}
