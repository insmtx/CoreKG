import { AppError, assertPublicHttpUrl, isHttpUrl } from "@corekg/framework";

const MAX_REDIRECTS = 3;
const SEARCH_RESPONSE_MAX_BYTES = 512_000;
const DEFAULT_SEARCH_TIMEOUT_MS = 15_000;
const DEFAULT_FETCH_TIMEOUT_MS = 15_000;
const DEFAULT_FETCH_MAX_BYTES = 262_144;
const DEFAULT_FETCH_MAX_CHARS = 8_000;
const SOURCE_REF_PATTERN = /^SOURCE_[A-Z0-9_]+$/;

export interface WebSearchResultItem {
  title: string;
  url: string;
  snippet: string;
}

export interface WebFetchResult {
  url: string;
  title: string;
  text: string;
  truncated: boolean;
}

export interface WebTools {
  search(input: {
    query: string;
    config: unknown;
    signal?: AbortSignal;
  }): Promise<{ results: WebSearchResultItem[] }>;

  fetch(input: {
    url: string;
    config: unknown;
    signal?: AbortSignal;
  }): Promise<WebFetchResult>;
}

export interface CreateWebToolsOptions {
  /** Injectable for tests; defaults to global fetch. */
  fetch?: typeof fetch;
  /** Injectable for tests; defaults to process.env for SOURCE_* secret refs. */
  env?: NodeJS.ProcessEnv;
}

/** Configurable search + SSRF-safe public web fetch, shared by agent tool extensions. */
export function createWebTools(options: CreateWebToolsOptions = {}): WebTools {
  const fetchFn = options.fetch ?? globalThis.fetch;
  const env = options.env ?? process.env;

  const search: WebTools["search"] = async ({ query, config, signal }) => {
    const value = configRecord(config);
    const endpoint = stringOption(value, "endpoint");
    if (endpoint === undefined || !isHttpUrl(endpoint, { allowPrivate: true })) {
      throw new AppError("web_search_not_configured", 400, "web_search_not_configured");
    }
    const trimmedQuery = query.trim();
    if (trimmedQuery === "" || trimmedQuery.length > 256) {
      throw new AppError("invalid_argument", 400, "query_invalid");
    }
    const maxResults = intOption(value, "max_results", 5, 1, 10);
    const timeoutMs = intOption(value, "timeout_ms", DEFAULT_SEARCH_TIMEOUT_MS, 1_000, 30_000);
    const apiKey = apiKeyFrom(value.api_key_ref, env);
    const timed = timeoutSignal(signal, timeoutMs);

    let response: Response;
    try {
      response = await fetchFn(endpoint, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          ...(apiKey === undefined ? {} : { authorization: `Bearer ${apiKey}` }),
        },
        body: JSON.stringify({ query: trimmedQuery, max_results: maxResults }),
        redirect: "error",
        signal: timed.signal,
      });
    } catch (error) {
      throw fetchFailure(error, signal, timed, "web_search");
    }
    if (!response.ok) {
      await cancelBody(response);
      throw new AppError("web_search_failed", 502, `web_search_upstream_status_${response.status}`);
    }
    let text: string;
    try {
      text = (await readBounded(response, SEARCH_RESPONSE_MAX_BYTES)).bytes.toString("utf8");
    } catch (error) {
      throw fetchFailure(error, signal, timed, "web_search");
    }
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new AppError("web_search_failed", 502, "web_search_invalid_response");
    }
    if (!isRecord(payload) || !Array.isArray(payload.results)) {
      throw new AppError("web_search_failed", 502, "web_search_invalid_response");
    }
    const results: WebSearchResultItem[] = [];
    for (const item of payload.results) {
      if (results.length >= maxResults) {
        break;
      }
      if (!isRecord(item)) {
        continue;
      }
      const url = typeof item.url === "string" ? item.url.trim() : "";
      if (url === "") {
        continue;
      }
      try {
        assertPublicHttpUrl(url);
      } catch {
        continue;
      }
      const title = typeof item.title === "string" ? item.title.trim() : "";
      const snippet =
        typeof item.snippet === "string"
          ? item.snippet
          : typeof item.content === "string"
            ? item.content
            : "";
      results.push({
        title: truncate(title === "" ? url : title, 300),
        url,
        snippet: truncate(snippet.trim(), 500),
      });
    }
    return { results };
  };

  const fetchPage: WebTools["fetch"] = async ({ url, config, signal }) => {
    const value = configRecord(config);
    const timeoutMs = intOption(value, "timeout_ms", DEFAULT_FETCH_TIMEOUT_MS, 1_000, 30_000);
    const maxBytes = intOption(value, "max_bytes", DEFAULT_FETCH_MAX_BYTES, 1_024, 1_048_576);
    const maxChars = intOption(value, "max_chars", DEFAULT_FETCH_MAX_CHARS, 100, 50_000);
    let current = assertPublicHttpUrl(url).toString();
    const timed = timeoutSignal(signal, timeoutMs);

    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      let response: Response;
      try {
        response = await fetchFn(current, {
          method: "GET",
          redirect: "manual",
          signal: timed.signal,
        });
      } catch (error) {
        throw fetchFailure(error, signal, timed, "web_fetch");
      }
      if (isRedirect(response.status)) {
        const location = response.headers.get("location");
        await cancelBody(response);
        if (location === null || location === "") {
          throw new AppError("web_fetch_failed", 502, "redirect_without_location");
        }
        let next: string;
        try {
          next = new URL(location, current).toString();
        } catch {
          throw new AppError("web_fetch_failed", 502, "invalid_redirect_location");
        }
        current = assertPublicHttpUrl(next).toString();
        continue;
      }
      if (!response.ok) {
        await cancelBody(response);
        throw new AppError("web_fetch_failed", 502, `web_fetch_upstream_status_${response.status}`);
      }
      const mime = (response.headers.get("content-type") ?? "text/html")
        .split(";")[0]!
        .trim()
        .toLowerCase();
      if (!isTextMime(mime)) {
        await cancelBody(response);
        throw new AppError("web_fetch_failed", 415, "web_fetch_unsupported_content_type");
      }
      let page: { bytes: Buffer; truncated: boolean };
      try {
        page = await readBounded(response, maxBytes);
      } catch (error) {
        throw fetchFailure(error, signal, timed, "web_fetch");
      }
      const html = mime === "text/html" || mime === "application/xhtml+xml";
      const rawText = page.bytes.toString("utf8").replace(/\u0000/g, "");
      const extracted = html ? htmlToText(rawText) : rawText.trim();
      const truncated = page.truncated || extracted.length > maxChars;
      return {
        url: current,
        title: html ? truncate(extractTitle(rawText), 300) : "",
        text: extracted.slice(0, maxChars),
        truncated,
      };
    }
    throw new AppError("web_fetch_failed", 502, "too_many_redirects");
  };

  return { search, fetch: fetchPage };
}

