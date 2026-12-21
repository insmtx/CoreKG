import { sql } from "kysely";
import type { DatabaseConnectionCleanup } from "../application/connection-ports.js";

export class PostgresDatabaseConnectionCleanupRepository implements DatabaseConnectionCleanup {
  async cleanupConnection(trx: Parameters<DatabaseConnectionCleanup["cleanupConnection"]>[0], connectionId: number): Promise<void> {
    await sql`
      update database_connection_grants
      set status = 'archived', updated_at = now()
      where connection_id = ${connectionId} and status = 'active'
    `.execute(trx);
    await sql`
      update database_query_requests
      set
        status = 'unavailable',
        answer = null,
        response_expires_at = null,
        updated_at = now()
      where connection_id = ${connectionId}
        and status in ('pending', 'granted', 'completed', 'denied', 'failed', 'unknown')
    `.execute(trx);
    await sql`
      update database_saved_queries
      set status = 'archived', updated_at = now()
      where connection_id = ${connectionId} and status = 'active'
    `.execute(trx);
    await sql`
      update database_query_records
      set status = 'archived', result = null
      where connection_id = ${connectionId} and status = 'active'
    `.execute(trx);
  }
}
