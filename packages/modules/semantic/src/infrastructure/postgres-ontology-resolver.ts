import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { OntologyResolutionStore } from "../application/ontology-resolver.js";
import type { EffectiveOntologyVersion } from "../domain/effective-ontology.js";
import type { OntologyLayer } from "../domain/ontology.js";
import type { ResolvedOntologyMember, ResolvedOntologyView } from "../domain/ontology-resolution.js";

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

interface MemberRow {
  ontology_version_id: string;
  ontology_family_id: string;
  layer: OntologyLayer;
  version: number;
}

/**
 * Reads EOV snapshots and their locked member versions. Member reads carry no
 * status filter: a version archived after it was referenced stays resolvable,
 * and resolution never re-reads the families' latest published versions.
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

  async listMembers(eovId: Id): Promise<ResolvedOntologyMember[]> {
    const result = await sql<MemberRow>`
      select m.ontology_version_id, o.ontology_family_id, o.layer, o.version
      from ontology_effective_version_members m
      join ontologies o on o.id = m.ontology_version_id
      where m.effective_version_id = ${eovId}
      order by case o.layer when 'platform' then 0 when 'industry' then 1 else 2 end,
               o.version
    `.execute(this.db);
    return result.rows.map((row) => ({
      ontologyVersionId: Number(row.ontology_version_id),
      familyId: Number(row.ontology_family_id),
      layer: row.layer,
      version: row.version,
    }));
  }
}
