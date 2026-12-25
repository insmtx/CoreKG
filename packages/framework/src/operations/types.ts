import { createHash } from "node:crypto";

export const EXTERNAL_OPERATION_STATUSES = [
  "running",
  "succeeded",
  "failed",
  "unknown",
] as const;
export type ExternalOperationStatus = (typeof EXTERNAL_OPERATION_STATUSES)[number];

export interface ExternalOperation {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  pipelineRunId: number | null;
  stepId: number | null;
  operationType: string;
  operationKey: string;
  requestHash: string;
  status: ExternalOperationStatus;
  resultReference: unknown;
  error: string;
  attempts: number;
  leaseExpiresAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  completedAt: Date | null;
}

export interface ExternalOperationContext {
  orgId: number;
  namespaceId: number;
  operationType: string;
  operationKey: string;
  requestHash: string;
  pipelineRunId?: number;
  stepId?: number;
  leaseMs?: number;
}

export type ExternalOperationClaimResult =
  | { kind: "claimed"; operation: ExternalOperation }
  | { kind: "succeeded"; operation: ExternalOperation };

export interface ExternalOperationExecuteOptions {
  /** Default "unknown": result uncertainty is the safe assumption for external writes. */
  onError?: "unknown" | "failed";
}

export interface ExternalOperationListInput {
  orgId: number;
  namespaceId?: number;
  pipelineRunId?: number;
  limit?: number;
}

/** Marks a failure whose external side effect may already have happened. */
export class ExternalOperationUnknownError extends Error {
  readonly code = "external_operation_unknown";
  readonly operationKey: string | undefined;

  constructor(message = "external_operation_unknown", options?: { cause?: unknown; operationKey?: string }) {
    super(message, options);
    this.name = "ExternalOperationUnknownError";
    this.operationKey = options?.operationKey;
  }
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stableValue);
  }
  if (value !== null && typeof value === "object" && !(value instanceof Date)) {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, stableValue(record[key])]),
    );
  }
  return value;
}

/** Stable SHA-256 request fingerprint used to reject key reuse with changed input. */
export function externalRequestHash(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(stableValue(value) ?? null))
    .digest("hex");
}
