import type { ApiError, ErrorCode } from "@corekg/contracts";

export interface ClientOptions {
  /** corekg HTTP origin, e.g. `https://corekg.example.com`. Required. */
  corekgBaseURL: string;
  /** insgraph HTTP origin. Required and never defaulted to corekg. */
  insgraphBaseURL: string;
  apiKey?: string;
  /** Defaults to `v3`; a breaking version is served side by side, never in place. */
  apiVersion?: string;
  timeoutMs?: number;
  trace?: string;
  /** Injectable for tests and non-global fetch runtimes. */
  fetch?: typeof fetch;
}

export type Service = "corekg" | "insgraph";

export interface RequestOptions {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined>;
}

/** Mirrors the HTTP error envelope; `status` is the transport truth. */
export class SdkError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly traceId: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "SdkError";
  }
}

export class CoreKgClient {
  private readonly baseURLs: Record<Service, string>;
  private readonly apiKey: string | undefined;
  private readonly apiVersion: string;
  private readonly timeoutMs: number;
  private readonly trace: string | undefined;
  private readonly doFetch: typeof fetch;

  constructor(options: ClientOptions) {
    this.baseURLs = {
      corekg: requireBaseURL("corekgBaseURL", options.corekgBaseURL),
      insgraph: requireBaseURL("insgraphBaseURL", options.insgraphBaseURL),
    };
    this.apiKey = options.apiKey;
    this.apiVersion = options.apiVersion ?? "v3";
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.trace = options.trace;
    this.doFetch = options.fetch ?? fetch;
  }

  /** One transport for both services; the caller picks the host, never a fallback. */
  async request<T>(service: Service, path: string, options: RequestOptions): Promise<T> {
    return this.send<T>(`/${this.apiVersion}${path}`, service, options);
  }

  /** Public `/api` facade kept outside the `/v3` management surface. */
  async requestApi<T>(path: string, options: RequestOptions): Promise<T> {
    return this.send<T>(`/api${path}`, "corekg", options);
  }

  /** Multipart upload; fetch sets the boundary, so no content-type here. */
  async requestForm<T>(service: Service, path: string, form: FormData): Promise<T> {
    return this.sendForm<T>(`/${this.apiVersion}${path}`, service, form);
  }

  async requestFormApi<T>(path: string, form: FormData): Promise<T> {
    return this.sendForm<T>(`/api${path}`, "corekg", form);
  }

  private async send<T>(path: string, service: Service, options: RequestOptions): Promise<T> {
    const url = new URL(path, this.baseURLs[service]);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const headers: Record<string, string> = { accept: "application/json" };
    if (this.apiKey !== undefined) headers.authorization = `Bearer ${this.apiKey}`;
    if (this.trace !== undefined) headers["x-trace-id"] = this.trace;
    if (options.body !== undefined) headers["content-type"] = "application/json";
    const response = await this.doFetch(url, {
      method: options.method,
      headers,
      signal: AbortSignal.timeout(this.timeoutMs),
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    });
    if (!response.ok) throw await toSdkError(response);
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }

  private async sendForm<T>(path: string, service: Service, form: FormData): Promise<T> {
    const url = new URL(path, this.baseURLs[service]);
    const headers: Record<string, string> = { accept: "application/json" };
    if (this.apiKey !== undefined) headers.authorization = `Bearer ${this.apiKey}`;
    if (this.trace !== undefined) headers["x-trace-id"] = this.trace;
    const response = await this.doFetch(url, {
      method: "POST",
      headers,
      signal: AbortSignal.timeout(this.timeoutMs),
      body: form,
    });
    if (!response.ok) throw await toSdkError(response);
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }
}

function requireBaseURL(name: string, value: string | undefined): string {
  if (value === undefined || value.trim() === "") {
    throw new Error(`${name} is required`);
  }
  return value;
}

async function toSdkError(response: Response): Promise<SdkError> {
  let body: Partial<ApiError> = {};
  try {
    body = (await response.json()) as Partial<ApiError>;
  } catch {
    // Non-JSON gateways still yield a usable error from the status alone.
  }
  return new SdkError(
    response.status,
    body.code ?? statusCode(response.status),
    body.message ?? `request failed with ${response.status}`,
    body.trace_id ?? "",
    body.details,
  );
}

/** Fallback when a proxy returns no envelope. */
function statusCode(status: number): ErrorCode | "conflict" | "unknown" {
  switch (status) {
    case 400:
      return "invalid_argument";
    case 401:
      return "unauthenticated";
    case 403:
      return "permission_denied";
    case 404:
      return "not_found";
    case 409:
      return "conflict";
    case 429:
      return "rate_limited";
    case 501:
      return "not_implemented";
    case 500:
      return "internal";
    default:
      return "unknown";
  }
}
