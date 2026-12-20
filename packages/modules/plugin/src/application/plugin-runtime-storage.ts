/**
 * Structural port for the storage services the plugin runtime routes need
 * (R9): the plugin package never imports `@corekg/storage`; the backend wires
 * the concrete services in. `PluginRuntimePrincipal` is assignable to the
 * principal shape below.
 */
import type { PluginCollectionCreateRequest, PluginRecordQueryRequest } from "@corekg/contracts";

export interface PluginRuntimeStoragePrincipal {
  orgId: number;
  namespaceId: number;
  pluginKey: string;
  tokenId?: string;
}

/** Public file metadata only; the object locator never crosses this boundary. */
export interface RuntimeFile {
  publicId: string;
  filename: string;
  mimeType: string;
  mediaKind: string;
  sizeBytes: number;
  sensitivity: string;
  status: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface RuntimeObjectStream {
  body: AsyncIterable<Uint8Array>;
  contentType: string;
  size: number;
  range?: { start: number; end: number; total: number };
}

export interface RuntimeCollection {
  publicId: string;
  name: string;
  indexedFields: string[];
  quotaRecords: number | null;
  quotaBytes: number | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface RuntimeRecord {
  publicId: string;
  data: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

export interface PluginRuntimeStoragePort {
  putPluginFile(
    principal: PluginRuntimeStoragePrincipal,
    input: {
      filename: string;
      contentType: string;
      mediaKind: string;
      body: AsyncIterable<Uint8Array> | Buffer;
      purpose?: string;
      sensitivity?: string;
      retentionClass?: string;
    },
  ): Promise<RuntimeFile>;
  getPluginFile(principal: PluginRuntimeStoragePrincipal, publicId: string): Promise<RuntimeFile>;
  listPluginFiles(
    principal: PluginRuntimeStoragePrincipal,
    filter?: { limit?: number; offset?: number },
  ): Promise<RuntimeFile[]>;
  openPluginFile(
    principal: PluginRuntimeStoragePrincipal,
    publicId: string,
    range?: { start: number; end?: number },
  ): Promise<RuntimeObjectStream>;
  deletePluginFile(principal: PluginRuntimeStoragePrincipal, publicId: string): Promise<void>;
  getQuota(
    orgId: number,
    namespaceId: number,
    pluginKey: string,
  ): Promise<{ maxBytes: number; maxRecords: number }>;
  createCollection(
    principal: PluginRuntimeStoragePrincipal,
    input: PluginCollectionCreateRequest,
  ): Promise<RuntimeCollection>;
  listCollections(principal: PluginRuntimeStoragePrincipal): Promise<RuntimeCollection[]>;
  deleteCollection(principal: PluginRuntimeStoragePrincipal, collectionPublicId: string): Promise<void>;
  putRecord(
    principal: PluginRuntimeStoragePrincipal,
    collectionPublicId: string,
    recordPublicId: string | undefined,
    data: unknown,
  ): Promise<RuntimeRecord>;
  queryRecords(
    principal: PluginRuntimeStoragePrincipal,
    collectionPublicId: string,
    query: PluginRecordQueryRequest,
  ): Promise<{ items: RuntimeRecord[]; limit: number; offset: number; nextOffset: number | null }>;
  deleteRecord(
    principal: PluginRuntimeStoragePrincipal,
    collectionPublicId: string,
    recordPublicId: string,
  ): Promise<void>;
}
