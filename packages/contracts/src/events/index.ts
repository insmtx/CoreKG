/**
 * Integration event envelope. Every cross-process event carries a schema
 * marker, a version, an idempotency key, the producing trace id and a retry
 * policy, so consumers can deduplicate and retry without private knowledge.
 */
export interface IntegrationEvent<T> {
  id: string;
  type: string;
  schema: string;
  version: number;
  occurred_at: string;
  trace_id: string;
  idempotency_key: string;
  retry: {
    attempts: number;
    backoff_ms: number;
  };
  payload: T;
}
