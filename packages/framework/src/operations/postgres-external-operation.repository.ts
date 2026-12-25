import { sql, type Transaction } from "kysely";
import type { Database, Db } from "../db/client.js";
import type { ExternalOperation, ExternalOperationStatus } from "./types.js";

type Trx = Transaction<Database>;

interface OperationRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  pipeline_run_id: string | null;
  step_id: string | null;
  operation_type: string;
  operation_key: string;
  request_hash: string;
  status: ExternalOperationStatus;
  result_reference: unknown;
  error: string;
  attempts: number;
  lease_expires_at: Date | null;
  created_at: Date;
  updated_at: Date;
  completed_at: Date | null;
}

const operationOf = (row: OperationRow): ExternalOperation => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id),
  pipelineRunId: row.pipeline_run_id === null ? null : Number(row.pipeline_run_id),
  stepId: row.step_id === null ? null : Number(row.step_id),
  operationType: row.operation_type,
  operationKey: row.operation_key,
  requestHash: row.request_hash,
  status: row.status,
  resultReference: row.result_reference,
  error: row.error,
  attempts: row.attempts,
  leaseExpiresAt: row.lease_expires_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  completedAt: row.completed_at,
});

export class PostgresExternalOperationRepository {
  constructor(private readonly db: Db) {}

  async lockByKey(
    trx: Trx,
    orgId: number,
    operationKey: string,
  ): Promise<ExternalOperation | undefined> {
    const result = await sql<OperationRow>`
      select * from external_operations
      where org_id = ${orgId} and operation_key = ${operationKey}
      for update
    `.execute(trx);
    return result.rows[0] === undefined ? undefined : operationOf(result.rows[0]);
  }

  async insertRunning(
    trx: Trx,
    input: {
      publicId: string;
      orgId: number;
      namespaceId: number;
      pipelineRunId: number | null;
      stepId: number | null;
      operationType: string;
      operationKey: string;
      requestHash: string;
      leaseExpiresAt: Date;
    },
  ): Promise<ExternalOperation> {
    const result = await sql<OperationRow>`
      insert into external_operations (
        public_id, org_id, namespace_id, pipeline_run_id, step_id,
        operation_type, operation_key, request_hash, status, attempts, lease_expires_at
      ) values (
        ${input.publicId}, ${input.orgId}, ${input.namespaceId}, ${input.pipelineRunId},
        ${input.stepId}, ${input.operationType}, ${input.operationKey}, ${input.requestHash},
        'running', 1, ${input.leaseExpiresAt}
      )
      returning *
    `.execute(trx);
    return operationOf(result.rows[0]!);
  }

  async retryFailed(
    trx: Trx,
    id: number,
    leaseExpiresAt: Date,
  ): Promise<ExternalOperation | undefined> {
    const result = await sql<OperationRow>`
      update external_operations set
        status = 'running', attempts = attempts + 1, error = '',
        lease_expires_at = ${leaseExpiresAt}, completed_at = null, updated_at = now()
      where id = ${id} and status = 'failed'
      returning *
    `.execute(trx);
    return result.rows[0] === undefined ? undefined : operationOf(result.rows[0]);
  }

  async markUnknownFromRunning(
    trx: Trx,
    id: number,
    error: string,
  ): Promise<ExternalOperation | undefined> {
    const result = await sql<OperationRow>`
      update external_operations set
        status = 'unknown', error = ${error}, lease_expires_at = null, updated_at = now()
      where id = ${id} and status = 'running'
      returning *
    `.execute(trx);
    return result.rows[0] === undefined ? undefined : operationOf(result.rows[0]);
  }

  async markSucceeded(
    trx: Trx,
    orgId: number,
    operationKey: string,
    resultReference: unknown,
  ): Promise<ExternalOperation | undefined> {
    const result = await sql<OperationRow>`
      update external_operations set
        status = 'succeeded', result_reference = ${JSON.stringify(resultReference ?? null)}::jsonb,
        error = '', lease_expires_at = null, completed_at = now(), updated_at = now()
      where org_id = ${orgId} and operation_key = ${operationKey} and status = 'running'
      returning *
    `.execute(trx);
    return result.rows[0] === undefined ? undefined : operationOf(result.rows[0]);
  }

  async markFailed(
    trx: Trx,
    orgId: number,
    operationKey: string,
    error: string,
  ): Promise<ExternalOperation | undefined> {
    const result = await sql<OperationRow>`
      update external_operations set
        status = 'failed', error = ${error}, lease_expires_at = null,
        completed_at = now(), updated_at = now()
      where org_id = ${orgId} and operation_key = ${operationKey} and status = 'running'
      returning *
    `.execute(trx);
    return result.rows[0] === undefined ? undefined : operationOf(result.rows[0]);
  }

  async markUnknown(
    trx: Trx,
    orgId: number,
    operationKey: string,
    error: string,
  ): Promise<ExternalOperation | undefined> {
    const result = await sql<OperationRow>`
      update external_operations set
        status = 'unknown', error = ${error}, lease_expires_at = null, updated_at = now()
      where org_id = ${orgId} and operation_key = ${operationKey} and status = 'running'
      returning *
    `.execute(trx);
    return result.rows[0] === undefined ? undefined : operationOf(result.rows[0]);
  }

  async reconcile(
    trx: Trx,
    orgId: number,
    operationKey: string,
    status: "succeeded" | "failed",
    resultReference: unknown,
    error: string,
  ): Promise<ExternalOperation | undefined> {
    const result = await sql<OperationRow>`
      update external_operations set
        status = ${status},
        result_reference = ${JSON.stringify(resultReference ?? null)}::jsonb,
        error = ${error}, lease_expires_at = null,
        completed_at = now(), updated_at = now()
      where org_id = ${orgId} and operation_key = ${operationKey} and status in ('unknown', 'failed')
      returning *
    `.execute(trx);
    return result.rows[0] === undefined ? undefined : operationOf(result.rows[0]);
  }

  async findByKey(orgId: number, operationKey: string): Promise<ExternalOperation | undefined> {
    const result = await sql<OperationRow>`
      select * from external_operations
      where org_id = ${orgId} and operation_key = ${operationKey}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : operationOf(result.rows[0]);
  }

  async listUnknown(input: {
    orgId: number;
    namespaceId?: number;
    pipelineRunId?: number;
    limit: number;
  }): Promise<ExternalOperation[]> {
    const namespaceFilter = input.namespaceId ?? null;
    const runFilter = input.pipelineRunId ?? null;
    const result = await sql<OperationRow>`
      select * from external_operations
      where org_id = ${input.orgId} and status = 'unknown'
        and (${namespaceFilter}::bigint is null or namespace_id = ${namespaceFilter})
        and (${runFilter}::bigint is null or pipeline_run_id = ${runFilter})
      order by id asc
      limit ${input.limit}
    `.execute(this.db);
    return result.rows.map(operationOf);
  }
}
