import { createHmac } from "node:crypto";
import {
  AppError,
  createId,
  withTransaction,
  writeAuditLog,
  type Db,
} from "@corekg/framework";
import type { PluginServiceRecord } from "../domain/plugin-service.js";
import type { PluginServiceRepository } from "./ports.js";

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const MAX_BYTES_CAP = 10 * 1024 * 1024;

export interface PluginServiceInvokeInput {
  orgId: number;
  namespaceId: number;
  pluginKey: string;
  path: string;
  body: unknown;
  timeoutMs?: number;
  maxBytes?: number;
}

export interface PluginServiceInvokeResult {
  status: number;
  body: unknown;
  elapsedMs: number;
}

export interface PluginServiceInvokerDeps {
  db: Db;
  repository: Pick<PluginServiceRepository, "findActive" | "findAny">;
  callbackSecret: string;
  fetch?: typeof fetch;
  now?: () => Date;
}

const invalid = (message: string): AppError => new AppError("invalid_argument", 400, message);

function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { name?: string }).name === "AbortError"
  );
}

interface Outcome {
  serviceId: number | null;
  status: number;
  elapsedMs: number;
  responseBytes: number;
  errorCode?: string;
}

/**
 * Calls a registered plugin service over HTTP (design §6.1). Every outcome past
 * input validation is audited (`plugin.service.invoked`) with metadata only: the
 * request/response bodies, the callback secret and raw headers never persist.
 */
export class PluginServiceInvoker {
  private readonly fetchFn: typeof fetch;
  private readonly now: () => Date;

  constructor(private readonly deps: PluginServiceInvokerDeps) {
    this.fetchFn = deps.fetch ?? ((...args) => globalThis.fetch(...args));
    this.now = deps.now ?? (() => new Date());
  }

