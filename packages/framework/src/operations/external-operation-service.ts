import { AppError } from "../errors/app-error.js";
import { withTransaction } from "../db/transaction.js";
import { createId } from "../id/public-id.js";
import type { Db } from "../db/client.js";
import { PostgresExternalOperationRepository } from "./postgres-external-operation.repository.js";
import {
  ExternalOperationUnknownError,
  type ExternalOperation,
  type ExternalOperationClaimResult,
  type ExternalOperationContext,
  type ExternalOperationExecuteOptions,
  type ExternalOperationListInput,
} from "./types.js";

export interface ExternalOperationServiceDeps {
  db: Db;
  repository?: PostgresExternalOperationRepository;
  now?: () => Date;
  /** Lease duration for a claimed external operation; default 5 minutes. */
  leaseMs?: number;
}

type InternalClaim =
  | { kind: "claimed"; operation: ExternalOperation }
  | { kind: "succeeded"; operation: ExternalOperation }
  | { kind: "unknown"; operation: ExternalOperation | undefined };

/** Idempotency and reconciliation ledger for external side effects. */
export class ExternalOperationService {
  private readonly repository: PostgresExternalOperationRepository;
  private readonly now: () => Date;
  private readonly leaseMs: number;

  constructor(private readonly deps: ExternalOperationServiceDeps) {
    this.repository = deps.repository ?? new PostgresExternalOperationRepository(deps.db);
    this.now = deps.now ?? (() => new Date());
    this.leaseMs = deps.leaseMs ?? 5 * 60 * 1000;
  }

