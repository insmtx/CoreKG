import {
  assertAuthRef,
  assertConnectorUrl,
  defaultTransport,
  escapeSingleQuoted,
  getBytes,
  getJsonWith,
  INVALID_UPSTREAM,
  joinUrl,
  tokenHeader,
} from "./http.js";
import {
  INVALID_CONFIG,
  boundedLimit,
  configObject,
  cursorObject,
  optionalString,
  type SourceConnector,
  type SourceItem,
  type SourceTransport,
} from "./types.js";

const GOOGLE_DOC_MIME = "application/vnd.google-apps.document";
const SUPPORTED_MIMES = [GOOGLE_DOC_MIME, "text/plain", "text/markdown", "application/pdf"];

interface GoogleDriveConfig {
  baseUrl: string;
  tokenRef: string;
  folderId: string | undefined;
  query: string | undefined;
  exportMimeType: string;
  auth: Record<string, string>;
}

function driveConfigOf(config: unknown): GoogleDriveConfig {
  const value = configObject(config);
  const baseUrl = assertConnectorUrl(
    optionalString(value, "base_url") ?? "https://www.googleapis.com",
  ).toString();
  const tokenRef = assertAuthRef(value, "token_ref");
  const folderId = optionalString(value, "folder_id");
  const query = optionalString(value, "query");
  const exportMimeType = optionalString(value, "export_mime_type") ?? "text/plain";
  if (exportMimeType !== "text/plain" && exportMimeType !== "text/markdown") {
    throw INVALID_CONFIG("export_mime_type_must_be_text_plain_or_text_markdown");
  }
  return {
    baseUrl,
    tokenRef,
    folderId,
    query,
    exportMimeType,
    auth: tokenHeader(tokenRef),
  };
}