  async invoke(input: PluginServiceInvokeInput): Promise<PluginServiceInvokeResult> {
    const pluginKey = this.validate(input);
    const rawBody = JSON.stringify(input.body);
    if (rawBody === undefined) {
      throw invalid("invalid_body");
    }
    const start = Date.now();

    let service: PluginServiceRecord | undefined;
    service = await this.deps.repository.findActive({
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      pluginKey,
    });
    if (service === undefined) {
      service = await this.deps.repository.findAny({
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        pluginKey,
      });
      const code = service?.status === "disabled" ? "plugin_disabled" : "plugin_service_not_found";
      await this.audit(input, {
        serviceId: service?.id ?? null,
        status: 0,
        elapsedMs: Math.max(0, Date.now() - start),
        responseBytes: 0,
        errorCode: code,
      });
      throw code === "plugin_disabled"
        ? new AppError("plugin_disabled", 409, "plugin_disabled")
        : new AppError("plugin_service_not_found", 404, "plugin_service_not_found");
    }

    if (typeof this.deps.callbackSecret !== "string" || this.deps.callbackSecret.trim() === "") {
      await this.audit(input, {
        serviceId: service.id,
        status: 0,
        elapsedMs: Math.max(0, Date.now() - start),
        responseBytes: 0,
        errorCode: "plugin_callback_secret_missing",
      });
      throw new AppError(
        "plugin_callback_secret_missing",
        500,
        "plugin_callback_secret_missing",
      );
    }

    let target: URL;
    try {
      const base = new URL(service.endpoint);
      target = new URL(input.path, base);
      if (target.origin !== base.origin || target.pathname + target.search !== input.path) {
        throw invalid("invalid_path");
      }
    } catch (error) {
      await this.audit(input, {
        serviceId: service.id,
        status: 0,
        elapsedMs: Math.max(0, Date.now() - start),
        responseBytes: 0,
        errorCode: "invalid_path",
      });
      throw error;
    }

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, input.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    try {
      const response = await this.fetchFn(target, {
        method: "POST",
        headers: this.headers(pluginKey, input, rawBody),
        body: rawBody,
        redirect: "manual",
        signal: controller.signal,
      });

      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel().catch(() => undefined);
        throw new AppError("plugin_redirect", 502, "plugin_redirect");
      }

      const { text, bytes } = await readCapped(response, input.maxBytes ?? DEFAULT_MAX_BYTES);
      const elapsedMs = Math.max(0, Date.now() - start);
      await this.audit(input, {
        serviceId: service.id,
        status: response.status,
        elapsedMs,
        responseBytes: bytes,
      });
      return { status: response.status, body: parseBody(text), elapsedMs };
    } catch (error) {
      const elapsedMs = Math.max(0, Date.now() - start);
      const mapped = mapInvokeError(error, timedOut);
      await this.audit(input, {
        serviceId: service.id,
        status: 0,
        elapsedMs,
        responseBytes: 0,
        errorCode: mapped.code,
      });
      throw mapped;
    } finally {
      clearTimeout(timer);
    }
  }

  private validate(input: PluginServiceInvokeInput): string {
    if (
      !Number.isInteger(input.orgId) ||
      input.orgId <= 0 ||
      !Number.isInteger(input.namespaceId) ||
      input.namespaceId <= 0
    ) {
      throw invalid("invalid_namespace");
    }
    const key = typeof input.pluginKey === "string" ? input.pluginKey.trim() : "";
    if (key === "" || key.length > 128 || /\s/.test(key)) {
      throw invalid("invalid_plugin_key");
    }
    if (!isSafePath(input.path)) {
      throw invalid("invalid_path");
    }
    const timeoutMs = input.timeoutMs;
    if (
      timeoutMs !== undefined &&
      (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS)
    ) {
      throw invalid("invalid_timeout");
    }
    const maxBytes = input.maxBytes;
    if (
      maxBytes !== undefined &&
      (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_BYTES_CAP)
    ) {
      throw invalid("invalid_max_bytes");
    }
    return key;
  }

  private headers(pluginKey: string, input: PluginServiceInvokeInput, rawBody: string): Record<string, string> {
    const timestamp = String(Math.floor(this.now().getTime() / 1000));
    const signature = createHmac("sha256", this.deps.callbackSecret)
      .update(`${timestamp}\nPOST\n${input.path}\n${rawBody}`)
      .digest("hex");
    return {
      "content-type": "application/json",
      "X-CoreKG-Org-Id": String(input.orgId),
      "X-CoreKG-Namespace-Id": String(input.namespaceId),
      "X-CoreKG-Plugin-Key": pluginKey,
      "X-CoreKG-Request-Id": createId(),
      "X-CoreKG-Timestamp": timestamp,
      "X-CoreKG-Signature": signature,
    };
  }

  /** Best-effort metadata audit; a not-found lookup still has a valid org to key on. */
  private audit(input: PluginServiceInvokeInput, outcome: Outcome): Promise<void> {
    return withTransaction(this.deps.db, (trx) =>
      writeAuditLog(trx, {
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        actorId: null,
        action: "plugin.service.invoked",
        resourceType: "plugin_service",
        resourceId: outcome.serviceId,
        after: {
          plugin_key: input.pluginKey,
          path: input.path,
          status: outcome.status,
          elapsed_ms: outcome.elapsedMs,
          response_bytes: outcome.responseBytes,
          ...(outcome.errorCode === undefined ? {} : { error_code: outcome.errorCode }),
        },
      }),
    );
  }
}

/** Single leading slash, no protocol/backslash/control chars; `//x` and `\` are rejected. */
function isSafePath(path: unknown): path is string {
  if (typeof path !== "string" || path === "" || path[0] !== "/") {
    return false;
  }
  if (path.startsWith("//") || path.includes("\\") || /[\u0000-\u001F\u007F]/.test(path)) {
    return false;
  }
  return true;
}

/** Streams the response, cancelling and throwing once the byte cap is exceeded. */
async function readCapped(
  response: Response,
  maxBytes: number,
): Promise<{ text: string; bytes: number }> {
  const reader = response.body?.getReader();
  if (reader === undefined) {
    return { text: "", bytes: 0 };
  }
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done === true) {
      break;
    }
    if (value === undefined) {
      continue;
    }
    bytes += value.byteLength;
    if (bytes > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new AppError("plugin_response_too_large", 502, "plugin_response_too_large");
    }
    chunks.push(value);
  }
  return { text: Buffer.concat(chunks).toString("utf8"), bytes };
}

function parseBody(text: string): unknown {
  if (text === "") {
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Normalises a thrown value into an AppError, keeping AppErrors untouched. */
function mapInvokeError(error: unknown, timedOut: boolean): AppError {
  if (error instanceof AppError) {
    return error;
  }
  if (timedOut || isAbortError(error)) {
    return new AppError("plugin_timeout", 504, "plugin_timeout");
  }
  return new AppError("plugin_request_failed", 502, "plugin_request_failed");
}
