import { Kysely, PostgresDialect } from "kysely";
import pg from "pg";

export type Database = Record<string, unknown>;
export type Db = Kysely<Database>;

export interface DbOptions {
  max?: number;
  /** Defaults to 5s so an unreachable database fails startup instead of hanging. */
  connectionTimeoutMillis?: number;
  onPoolError?: (error: Error) => void;
}

export function createDb(url: string, options: DbOptions = {}): Db {
  const pool = new pg.Pool({
    connectionString: url,
    connectionTimeoutMillis: options.connectionTimeoutMillis ?? 5_000,
    keepAlive: true,
    ...(options.max === undefined ? {} : { max: options.max }),
  });
  // An idle connection dropped by the server emits "error"; without a listener
  // Node treats it as unhandled and exits.
  const onPoolError =
    options.onPoolError ??
    ((error: Error) => {
      console.error("database pool error", error);
    });
  pool.on("error", onPoolError);
  // pg-pool removes its idle error listener while a client is checked out, so a
  // connection reset during an in-flight query would otherwise crash the process.
  pool.on("connect", (client) => {
    client.on("error", onPoolError);
  });
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}

export async function destroyDb(db: Db): Promise<void> {
  await db.destroy();
}
