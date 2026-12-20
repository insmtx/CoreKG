import { AppError } from "@corekg/framework";
import { MEDIA_KINDS, type ListFilesInput, type MediaKind, type StorageFile } from "@corekg/storage";
import {
  SENSITIVITY_LEVELS,
  type AuthorizerPrincipal,
  type SensitivityGate,
  type SensitivityLevel,
} from "@corekg/permission";
import {
  QUERY_DEFAULT_TIMEOUT_MS,
  QUERY_MAX_BYTES,
  QUERY_MAX_ROWS,
  truncateResult,
  type QueryExecutionInput,
  type QueryExecutionResult,
  type QueryPrincipal,
  type QuerySourceDescriptor,
  type QuerySourcePort,
} from "../../domain/query.js";

/** Structural slice of storage FileService the adapter needs. */
export interface FileListPort {
  listFiles(input: ListFilesInput): Promise<StorageFile[]>;
}

export interface ObjectFilesSourceDeps {
  files: FileListPort;
  sensitivity: Pick<SensitivityGate, "readScope">;
}

const COLUMNS = [
  "file_id",
  "filename",
  "mime_type",
  "media_kind",
  "size_bytes",
  "sensitivity",
  "created_at",
];

const DEFAULT_LIMIT = 50;
const OPTION_LIMIT_MAX = 1000;
const FILENAME_MAX = 512;

const INVALID_PARAMS = (): AppError => new AppError("invalid_params", 400, "invalid_params");
const sourceFailed = (): AppError => new AppError("query_source_failed", 502, "query_source_failed");

interface FileQueryOptions {
  filename?: string;
  mediaKind?: MediaKind;
  sensitivity?: SensitivityLevel;
  limit?: number;
  offset?: number;
}

const inSet = (list: readonly string[], value: unknown): boolean =>
  typeof value === "string" && list.includes(value);

/** input.input carries named options `{ filename?, media_kind?, sensitivity?, limit?, offset? }`. */
function parseOptions(raw: Record<string, unknown> | undefined): FileQueryOptions {
  if (raw === undefined) return {};
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw INVALID_PARAMS();
  for (const key of Object.keys(raw)) {
    if (!["filename", "media_kind", "sensitivity", "limit", "offset"].includes(key)) {
      throw INVALID_PARAMS();
    }
  }
  const out: FileQueryOptions = {};
  const filename = raw["filename"];
  if (filename !== undefined) {
    if (typeof filename !== "string" || filename === "" || filename.length > FILENAME_MAX) {
      throw INVALID_PARAMS();
    }
    out.filename = filename;
  }
  if (raw["media_kind"] !== undefined) {
    if (!inSet(MEDIA_KINDS, raw["media_kind"])) throw INVALID_PARAMS();
    out.mediaKind = raw["media_kind"] as MediaKind;
  }
  if (raw["sensitivity"] !== undefined) {
    if (!inSet(SENSITIVITY_LEVELS, raw["sensitivity"])) throw INVALID_PARAMS();
    out.sensitivity = raw["sensitivity"] as SensitivityLevel;
  }
  const limit = raw["limit"];
  if (limit !== undefined) {
    if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > OPTION_LIMIT_MAX) {
      throw INVALID_PARAMS();
    }
    out.limit = limit;
  }
  const offset = raw["offset"];
  if (offset !== undefined) {
    if (typeof offset !== "number" || !Number.isInteger(offset) || offset < 0) throw INVALID_PARAMS();
    out.offset = offset;
  }
  return out;
}

const mapPrincipal = (principal: QueryPrincipal): AuthorizerPrincipal => ({
  kind: principal.kind,
  userId: principal.userId,
  orgId: principal.orgId,
  ...(principal.apiKeyId === undefined ? {} : { apiKeyId: principal.apiKeyId }),
  ...(principal.sysRole === undefined ? {} : { sysRole: principal.sysRole }),
});

const emptyResult = (elapsedMs: number): QueryExecutionResult => ({
  columns: [...COLUMNS],
  rows: [],
  rowCount: 0,
  bytesReturned: 0,
  truncated: false,
  elapsedMs,
});

/**
 * Federated-query adapter over object-file metadata: lists rows readable
 * through SensitivityGate.readScope with the predicate pushed into
 * FileService.listFiles. It never opens objects or issues download URLs.
 */
export class ObjectFilesSource implements QuerySourcePort {
  readonly kind = "object_files" as const;

  constructor(private readonly deps: ObjectFilesSourceDeps) {}

  async describe(input: {
    orgId: number;
    namespaceId: number;
    sourcePublicId: string;
  }): Promise<QuerySourceDescriptor> {
    return {
      kind: this.kind,
      sourcePublicId: input.sourcePublicId,
      displayName: "Object files",
      capabilities: {},
      limits: { maxRows: QUERY_MAX_ROWS, maxBytes: QUERY_MAX_BYTES, timeoutMs: QUERY_DEFAULT_TIMEOUT_MS },
    };
  }

  async execute(input: QueryExecutionInput): Promise<QueryExecutionResult> {
    const options = parseOptions(input.input);
    const started = Date.now();
    const scope = await this.deps.sensitivity.readScope({
      principal: mapPrincipal(input.principal),
      namespaceId: input.namespaceId,
      action: "read",
    });
    // Optional single-level filter: anything outside the scope returns empty
    // without querying; restricted keeps only explicitly allowed ids unless
    // the scope already grants the level outright (sys_admin).
    let sensitivityLevels = scope.levels;
    let restrictedAllowIds = scope.restrictedAllowIds;
    if (options.sensitivity !== undefined) {
      if (options.sensitivity === "restricted") {
        sensitivityLevels = scope.levels.includes("restricted") ? ["restricted"] : [];
        restrictedAllowIds = scope.restrictedAllowIds;
      } else {
        if (!scope.levels.includes(options.sensitivity)) {
          return emptyResult(Math.max(0, Date.now() - started));
        }
        sensitivityLevels = [options.sensitivity];
        restrictedAllowIds = [];
      }
    }
    let files: StorageFile[];
    try {
      files = await this.deps.files.listFiles({
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        sensitivityLevels,
        restrictedAllowIds,
        ...(options.filename === undefined ? {} : { filename: options.filename }),
        ...(options.mediaKind === undefined ? {} : { mediaKind: options.mediaKind }),
        limit: Math.min(options.limit ?? DEFAULT_LIMIT, input.limits.maxRows),
        offset: options.offset ?? 0,
      });
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw sourceFailed();
    }
    const rows = files.map((file) => [
      file.publicId,
      file.filename,
      file.mimeType,
      file.mediaKind,
      String(file.sizeBytes),
      file.sensitivity,
      file.createdAt.toISOString(),
    ]);
    return truncateResult(
      {
        columns: [...COLUMNS],
        rows,
        rowCount: rows.length,
        bytesReturned: 0,
        truncated: false,
        elapsedMs: Math.max(0, Date.now() - started),
      },
      input.limits,
    );
  }
}
