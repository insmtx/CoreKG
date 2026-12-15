import { sql } from "kysely";
import { createId, type Db } from "@corekg/framework";
import type {
  ConsumeQuotaInput,
  ConsumeRateInput,
  GatewayRepository,
  NewApiCall,
  QuotaDecision,
  RateDecision,
} from "../application/ports.js";

export class PostgresGatewayRepository implements GatewayRepository {
  constructor(private readonly db: Db) {}

  async consumeRate(input: ConsumeRateInput): Promise<RateDecision> {
    const windowStart = new Date(
      Math.floor(input.now.getTime() / input.windowMs) * input.windowMs,
    );
    const result = await sql<{ count: number }>`
      insert into api_rate_windows (org_id, api_key_id, bucket, window_start, count)
      values (${input.orgId}, ${input.apiKeyId}, ${input.bucket}, ${windowStart}, 1)
      on conflict (org_id, api_key_id, bucket, window_start)
        do update set count = api_rate_windows.count + 1
      returning count
    `.execute(this.db);
    const count = Number(result.rows[0]?.count ?? 0);
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((windowStart.getTime() + input.windowMs - input.now.getTime()) / 1000),
    );
    return { allowed: count <= input.limit, retryAfterSeconds, count };
  }

  async consumeQuota(input: ConsumeQuotaInput): Promise<QuotaDecision> {
    const result = await sql<{ updated: string | null; current: string | null }>`
      with attempted as (
        update api_quotas
        set used = used + 1, namespace_id = 0, updated_at = now()
        where org_id = ${input.orgId}
          and space_id = 0
          and coalesce(namespace_id, space_id) = 0
          and period = ${input.period}
          and used < quota_limit
        returning used
      )
      select
        (select used from attempted) as updated,
        (select used from api_quotas
          where org_id = ${input.orgId}
            and space_id = 0
            and coalesce(namespace_id, space_id) = 0
            and period = ${input.period}) as current
    `.execute(this.db);
    const row = result.rows[0];
    const updated = row?.updated ?? null;
    const current = row?.current ?? null;
    if (updated !== null) {
      return { allowed: true, used: Number(updated) };
    }
    if (current === null) {
      return { allowed: true, used: 0 };
    }
    return { allowed: false, used: Number(current) };
  }

  async recordCall(input: NewApiCall): Promise<void> {
    const path = input.path.split("?")[0] ?? input.path;
    const rawNamespaceId = input.namespaceId ?? input.spaceId ?? 0;
    const namespaceId =
      Number.isInteger(rawNamespaceId) && rawNamespaceId > 0 ? rawNamespaceId : 0;
    await sql`
      insert into api_call_logs
        (public_id, org_id, space_id, namespace_id, api_key_id, method, path, status,
         latency_ms, trace_id)
      values (
        ${createId()}, ${input.orgId}, ${namespaceId}, ${namespaceId}, ${input.apiKeyId},
        ${input.method}, ${path.slice(0, 256)}, ${input.status},
        ${input.latencyMs}, ${input.traceId}
      )
    `.execute(this.db);
  }
}