export function createGoogleDriveSourceConnector(
  transport: SourceTransport = defaultTransport(),
): SourceConnector {
  return {
    type: "google_drive",
    validateConfig(config: unknown): void {
      driveConfigOf(config);
    },
    async list(input) {
      const config = driveConfigOf(input.config);
      const cursor = cursorObject(input.cursor);
      const pageToken =
        typeof cursor.pageToken === "string" && cursor.pageToken !== ""
          ? cursor.pageToken
          : undefined;
      const since =
        typeof cursor.since === "string" && cursor.since !== "" ? cursor.since : undefined;
      const max =
        typeof cursor.max === "string" && cursor.max !== "" ? cursor.max : undefined;
      const pageLimit = boundedLimit(input.limit, 100);
      const clauses = [
        "trashed = false",
        `(${SUPPORTED_MIMES.map((mime) => `mimeType = '${mime}'`).join(" or ")})`,
      ];
      if (config.folderId !== undefined) {
        clauses.push(`'${escapeSingleQuoted(config.folderId)}' in parents`);
      }
      if (config.query !== undefined) {
        clauses.push(`(${config.query})`);
      }
      if (since !== undefined) {
        clauses.push(`modifiedTime > '${escapeSingleQuoted(since)}'`);
      }
      const url = joinUrl(config.baseUrl, "drive/v3/files");
      url.searchParams.set("pageSize", String(pageLimit));
      url.searchParams.set(
        "fields",
        "nextPageToken,files(id,name,mimeType,modifiedTime,version)",
      );
      url.searchParams.set("orderBy", "modifiedTime asc");
      url.searchParams.set("q", clauses.join(" and "));
      if (pageToken !== undefined) {
        url.searchParams.set("pageToken", pageToken);
      }
      const json = await getJsonWith(transport, url.toString(), {
        method: "GET",
        headers: config.auth,
      });
      const files = filesOf(json);
      let maxModified = max;
      const fileBase = joinUrl(config.baseUrl, "drive/v3/files");
      const items: SourceItem[] = files.map((raw, index) => {
        const file = recordOf(raw, index);
        const id = file.id;
        if (typeof id !== "string" || id === "") {
          throw INVALID_CONFIG(`item_${index}_missing_id`);
        }
        const mimeType = typeof file.mimeType === "string" ? file.mimeType : "text/plain";
        const modifiedTime =
          typeof file.modifiedTime === "string" ? file.modifiedTime : undefined;
        if (
          modifiedTime !== undefined &&
          (maxModified === undefined || modifiedTime > maxModified)
        ) {
          maxModified = modifiedTime;
        }
        const name = typeof file.name === "string" && file.name !== "" ? file.name : id;
        const revision =
          modifiedTime ??
          (file.version === undefined || file.version === null
            ? undefined
            : String(file.version));
        const downloadUrl = new URL(
          `${encodeURIComponent(id)}`,
          `${fileBase.toString().replace(/\/$/, "")}/`,
        );
        downloadUrl.searchParams.set("alt", "media");
        const exportUrl = new URL(
          `${encodeURIComponent(id)}/export`,
          `${fileBase.toString().replace(/\/$/, "")}/`,
        );
        exportUrl.searchParams.set("mimeType", config.exportMimeType);
        return {
          externalId: id,
          title: name,
          ...(revision === undefined ? {} : { revision }),
          detail: {
            kind: "google_drive",
            downloadUrl: downloadUrl.toString(),
            ...(mimeType === GOOGLE_DOC_MIME
              ? { exportUrl: exportUrl.toString(), exportMimeType: config.exportMimeType }
              : {}),
            mimeType,
            authRef: config.tokenRef,
          },
        };
      });
      const nextPageToken =
        typeof (json as Record<string, unknown>).nextPageToken === "string" &&
        (json as Record<string, unknown>).nextPageToken !== ""
          ? ((json as Record<string, unknown>).nextPageToken as string)
          : undefined;
      if (nextPageToken !== undefined) {
        return {
          items,
          nextCursor: {
            pageToken: nextPageToken,
            ...(since === undefined ? {} : { since }),
            ...(maxModified === undefined ? {} : { max: maxModified }),
          },
          exhausted: false,
        };
      }
      const finalSince = maxModified ?? since;
      return {
        items,
        nextCursor: finalSince === undefined ? null : { since: finalSince },
        exhausted: true,
      };
    },
    async fetch(item) {
      if (item.content !== undefined) {
        return {
          bytes: Buffer.from(item.content, "utf8"),
          mime: item.mimeType ?? "text/plain",
          ...(item.revision === undefined ? {} : { revision: item.revision }),
        };
      }
      const detail = item.detail;
      if (detail === undefined || detail.kind !== "google_drive") {
        throw INVALID_CONFIG("google_drive_item_detail_required");
      }
      const headers = tokenHeader(detail.authRef);
      if (detail.mimeType === GOOGLE_DOC_MIME) {
        if (detail.exportUrl === undefined) {
          throw INVALID_CONFIG("google_drive_export_url_required");
        }
        const fetched = await getBytes(transport, detail.exportUrl, headers);
        return {
          bytes: fetched.bytes,
          mime: detail.exportMimeType ?? (fetched.mime || "text/plain"),
          ...(item.revision === undefined ? {} : { revision: item.revision }),
        };
      }
      if (
        detail.mimeType !== "text/plain" &&
        detail.mimeType !== "text/markdown" &&
        detail.mimeType !== "application/pdf"
      ) {
        throw INVALID_CONFIG(`google_drive_mime_unsupported:${detail.mimeType}`);
      }
      const fetched = await getBytes(transport, detail.downloadUrl, headers);
      return {
        bytes: fetched.bytes,
        mime: detail.mimeType,
        ...(item.revision === undefined ? {} : { revision: item.revision }),
      };
    },
  };
}

function filesOf(json: unknown): unknown[] {
  if (typeof json !== "object" || json === null) {
    throw INVALID_UPSTREAM("response_files_missing");
  }
  const files = (json as Record<string, unknown>).files;
  if (files === undefined) {
    return [];
  }
  if (!Array.isArray(files)) {
    throw INVALID_UPSTREAM("response_files_missing");
  }
  return files;
}

function recordOf(raw: unknown, index: number): Record<string, unknown> {
  if (typeof raw !== "object" || raw === null) {
    throw INVALID_UPSTREAM(`item_${index}_must_be_object`);
  }
  return raw as Record<string, unknown>;
}

export const googleDriveSourceConnector = createGoogleDriveSourceConnector();