  async execute<T>(
    input: ExternalOperationContext,
    action: () => Promise<T>,
    options: ExternalOperationExecuteOptions = {},
  ): Promise<T> {
    const outcome = await this.claimInternal(input);
    if (outcome.kind === "succeeded") {
      return outcome.operation.resultReference as T;
    }
    if (outcome.kind === "unknown") {
      throw new ExternalOperationUnknownError(`${input.operationType} result unknown`, {
        operationKey: input.operationKey,
      });
    }

    let result: T;
    try {
      result = await action();
    } catch (error) {
      if (error instanceof ExternalOperationUnknownError) {
        await this.markUnknown({
          orgId: input.orgId,
          operationKey: input.operationKey,
          error: error.message,
        });
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      if (options.onError === "failed") {
        await this.markFailed({
          orgId: input.orgId,
          operationKey: input.operationKey,
          error: message,
        });
        throw error;
      }
      await this.markUnknown({
        orgId: input.orgId,
        operationKey: input.operationKey,
        error: message,
      });
      throw new ExternalOperationUnknownError(message, {
        cause: error,
        operationKey: input.operationKey,
      });
    }

    await this.complete({
      orgId: input.orgId,
      operationKey: input.operationKey,
      resultReference: result,
    });
    return result;
  }

  async claim(input: ExternalOperationContext): Promise<ExternalOperationClaimResult> {
    const outcome = await this.claimInternal(input);
    if (outcome.kind === "unknown") {
      throw new ExternalOperationUnknownError(`${input.operationType} result unknown`, {
        operationKey: input.operationKey,
      });
    }
    return outcome;
  }

  async complete(input: {
    orgId: number;
    operationKey: string;
    resultReference: unknown;
  }): Promise<ExternalOperation> {
    return withTransaction(this.deps.db, async (trx) => {
      const updated = await this.repository.markSucceeded(
        trx,
        input.orgId,
        input.operationKey,
        input.resultReference,
      );
      if (updated === undefined) {
        throw new AppError(
          "external_operation_not_running",
          409,
          "external_operation_not_running",
        );
      }
      return updated;
    });
  }

  async fail(input: {
    orgId: number;
    operationKey: string;
    error: string;
  }): Promise<ExternalOperation> {
    return this.markFailed(input);
  }

  async markFailed(input: {
    orgId: number;
    operationKey: string;
    error: string;
  }): Promise<ExternalOperation> {
    return withTransaction(this.deps.db, async (trx) => {
      const updated = await this.repository.markFailed(
        trx,
        input.orgId,
        input.operationKey,
        input.error,
      );
      if (updated === undefined) {
        throw new AppError(
          "external_operation_not_running",
          409,
          "external_operation_not_running",
        );
      }
      return updated;
    });
  }

  async markUnknown(input: {
    orgId: number;
    operationKey: string;
    error: string;
  }): Promise<ExternalOperation> {
    return withTransaction(this.deps.db, async (trx) => {
      const updated = await this.repository.markUnknown(
        trx,
        input.orgId,
        input.operationKey,
        input.error,
      );
      if (updated === undefined) {
        throw new AppError(
          "external_operation_not_running",
          409,
          "external_operation_not_running",
        );
      }
      return updated;
    });
  }

  async reconcile(input: {
    orgId: number;
    operationKey: string;
    status: "succeeded" | "failed";
    resultReference?: unknown;
    error?: string;
  }): Promise<ExternalOperation> {
    return withTransaction(this.deps.db, async (trx) => {
      const existing = await this.repository.lockByKey(trx, input.orgId, input.operationKey);
      if (existing === undefined) {
        throw new AppError(
          "external_operation_not_found",
          404,
          "external_operation_not_found",
        );
      }
      if (existing.status !== "unknown" && existing.status !== "failed") {
        throw new AppError(
          "external_operation_not_unknown",
          409,
          "external_operation_not_unknown",
        );
      }
      const updated = await this.repository.reconcile(
        trx,
        input.orgId,
        input.operationKey,
        input.status,
        input.status === "succeeded" ? input.resultReference : null,
        input.status === "succeeded" ? "" : (input.error ?? "reconciled_failed"),
      );
      if (updated === undefined) {
        throw new AppError(
          "external_operation_not_found",
          404,
          "external_operation_not_found",
        );
      }
      return updated;
    });
  }

  async findByKey(input: {
    orgId: number;
    operationKey: string;
  }): Promise<ExternalOperation | undefined> {
    return this.repository.findByKey(input.orgId, input.operationKey);
  }

  async listUnknown(input: ExternalOperationListInput): Promise<ExternalOperation[]> {
    const limit = Math.min(Math.max(input.limit ?? 100, 1), 500);
    return this.repository.listUnknown({ ...input, limit });
  }

  private async claimInternal(input: ExternalOperationContext): Promise<InternalClaim> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await withTransaction(this.deps.db, async (trx) => {
          const existing = await this.repository.lockByKey(
            trx,
            input.orgId,
            input.operationKey,
          );
          const leaseExpiresAt = new Date(
            this.now().getTime() + (input.leaseMs ?? this.leaseMs),
          );
          if (existing === undefined) {
            const operation = await this.repository.insertRunning(trx, {
              publicId: createId(),
              orgId: input.orgId,
              namespaceId: input.namespaceId,
              pipelineRunId: input.pipelineRunId ?? null,
              stepId: input.stepId ?? null,
              operationType: input.operationType,
              operationKey: input.operationKey,
              requestHash: input.requestHash,
              leaseExpiresAt,
            });
            return { kind: "claimed", operation };
          }
          if (
            existing.requestHash !== input.requestHash ||
            existing.operationType !== input.operationType
          ) {
            throw new AppError(
              "external_operation_conflict",
              409,
              "external_operation_conflict",
            );
          }
          if (existing.status === "succeeded") {
            return { kind: "succeeded", operation: existing };
          }
          if (existing.status === "unknown") {
            return { kind: "unknown", operation: existing };
          }
          if (existing.status === "failed") {
            const retried = await this.repository.retryFailed(
              trx,
              existing.id,
              leaseExpiresAt,
            );
            if (retried === undefined) {
              throw new AppError(
                "external_operation_conflict",
                409,
                "external_operation_conflict",
              );
            }
            return { kind: "claimed", operation: retried };
          }
          if (
            existing.leaseExpiresAt !== null &&
            existing.leaseExpiresAt.getTime() > this.now().getTime()
          ) {
            throw new AppError(
              "external_operation_in_progress",
              409,
              "external_operation_in_progress",
            );
          }
          const expired = await this.repository.markUnknownFromRunning(
            trx,
            existing.id,
            "lease_expired",
          );
          return { kind: "unknown", operation: expired };
        });
      } catch (error) {
        if (isUniqueViolation(error) && attempt < 2) {
          continue;
        }
        throw error;
      }
    }
    throw new AppError("external_operation_conflict", 409, "external_operation_conflict");
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "23505"
  );
}
