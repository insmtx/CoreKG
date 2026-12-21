import type {
  DatabaseRequestAction,
  DatabaseRequestKind,
  DatabaseRequestStatus,
} from "../domain/database-request.js";
import type { Trx } from "./ports.js";

export interface DatabaseQueryRequest {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  connectionId: number | null;
  apiKeyId: number;
  requestKind: DatabaseRequestKind;
  action: DatabaseRequestAction | null;
  reason: string;
  sql: string;
  params: unknown[];
  paramsText: string;
  targetHash: string;
  status: DatabaseRequestStatus;
  answer: unknown | null;
  responseExpiresAt: Date | null;
  resolvedBy: number | null;
  resolvedAt: Date | null;
  consumedAt: Date | null;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface DatabaseRequestView extends DatabaseQueryRequest {
  apiKeyPublicId: string;
  apiKeyName: string;
  connectionPublicId: string | null;
  connectionName: string | null;
}

export interface DatabaseRequestInsertInput {
  publicId: string;
  orgId: number;
  namespaceId: number;
  connectionId: number | null;
  apiKeyId: number;
  requestKind: DatabaseRequestKind;
  action: DatabaseRequestAction | null;
  reason: string;
  sql: string;
  params: unknown[];
  paramsText: string;
  targetHash: string;
  expiresAt: Date;
  now: Date;
}

export interface DatabaseRequestRepository {
  expireStale(trx: Trx, apiKeyId: number, now: Date, responseExpiresAt: Date): Promise<void>;
  countOutstanding(trx: Trx, orgId: number, now: Date): Promise<number>;
  insert(
    trx: Trx,
    input: DatabaseRequestInsertInput,
  ): Promise<DatabaseQueryRequest | undefined>;
  findScope(
    orgId: number,
    namespaceId: number,
    publicId: string,
  ): Promise<DatabaseQueryRequest | undefined>;
  findView(
    orgId: number,
    namespaceId: number,
    publicId: string,
  ): Promise<DatabaseRequestView | undefined>;
  listViews(
    orgId: number,
    namespaceId: number,
    status: DatabaseRequestStatus,
    now: Date,
  ): Promise<DatabaseRequestView[]>;
  claimPending(
    trx: Trx,
    input: {
      orgId: number;
      namespaceId: number;
      publicId: string;
      actorId: number;
      now: Date;
      executingUntil: Date;
    },
  ): Promise<DatabaseQueryRequest | undefined>;
  finish(
    trx: Trx,
    id: number,
    input: {
      status: DatabaseRequestStatus;
      answer: unknown | null;
      responseExpiresAt: Date | null;
      now: Date;
    },
  ): Promise<void>;
  findForApiKey(
    orgId: number,
    apiKeyId: number,
    publicId: string,
  ): Promise<DatabaseQueryRequest | undefined>;
  consumeAnswer(trx: Trx, id: number, now: Date): Promise<boolean>;
  markStaleExecuting(
    trx: Trx,
    input: {
      orgId: number;
      apiKeyId: number;
      publicId: string;
      now: Date;
      answer: unknown;
      responseExpiresAt: Date;
    },
  ): Promise<DatabaseQueryRequest | undefined>;
  invalidateForApiKey(trx: Trx, apiKeyId: number, now: Date): Promise<void>;
  completeAccessRequest(
    trx: Trx,
    input: {
      requestPublicId: string;
      apiKeyId: number;
      connectionId: number;
      now: Date;
    },
  ): Promise<void>;
}
