import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type { LegacyMappingRepository } from "../application/ports.js";

/** Legacy V2 forest ids resolve to V3 namespace ids through `id_mappings`. */
export function createLegacyMappingRepository(db: Db): LegacyMappingRepository {
  return {
    async findLegacyId(legacyType, legacyId, orgId) {
      const result = await sql<{ new_id: string }>`
        select new_id from id_mappings
        where legacy_type = ${legacyType}
          and legacy_id = ${legacyId}
          and (${orgId ?? null}::bigint is null or org_id = ${orgId ?? null}::bigint)
      `.execute(db);
      const row = result.rows[0];
      return row === undefined ? undefined : Number(row.new_id);
    },

    async findLegacyIdOf(legacyType, orgId, newId) {
      const result = await sql<{ legacy_id: string }>`
        select legacy_id from id_mappings
        where org_id = ${orgId}
          and legacy_type = ${legacyType}
          and new_id = ${newId}
        order by created_at
        limit 1
      `.execute(db);
      return result.rows[0]?.legacy_id;
    },

    async saveLegacyId(legacyType, legacyId, newId, orgId) {
      await sql`
        insert into id_mappings (org_id, legacy_type, legacy_id, new_id)
        values (${orgId}, ${legacyType}, ${legacyId}, ${newId})
        on conflict (org_id, legacy_type, legacy_id) do update set new_id = excluded.new_id
      `.execute(db);
    },
  };
}
