import * as http from "node:http";
import * as https from "node:https";

export const DEFAULT_ELASTICSEARCH_INDEX = "ke_test_v3";

export interface ElasticsearchClientOptions {
  url: string;
  username?: string | undefined;
  password?: string | undefined;
  apiKey?: string | undefined;
  timeoutMs?: number | undefined;
  /** False allows self-signed test certificates via ES_TLS_REJECT_UNAUTHORIZED=false. */
  rejectUnauthorized?: boolean | undefined;
}

export interface ElasticsearchRequestOptions {
  refresh?: boolean | undefined;
}

export interface ElasticsearchConfig {
  url: string;
  username?: string | undefined;
  password?: string | undefined;
  apiKey?: string | undefined;
  timeoutMs: number;
  rejectUnauthorized: boolean;
  index: string;
  refresh: boolean;
}

function trimmed(value: string | undefined): string | undefined {
  const result = value?.trim();
  return result === undefined || result === "" ? undefined : result;
}

export function resolveElasticsearchConfig(
  env: NodeJS.ProcessEnv = process.env,
): ElasticsearchConfig | undefined {
  const url = trimmed(env.ES_URL);
  if (url === undefined) {
    return undefined;
  }
  const timeout = Number(env.ES_TIMEOUT_MS);
  return {
    url: url.replace(/\/+$/, ""),
    username: trimmed(env.ES_USERNAME),
    password: trimmed(env.ES_PASSWORD),
    apiKey: trimmed(env.ES_API_KEY),
    timeoutMs: Number.isFinite(timeout) && timeout > 0 ? timeout : 3_000,
    rejectUnauthorized: env.ES_TLS_REJECT_UNAUTHORIZED?.trim().toLowerCase() !== "false",
    index: trimmed(env.ES_INDEX) ?? DEFAULT_ELASTICSEARCH_INDEX,
    refresh: env.ES_REFRESH?.trim().toLowerCase() !== "false",
  };
}

export function createElasticsearchClient(
  env: NodeJS.ProcessEnv = process.env,
): ElasticsearchClient | undefined {
  const config = resolveElasticsearchConfig(env);
  if (config === undefined) {
    return undefined;
  }
  return new ElasticsearchClient(config);
}

export class ElasticsearchClient {
  private readonly baseUrl: URL;
  private readonly timeoutMs: number;
  private readonly rejectUnauthorized: boolean;

  constructor(private readonly options: ElasticsearchClientOptions) {
    this.baseUrl = new URL(options.url);
    this.timeoutMs = options.timeoutMs ?? 3_000;
    this.rejectUnauthorized = options.rejectUnauthorized ?? true;
  }

  async search<T = unknown>(index: string, body: unknown): Promise<T> {
    return this.request<T>("POST", `/${encodeURIComponent(index)}/_search`, body);
  }

  async bulk(
    index: string,
    operations: unknown[],
    options: ElasticsearchRequestOptions = {},
  ): Promise<void> {
    if (operations.length === 0) {
      return;
    }
    const refresh = options.refresh === undefined ? "false" : String(options.refresh);
    const ndjson = `${operations.map((operation) => JSON.stringify(operation)).join("\n")}\n`;
    const response = await this.request<{ errors?: boolean; items?: unknown[] }>(
      "POST",
      `/${encodeURIComponent(index)}/_bulk?refresh=${refresh}`,
      ndjson,
      { contentType: "application/x-ndjson" },
    );
    if (response.errors === true) {
      const failed = Array.isArray(response.items)
        ? response.items.find((item) => {
            if (typeof item !== "object" || item === null) return false;
            const value = Object.values(item)[0] as { error?: unknown } | undefined;
            return value?.error !== undefined;
          })
        : undefined;
      throw new Error(`elasticsearch bulk failed: ${JSON.stringify(failed ?? response.items)}`);
    }
  }

  async deleteByQuery(
    index: string,
    query: unknown,
    options: ElasticsearchRequestOptions = {},
  ): Promise<void> {
    const refresh = options.refresh === undefined ? "true" : String(options.refresh);
    await this.request(
      "POST",
      `/${encodeURIComponent(index)}/_delete_by_query?conflicts=proceed&refresh=${refresh}`,
      { query },
    );
  }

  private request<T>(
    method: string,
    path: string,
    body?: unknown,
    options: { contentType?: string } = {},
  ): Promise<T> {
    const url = new URL(this.baseUrl.toString());
    url.pathname = `${url.pathname.replace(/\/+$/, "")}${path.split("?")[0]}`;
    url.search = path.includes("?") ? path.slice(path.indexOf("?")) : "";
    const payload =
      body === undefined
        ? undefined
        : Buffer.from(typeof body === "string" ? body : JSON.stringify(body), "utf8");
    const headers: Record<string, string> = {
      accept: "application/json",
      ...(payload === undefined
        ? {}
        : { "content-type": options.contentType ?? "application/json" }),
    };
    if (payload !== undefined) {
      headers["content-length"] = String(payload.byteLength);
    }
    if (this.options.apiKey !== undefined) {
      headers.authorization = `ApiKey ${this.options.apiKey}`;
    } else if (this.options.username !== undefined) {
      const credentials = `${this.options.username}:${this.options.password ?? ""}`;
      headers.authorization = `Basic ${Buffer.from(credentials, "utf8").toString("base64")}`;
    }
    const transport = url.protocol === "https:" ? https : http;
    return new Promise<T>((resolve, reject) => {
      const request = transport.request(
        url,
        {
          method,
          headers,
          timeout: this.timeoutMs,
          ...(url.protocol === "https:" ? { rejectUnauthorized: this.rejectUnauthorized } : {}),
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            let parsed: unknown;
            try {
              parsed = text === "" ? {} : JSON.parse(text);
            } catch {
              parsed = text;
            }
            if (response.statusCode === undefined || response.statusCode >= 400) {
              reject(
                new Error(
                  `elasticsearch ${method} ${path} failed: HTTP ${response.statusCode} ${text.slice(0, 300)}`,
                ),
              );
              return;
            }
            resolve(parsed as T);
          });
        },
      );
      request.on("timeout", () => {
        request.destroy(new Error(`elasticsearch ${method} ${path} timed out`));
      });
      request.on("error", (error) => {
        reject(error);
      });
      if (payload !== undefined) {
        request.write(payload);
      }
      request.end();
    });
  }
}
