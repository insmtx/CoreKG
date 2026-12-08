import type { Db } from "@corekg/framework";
import { sql } from "kysely";

export interface StepVersionRef {
  versionId: number;
  orgId: number;
  spaceId: number;
  mimeType: string;
  fileName: string;
}

interface LookupRow {
  version_id: string;
  org_id: string;
  space_id: string;
  mime_type: string;
  title: string | null;
}

/**
 * Resolves a pipeline run to its document version. One adapter satisfies the
 * processing, passage and document `StepVersionLookup` ports (structural typing).
 */
export function createStepVersionLookup(db: Db): {
  versionForRun(runId: number): Promise<StepVersionRef | undefined>;
} {
  return {
    async versionForRun(runId) {
      const result = await sql<LookupRow>`
        select v.id as version_id, v.org_id, v.space_id, v.mime_type, d.title
        from pipeline_runs r
        join document_versions v on v.id = r.document_version_id
        left join documents d on d.id = r.document_id
        where r.id = ${runId}
      `.execute(db);
      const row = result.rows[0];
      if (row === undefined) return undefined;
      return {
        versionId: Number(row.version_id),
        orgId: Number(row.org_id),
        spaceId: Number(row.space_id),
        mimeType: row.mime_type,
        fileName: row.title ?? "",
      };
    },
  };
}