function configRecord(config: unknown): Record<string, unknown> {
  if (config === undefined || config === null) {
    return {};
  }
  if (typeof config !== "object" || Array.isArray(config)) {
    throw new AppError("invalid_argument", 400, "web_tool_config_invalid");
  }
  return config as Record<string, unknown>;
}

function stringOption(config: Record<string, unknown>, key: string): string | undefined {
  const value = config[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string" || value.trim() === "") {
    throw new AppError("invalid_argument", 400, `${key}_invalid`);
  }
  return value.trim();
}

function intOption(
  config: Record<string, unknown>,
  key: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const value = config[key];
  if (value === undefined) {
    return fallback;
  }
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new AppError("invalid_argument", 400, `${key}_invalid`);
  }
  return value;
}

function apiKeyFrom(ref: unknown, env: NodeJS.ProcessEnv): string | undefined {
  if (ref === undefined) {
    return undefined;
  }
  if (typeof ref !== "string" || !SOURCE_REF_PATTERN.test(ref)) {
    throw new AppError("invalid_argument", 400, "api_key_ref_invalid");
  }
  const secret = env[ref]?.trim();
  if (secret === undefined || secret === "") {
    throw new AppError("web_search_not_configured", 400, "web_search_secret_not_configured");
  }
  return secret;
}

function timeoutSignal(
  external: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; timedOut: () => boolean } {
  const timeout = AbortSignal.timeout(timeoutMs);
  return {
    signal: external === undefined ? timeout : AbortSignal.any([external, timeout]),
    timedOut: () => timeout.aborted && external?.aborted !== true,
  };
}

function fetchFailure(
  _error: unknown,
  external: AbortSignal | undefined,
  timed: { timedOut: () => boolean },
  code: "web_search" | "web_fetch",
): AppError | Error {
  if (external?.aborted === true) {
    const error = new Error("aborted");
    error.name = "AbortError";
    return error;
  }
  if (timed.timedOut()) {
    return new AppError(`${code}_timeout`, 504, `${code}_timeout`);
  }
  return new AppError(`${code}_failed`, 502, `${code}_failed`);
}

async function readBounded(
  response: Response,
  maxBytes: number,
): Promise<{ bytes: Buffer; truncated: boolean }> {
  if (response.body === null) {
    return { bytes: Buffer.alloc(0), truncated: false };
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (total + value.byteLength > maxBytes) {
        const remaining = maxBytes - total;
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          total += remaining;
        }
        truncated = true;
        await reader.cancel().catch(() => undefined);
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)), total);
  return { bytes, truncated };
}

async function cancelBody(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

function isTextMime(mime: string): boolean {
  return (
    mime === "" ||
    mime.startsWith("text/") ||
    mime === "application/json" ||
    mime === "application/xml" ||
    mime === "application/xhtml+xml"
  );
}

function truncate(value: string, maxLength: number): string {
  return value.length > maxLength ? value.slice(0, maxLength) : value;
}

function extractTitle(html: string): string {
  const match = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  return match?.[1] === undefined ? "" : decodeEntities(match[1]).replace(/\s+/g, " ").trim();
}

function htmlToText(html: string): string {
  const withoutBlocks = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, " ");
  const withBreaks = withoutBlocks
    .replace(/<br\b[^>]*>/gi, "\n")
    .replace(/<\/(?:p|div|li|tr|h[1-6]|section|article|blockquote)\s*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  return decodeEntities(withBreaks)
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, raw: string) => {
    if (raw.startsWith("#")) {
      const hex = raw[1] === "x" || raw[1] === "X";
      const code = hex ? Number.parseInt(raw.slice(2), 16) : Number.parseInt(raw.slice(1), 10);
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    }
    return NAMED_ENTITIES[raw.toLowerCase()] ?? match;
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
