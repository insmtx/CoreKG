import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { sql, type Kysely } from "kysely";
import type { Database } from "./client.js";

export interface Migration {
  version: string;
  file: string;
  checksum: string;
}

const LOCK_KEY = "v3_schema";
const MIGRATION_FILE = /^v3\..*\.sql$/;

export async function discoverMigrations(dir: string): Promise<Migration[]> {
  const names = (await readdir(dir))
    .filter((name) => MIGRATION_FILE.test(name))
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  const migrations: Migration[] = [];
  for (const name of names) {
    const file = join(dir, name);
    const content = await readFile(file, "utf8");
    migrations.push({
      version: name.slice(0, -".sql".length),
      file,
      checksum: createHash("sha256").update(content).digest("hex"),
    });
  }
  return migrations;
}

/** Runs missing migrations under an advisory lock; a checksum change fails startup. */
export async function runMigrations(db: Kysely<Database>, dir: string): Promise<void> {
  // The advisory lock is session-scoped, so lock, reads and per-file
  // transactions must all use this one checked-out connection.
  await db.connection().execute(async (conn) => {
    await sql`select pg_advisory_lock(hashtext(${LOCK_KEY}))`.execute(conn);

    try {
      await sql`
        create table if not exists v3_schema_migrations (
          version varchar(64) primary key,
          checksum varchar(64) not null,
          applied_at timestamptz not null default now()
        )
      `.execute(conn);
      const result =
        await sql<{ version: string; checksum: string }>`
          select version, checksum from v3_schema_migrations
        `.execute(conn);
      const applied = new Map(result.rows.map((row) => [row.version, row.checksum]));

      for (const migration of await discoverMigrations(dir)) {
        const previous = applied.get(migration.version);
        if (previous !== undefined) {
          if (previous !== migration.checksum) {
            throw new Error(`migration checksum mismatch: ${migration.version}`);
          }
          continue;
        }

        const content = await readFile(migration.file, "utf8");
        await conn.transaction().execute(async (trx) => {
          for (const statement of splitStatements(content)) {
            await sql.raw(statement).execute(trx);
          }
          await sql`
            insert into v3_schema_migrations (version, checksum)
            values (${migration.version}, ${migration.checksum})
          `.execute(trx);
        });
      }
    } finally {
      await sql`select pg_advisory_unlock(hashtext(${LOCK_KEY}))`.execute(conn);
    }
  });
}

/** Splits on semicolons outside quotes, dollar-quoted bodies and comments. */
export function splitStatements(script: string): string[] {
  const statements: string[] = [];
  let current = "";
  let index = 0;

  while (index < script.length) {
    const char = script[index];
    const next = script[index + 1];

    if (char === "-" && next === "-") {
      const end = script.indexOf("\n", index);
      index = end === -1 ? script.length : end + 1;
      current += " ";
      continue;
    }
    if (char === "/" && next === "*") {
      const end = script.indexOf("*/", index + 2);
      index = end === -1 ? script.length : end + 2;
      current += " ";
      continue;
    }
    if (char === "'" || char === '"') {
      const { value, nextIndex } = readQuoted(script, index, char);
      current += value;
      index = nextIndex;
      continue;
    }
    if (char === "$") {
      const tag = readDollarTag(script, index);
      if (tag !== undefined) {
        const closing = script.indexOf(tag, index + tag.length);
        const end = closing === -1 ? script.length : closing + tag.length;
        current += script.slice(index, end);
        index = end;
        continue;
      }
    }
    if (char === ";") {
      pushStatement(statements, current);
      current = "";
      index += 1;
      continue;
    }
    current += char;
    index += 1;
  }
  pushStatement(statements, current);
  return statements;
}

function pushStatement(statements: string[], statement: string): void {
  const trimmed = statement.trim();
  if (trimmed.length > 0) {
    statements.push(trimmed);
  }
}

function readQuoted(
  script: string,
  start: number,
  quote: string,
): { value: string; nextIndex: number } {
  let index = start + 1;
  let value = quote;
  while (index < script.length) {
    const char = script[index];
    value += char;
    if (char === quote) {
      if (script[index + 1] === quote) {
        value += script[index + 1];
        index += 2;
        continue;
      }
      return { value, nextIndex: index + 1 };
    }
    index += 1;
  }
  return { value, nextIndex: index };
}

function readDollarTag(script: string, start: number): string | undefined {
  const match = /^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/.exec(script.slice(start));
  return match?.[0];
}
