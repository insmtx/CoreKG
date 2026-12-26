import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { OntologyResolutionStore } from "../application/ontology-resolver.js";
import type { EffectiveOntologyVersion } from "../domain/effective-ontology.js";
import type { ResolvedOntologyView } from "../domain/ontology-resolution.js";

interface EovRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  graph_id: string;
  content_hash: string;
  resolved_view: ResolvedOntologyView;
  created_by: string | null;
  created_at: Date;
}

/**
 * Reads EOV snapshots only. The snapshot (members included) is immutable and
 * archive-proof, so resolution never re-reads member rows or the families'
 * latest published versions; runtime shape is guarded by the resolver.
 */
export class PostgresOntologyResolutionStore implements OntologyResolutionStore {
  constructor(private readonly db: Db) {}

  async bindingEovId(graphId: Id): Promise<Id | undefined> {
    const result = await sql<{ ontology_binding_id: string | null }>`
      select ontology_binding_id from knowledge_graphs where id = ${graphId}
    `.execute(this.db);
    const row = result.rows[0];
    if (row === undefined || row.ontology_binding_id === null) return undefined;
    return Number(row.ontology_binding_id);
  }

  async findEov(eovId: Id): Promise<EffectiveOntologyVersion | undefined> {
    const result = await sql<EovRow>`
      select id, public_id, org_id, namespace_id, graph_id, content_hash,
             resolved_view, created_by, created_at
      from ontology_effective_versions where id = ${eovId}
    `.execute(this.db);
    const row = result.rows[0];
    if (row === undefined) return undefined;
    return {
      id: Number(row.id),
      publicId: row.public_id,
      orgId: Number(row.org_id),
      namespaceId: Number(row.namespace_id),
      graphId: Number(row.graph_id),
      contentHash: row.content_hash,
      resolvedView: row.resolved_view,
      createdBy: row.created_by === null ? null : Number(row.created_by),
      createdAt: row.created_at,
    };
  }
}
