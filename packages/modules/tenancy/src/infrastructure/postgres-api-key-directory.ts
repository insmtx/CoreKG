import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type {
  ApiKeyDirectory,
  ApiKeyDirectoryEntry,
} from "../application/api-key-directory.js";

interface ApiKeyDirectoryRow {
  id: string;
  public_id: string;
  name: string;
}

const entryOf = (row: ApiKeyDirectoryRow): ApiKeyDirectoryEntry => ({
  id: Number(row.id),
  publicId: row.public_id,
  name: row.name,
});

export class PostgresApiKeyDirectory implements ApiKeyDirectory {
  constructor(private readonly db: Db) {}

  async resolve(
    orgId: Id,
    publicIds: string[],
  ): Promise<Map<string, ApiKeyDirectoryEntry>> {
    if (publicIds.length === 0) {
      return new Map();
    }
    const result = await sql<ApiKeyDirectoryRow>`
      select id, public_id, name from api_keys
      where org_id = ${orgId} and public_id = any(${publicIds}::varchar[])
    `.execute(this.db);
    return new Map(result.rows.map((row) => [row.public_id, entryOf(row)]));
  }

  async list(orgId: Id): Promise<ApiKeyDirectoryEntry[]> {
    const result = await sql<ApiKeyDirectoryRow>`
      select id, public_id, name from api_keys
      where org_id = ${orgId}
      order by id
    `.execute(this.db);
    return result.rows.map(entryOf);
  }
}

export function createApiKeyDirectory(db: Db): ApiKeyDirectory {
  return new PostgresApiKeyDirectory(db);
}
