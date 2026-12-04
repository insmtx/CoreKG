import type { Kysely, Transaction } from "kysely";
import type { Database } from "./client.js";

/** One business use case per transaction, opened in the application layer. */
export async function withTransaction<T>(
  db: Kysely<Database>,
  fn: (trx: Transaction<Database>) => Promise<T>,
): Promise<T> {
  return db.transaction().execute(fn);
}
