import { sql } from "kysely";
import { createId, withPublicIdRetry, type Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import { PostgresEntityRepository } from "./postgres-entity.repository.js";
import { EMBEDDING_THRESHOLD_DEFAULT, decideCandidateUpsert, decodeExplanation, encodeExplanation } from "../domain/resolution-match.js";
import type { KnowledgeStatus } from "../domain/status.js";
import type { ReadAcl } from "../application/ports.js";
import type { CandidateDecision, EntityNameHit, UpsertCandidateInput } from "../application/resolution-ports.js";
import type {
  CandidateStatus,
  MergeAudit,
  ResolutionCandidateRecord,
  ResolutionCandidateView,
  ResolutionRepository,
  ResolutionScope,
  ResolutionTransactions,
  SplitAudit,
} from "../application/resolution-ports.js";

interface CandidateRow {
  id: string;
  public_id: string;
  namespace_id: string;
  entity_a: string;
  entity_b: string;
  status: CandidateStatus;
}

interface PairRow {
  entity_a: string;
  entity_b: string;
}

export class PostgresResolutionRepository implements ResolutionRepository {
  constructor(private readonly db: Db) {}

  async listCandidates(input: {
    orgId: Id;
    namespaceId: Id;
    limit: number;
    status?: CandidateStatus;
  } & ReadAcl): Promise<ResolutionCandidateView[]> {
    // Entity-level read ACL is pushed into SQL: a pair with either side
    // unreadable is excluded entirely (fail-closed), never fetched then filtered.
    const readableA = input.readFilter.readableSql("entity", input.caller, "e");
    const readableB = input.readFilter.readableSql("entity", input.caller, "e");
    const result = await sql<{
      public_id: string;
      entity_a: string;
      entity_b: string;
      score: string;
      method: string;
      status: CandidateStatus;
      explanation: unknown;
      match_input_hash: string | null;
      matcher_version: string | null;
      prompt_version: string | null;
      decided_at: string | null;
      decided_by: string | null;
      reason: string | null;
      name_a: string;
      class_key_a: string | null;
      class_name_a: string;
      properties_a: Record<string, unknown>;
      status_a: KnowledgeStatus;
      merged_into_a: string | null;
      aliases_a: string[];
      name_b: string;
      class_key_b: string | null;
      class_name_b: string;
      properties_b: Record<string, unknown>;
      status_b: KnowledgeStatus;
      merged_into_b: string | null;
      aliases_b: string[];
    }>`
      select rc.public_id, a.public_id as entity_a, b.public_id as entity_b,
             rc.score, rc.method, rc.status, rc.explanation,
             rc.match_input_hash, rc.matcher_version, rc.prompt_version,
             to_jsonb(rc.decided_at)#>>'{}' as decided_at,
             u.public_id as decided_by, rc.reason,
             a.canonical_name as name_a, coalesce(a.class_key, lower(ca.name)) as class_key_a,
             ca.name as class_name_a, a.properties as properties_a, a.status as status_a,
             ma.public_id as merged_into_a,
             coalesce((select jsonb_agg(al.alias order by al.id) from entity_aliases al
                       where al.entity_id = a.id), '[]'::jsonb) as aliases_a,
             b.canonical_name as name_b, coalesce(b.class_key, lower(cb.name)) as class_key_b,
             cb.name as class_name_b, b.properties as properties_b, b.status as status_b,
             mb.public_id as merged_into_b,
             coalesce((select jsonb_agg(al.alias order by al.id) from entity_aliases al
                       where al.entity_id = b.id), '[]'::jsonb) as aliases_b
      from resolution_candidates rc
      join entities a on a.id = rc.entity_a
      join entities b on b.id = rc.entity_b
      join ontology_classes ca on ca.id = a.class_id
      join ontology_classes cb on cb.id = b.class_id
      left join entities ma on ma.id = a.merged_into
      left join entities mb on mb.id = b.merged_into
      left join users u on u.id = rc.decided_by
      where rc.org_id = ${input.orgId}
        and rc.namespace_id = ${input.namespaceId}
        and rc.status = ${input.status ?? "proposed"}
        and exists (select 1 from entities e where e.id = rc.entity_a and ${readableA})
        and exists (select 1 from entities e where e.id = rc.entity_b and ${readableB})
      order by rc.score desc, rc.id
      limit ${input.limit}
    `.execute(this.db);
    return result.rows.map((row) => ({
      publicId: row.public_id,
      entityA: row.entity_a,
      entityB: row.entity_b,
      entityASummary: {
        publicId: row.entity_a,
        name: row.name_a,
        classKey: row.class_key_a,
        className: row.class_name_a,
        aliases: row.aliases_a,
        properties: row.properties_a,
        status: row.status_a,
        mergedInto: row.merged_into_a,
      },
      entityBSummary: {
        publicId: row.entity_b,
        name: row.name_b,
        classKey: row.class_key_b,
        className: row.class_name_b,
        aliases: row.aliases_b,
        properties: row.properties_b,
        status: row.status_b,
        mergedInto: row.merged_into_b,
      },
      score: Number(row.score),
      method: row.method,
      status: row.status,
      explanation: decodeExplanation(row.explanation),
      matchInputHash: row.match_input_hash,
      matcherVersion: row.matcher_version,
      promptVersion: row.prompt_version,
      decidedAt: row.decided_at,
      decidedBy: row.decided_by,
      reason: row.reason,
    }));
  }

  async findCandidate(
    orgId: Id,
    publicId: string,
  ): Promise<ResolutionCandidateRecord | undefined> {
    const result = await sql<CandidateRow>`
      select id, public_id, namespace_id as namespace_id,
             entity_a, entity_b, status
      from resolution_candidates
      where org_id = ${orgId} and public_id = ${publicId}
    `.execute(this.db);
    const row = result.rows[0];
    if (row === undefined) return undefined;
    return {
      id: Number(row.id),
      publicId: row.public_id,
      namespaceId: Number(row.namespace_id),
      entityA: Number(row.entity_a),
      entityB: Number(row.entity_b),
      status: row.status,
    };
  }

  async listBlockingPairs(
    orgId: Id,
    namespaceId: Id,
    entityId?: Id,
  ): Promise<Array<{ entityA: Id; entityB: Id }>> {
    // Blocking is a superset filter; the matcher re-decides every pair. Only
    // live rows participate, and the class rule mirrors `sameLogicalClass`.
    // The entity filter is pushed into every branch so single-entity triggers
    // never enumerate the whole namespace.
    const scoped = entityId ?? null;
    // Without pgvector the table is absent; the lexical branches still run.
    const vectorsAvailable = (
      await sql<{ available: boolean }>`
        select to_regclass('graph_search_vectors') is not null as available
      `.execute(this.db)
    ).rows[0]!.available;
    // shortcut: the vector branch is a pairwise cosine join over the namespace's
    // active vectors; switch to per-entity HNSW nearest lookups if it grows hot.
    const vectorBranch = vectorsAvailable
      ? sql`
        union
        select a.id, b.id
        from graph_search_vectors va
        join graph_search_vectors vb
          on vb.org_id = va.org_id and vb.namespace_id = va.namespace_id
         and vb.target_type = 'entity' and vb.model_profile_id = va.model_profile_id
         and vb.target_id > va.target_id
        join live a on a.id = va.target_id
        join live b on b.id = vb.target_id
        where va.org_id = ${orgId} and va.namespace_id = ${namespaceId}
          and va.target_type = 'entity' and va.status = 'active' and vb.status = 'active'
          and 1 - (va.embedding <=> vb.embedding) >= ${EMBEDDING_THRESHOLD_DEFAULT}
          and ((a.class_key is not null and b.class_key is not null and a.class_key = b.class_key)
            or ((a.class_key is null or b.class_key is null) and a.class_id = b.class_id))
          and (${scoped}::bigint is null or a.id = ${scoped} or b.id = ${scoped})
      `
      : sql``;
    const result = await sql<PairRow>`
      with live as (
        select e.id, e.class_id, e.class_key, e.normalized_name, e.properties
        from entities e
        where e.org_id = ${orgId} and e.namespace_id = ${namespaceId}
          and e.merged_into is null
          and e.status not in ('merged', 'deprecated', 'rejected')
      ),
      neighbors as (
        select subject_id as eid, relation_key, object_id as nid
        from relations
        where org_id = ${orgId} and namespace_id = ${namespaceId}
          and status = 'published' and relation_key is not null
        union
        select object_id as eid, relation_key, subject_id as nid
        from relations
        where org_id = ${orgId} and namespace_id = ${namespaceId}
          and status = 'published' and relation_key is not null
      ),
      pairs as (
        select a.id as entity_a, b.id as entity_b
        from live a join live b on a.id < b.id
        where a.normalized_name = b.normalized_name
          and ((a.class_key is not null and b.class_key is not null and a.class_key = b.class_key)
            or ((a.class_key is null or b.class_key is null) and a.class_id = b.class_id))
          and (${scoped}::bigint is null or a.id = ${scoped} or b.id = ${scoped})
        union
        select a.id, b.id
        from live a join live b on a.id < b.id
        join entity_aliases al on al.entity_id = a.id and al.normalized_alias = b.normalized_name
        where ((a.class_key is not null and b.class_key is not null and a.class_key = b.class_key)
            or a.class_key is null or b.class_key is null)
          and (${scoped}::bigint is null or a.id = ${scoped} or b.id = ${scoped})
        union
        select a.id, b.id
        from live a join live b on a.id < b.id
        join entity_aliases al on al.entity_id = b.id and al.normalized_alias = a.normalized_name
        where ((a.class_key is not null and b.class_key is not null and a.class_key = b.class_key)
            or a.class_key is null or b.class_key is null)
          and (${scoped}::bigint is null or a.id = ${scoped} or b.id = ${scoped})
        union
        select a.id, b.id
        from live a join live b on a.id < b.id
        join entity_aliases al1 on al1.entity_id = a.id
        join entity_aliases al2 on al2.entity_id = b.id and al2.normalized_alias = al1.normalized_alias
        where ((a.class_key is not null and b.class_key is not null and a.class_key = b.class_key)
            or a.class_key is null or b.class_key is null)
          and (${scoped}::bigint is null or a.id = ${scoped} or b.id = ${scoped})
        union
        -- Containment join rides the GIN index on entities(properties) instead
        -- of pairing every jsonb key against every other row. Object/array
        -- values may match recursively (a superset); the matcher re-decides.
        select a.id, b.id
        from live a
        join lateral jsonb_each(a.properties) pa on true
        join entities b
          on b.org_id = ${orgId} and b.namespace_id = ${namespaceId}
         and b.merged_into is null
         and b.status not in ('merged', 'deprecated', 'rejected')
         and b.properties @> jsonb_build_object(pa.key, pa.value)
        where a.id < b.id
          and ((a.class_key is not null and b.class_key is not null and a.class_key = b.class_key)
            or ((a.class_key is null or b.class_key is null) and a.class_id = b.class_id))
          and pa.value <> 'null'::jsonb and pa.value <> '""'::jsonb
          and (${scoped}::bigint is null or a.id = ${scoped} or b.id = ${scoped})
        union
        select ra.eid, rb.eid
        from neighbors ra
        join neighbors rb on ra.eid < rb.eid and ra.relation_key = rb.relation_key and ra.nid = rb.nid
        join live a on a.id = ra.eid
        join live b on b.id = rb.eid
        where ${scoped}::bigint is null or ra.eid = ${scoped} or rb.eid = ${scoped}
        ${vectorBranch}
      )
      select distinct entity_a, entity_b from pairs
      order by entity_a, entity_b
    `.execute(this.db);
    return result.rows.map((row) => ({
      entityA: Number(row.entity_a),
      entityB: Number(row.entity_b),
    }));
  }

  async upsertCandidate(input: UpsertCandidateInput): Promise<"created" | "updated" | "skipped"> {
    // Fail-closed recheck: matching ran outside the lock, so either entity may
    // have been merged/deprecated since its snapshot was read.
    const live = await sql<{ count: number }>`
      select count(*)::int as count from entities
      where id in (${input.entityA}, ${input.entityB})
        and org_id = ${input.orgId} and namespace_id = ${input.namespaceId}
        and merged_into is null
        and status not in ('merged', 'deprecated', 'rejected')
    `.execute(this.db);
    if (live.rows[0]!.count !== 2) return "skipped";
    const existing = await sql<{ id: string; score: string; method: string; status: CandidateStatus }>`
      select id, score, method, status
      from resolution_candidates
      where namespace_id = ${input.namespaceId}
        and entity_a = ${input.entityA} and entity_b = ${input.entityB}
      for update
    `.execute(this.db);
    const row = existing.rows[0];
    const outcome = decideCandidateUpsert(
      row === undefined
        ? undefined
        : { score: Number(row.score), method: row.method, status: row.status },
      { score: input.explanation.score, method: input.explanation.method },
      input.force,
    );
    if (outcome === "skipped") return "skipped";
    const explanation = JSON.stringify(encodeExplanation(input.explanation));
    if (outcome === "created") {
      // The conflict target is the pair; a public_id collision would raise and
      // with 12 base62 chars that is negligible.
      await sql`
        insert into resolution_candidates (
          public_id, org_id, namespace_id, entity_a, entity_b, score, method, status,
          explanation, match_input_hash, matcher_version, model_profile_id, prompt_version
        )
        values (
          ${createId()}, ${input.orgId}, ${input.namespaceId},
          ${input.entityA}, ${input.entityB},
          ${input.explanation.score}, ${input.explanation.method}, 'proposed',
          ${explanation}::jsonb, ${input.explanation.matchInputHash},
          ${input.explanation.matcherVersion}, ${input.explanation.modelProfileId},
          ${input.explanation.promptVersion}
        )
      `.execute(this.db);
      return "created";
    }
    // Accepted rows keep their status; only a forced rejected row revives,
    // and reviving clears the previous human decision audit.
    await sql`
      update resolution_candidates set
        score = ${input.explanation.score},
        method = ${input.explanation.method},
        explanation = ${explanation}::jsonb,
        match_input_hash = ${input.explanation.matchInputHash},
        matcher_version = ${input.explanation.matcherVersion},
        model_profile_id = ${input.explanation.modelProfileId},
        prompt_version = ${input.explanation.promptVersion},
        status = case when status = 'rejected' then 'proposed' else status end,
        decided_by = case when status = 'rejected' then null else decided_by end,
        decided_at = case when status = 'rejected' then null else decided_at end,
        reason = case when status = 'rejected' then null else reason end
      where id = ${Number(row!.id)}
    `.execute(this.db);
    return "updated";
  }

  async markCandidate(
    candidateId: Id,
    status: CandidateStatus,
    decision?: CandidateDecision,
  ): Promise<void> {
    await sql`
      update resolution_candidates set status = ${status}
      ${
        decision === undefined
          ? sql``
          : sql`, decided_by = ${decision.decidedBy}, decided_at = now(), reason = ${decision.reason}`
      }
      where id = ${candidateId}
    `.execute(this.db);
  }

  async setMergedInto(input: {
    entityId: Id;
    canonicalId: Id;
    expectedVersion: number;
  }): Promise<boolean> {
    const result = await sql<{ id: string }>`
      update entities
      set merged_into = ${input.canonicalId}, status = 'merged', version = version + 1, updated_at = now()
      where id = ${input.entityId}
        and version = ${input.expectedVersion}
        and merged_into is null
      returning id
    `.execute(this.db);
    return result.rows.length === 1;
  }

  async insertMerge(audit: MergeAudit): Promise<void> {
    await withPublicIdRetry(async (publicId) => {
      const result = await sql<{ id: string }>`
        insert into entity_merges (
          public_id, org_id, namespace_id, canonical_id, merged_id, merged_by, reason
        )
        values (
          ${publicId}, ${audit.orgId}, ${audit.namespaceId},
          ${audit.canonicalId}, ${audit.mergedId}, ${audit.mergedBy}, ${audit.reason}
        )
        on conflict (public_id) do nothing
        returning id
      `.execute(this.db);
      return result.rows[0]?.id;
    });
  }

  async insertSplit(audit: SplitAudit): Promise<void> {
    await withPublicIdRetry(async (publicId) => {
      const result = await sql<{ id: string }>`
        insert into entity_splits (
          public_id, org_id, namespace_id, source_entity_id, split_ids, operator, reason
        )
        values (
          ${publicId}, ${audit.orgId}, ${audit.namespaceId},
          ${audit.sourceEntityId}, ${sql`${audit.splitIds}`}::bigint[],
          ${audit.operator}, ${audit.reason}
        )
        on conflict (public_id) do nothing
        returning id
      `.execute(this.db);
      return result.rows[0]?.id;
    });
  }

  async findByName(input: {
    namespaceId: Id;
    classId: Id;
    normalizedName: string;
  }): Promise<EntityNameHit[]> {
    const result = await sql<{ id: string; version: number; merged_into: string | null }>`
      select id, version, merged_into
      from entities
      where namespace_id = ${input.namespaceId}
        and class_id = ${input.classId}
        and normalized_name = ${input.normalizedName}
      order by id
    `.execute(this.db);
    return result.rows.map((row) => ({
      id: Number(row.id),
      version: row.version,
      mergedInto: row.merged_into === null ? null : Number(row.merged_into),
    }));
  }
}

export class PostgresResolutionTransactions implements ResolutionTransactions {
  constructor(private readonly db: Db) {}

  run<T>(fn: (scope: ResolutionScope) => Promise<T>): Promise<T> {
    return this.db.transaction().execute(async (trx) =>
      fn({
        resolutions: new PostgresResolutionRepository(trx),
        entities: new PostgresEntityRepository(trx),
      }),
    );
  }

  runExclusive<T>(namespaceId: Id, fn: (scope: ResolutionScope) => Promise<T>): Promise<T> {
    return this.db.transaction().execute(async (trx) => {
      // Distinct key scheme from the migration lock (`hashtext('v3_schema')`).
      await sql`
        select pg_advisory_xact_lock(hashtextextended(${"v3_graph_resolve:" + namespaceId}, 0))
      `.execute(trx);
      return fn({
        resolutions: new PostgresResolutionRepository(trx),
        entities: new PostgresEntityRepository(trx),
      });
    });
  }
}
