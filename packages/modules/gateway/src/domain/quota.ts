export type GatewayBucket = "read" | "write" | "batch";

const READ_PATHS = new Set([
  "/v3/retrieval/query",
  "/v3/context/resolve",
  "/v3/excel/ask",
  "/v3/graph/query",
  "/api/search",
]);

const API_UPLOAD_PATH = /^\/api\/forest\/[^/]+\/file$/;

/**
 * Bulk uploads get their own bucket so a slow import cannot exhaust the
 * per-request rate a normal client relies on.
 */
export function bucketForPath(method: string, path: string): GatewayBucket {
  if (
    method === "POST" &&
    (path === "/v3/documents" ||
      path.startsWith("/v3/documents/import") ||
      API_UPLOAD_PATH.test(path))
  ) {
    return "batch";
  }
  if (method === "GET" || (method === "POST" && READ_PATHS.has(path))) {
    return "read";
  }
  return "write";
}

/** `YYYY-MM-DD`; the quota window is a UTC day. */
export function quotaPeriod(now: Date): string {
  return now.toISOString().slice(0, 10);
}
