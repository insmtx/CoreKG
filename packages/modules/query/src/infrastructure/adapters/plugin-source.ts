import { AppError } from "@corekg/framework";
import type { PluginServiceDirectory, PluginServiceInvoker } from "@corekg/plugin";
import {
  QUERY_DEFAULT_TIMEOUT_MS,
  QUERY_MAX_BYTES,
  QUERY_MAX_ROWS,
  truncateResult,
  type QueryExecutionInput,
  type QueryExecutionResult,
  type QuerySourceDescriptor,
  type QuerySourcePort,
} from "../../domain/query.js";
import { tableFromJsonValue } from "./saas-api-source.js";

export interface PluginSourceDeps {
  directory: Pick<PluginServiceDirectory, "findActive" | "listQuerySources">;
  invoker: Pick<PluginServiceInvoker, "invoke">;
}

const INVALID_CAPS = (): AppError =>
  new AppError("invalid_source_capabilities", 400, "invalid_source_capabilities");
const SERVICE_NOT_FOUND = (): AppError =>
  new AppError("plugin_service_not_found", 404, "plugin_service_not_found");
const SOURCE_NOT_FOUND = (): AppError =>
  new AppError("plugin_query_source_not_found", 404, "plugin_query_source_not_found");
const QUERY_FAILED = (): AppError => new AppError("plugin_query_failed", 502, "plugin_query_failed");
const INVALID_RESPONSE = (): AppError =>
  new AppError("invalid_plugin_response", 502, "invalid_plugin_response");

/** Same grammar as pluginQuerySourceCapabilitySchema.name. */
const SOURCE_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;
const DEFAULT_PATH = "/query";
const PATH_MAX = 512;

/** Single leading slash, no protocol/backslash/control chars (invoker rule plus a length bound). */
function isSafePath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    path.length > 1 &&
    path.length <= PATH_MAX &&
    path[0] === "/" &&
    !path.startsWith("//") &&
    !path.includes("\\") &&
    !/[\u0000-\u001F\u007F]/.test(path)
  );
}

/**
 * Federated-query adapter over registered plugin services: the source's
 * ownerKey is the plugin key, capabilities.query_source[name] declares the
 * query source, and every call goes through PluginServiceInvoker, which signs,
 * caps and audits it. Plugin errors keep their codes; tokens and bodies stay
 * inside the invoker.
 */
export class PluginSource implements QuerySourcePort {
  readonly kind = "plugin" as const;

  constructor(private readonly deps: PluginSourceDeps) {}

  async describe(input: {
    orgId: number;
    namespaceId: number;
    sourcePublicId: string;
  }): Promise<QuerySourceDescriptor> {
    return {
      kind: this.kind,
      sourcePublicId: input.sourcePublicId,
      displayName: "Plugin query",
      capabilities: {},
      limits: { maxRows: QUERY_MAX_ROWS, maxBytes: QUERY_MAX_BYTES, timeoutMs: QUERY_DEFAULT_TIMEOUT_MS },
    };
  }

  async execute(input: QueryExecutionInput): Promise<QueryExecutionResult> {
    const pluginKey = input.source.ownerKey.trim();
    if (pluginKey === "") {
      throw INVALID_CAPS();
    }
    const capabilities = input.source.capabilities;
    const sourceName = capabilities.source_name;
    if (typeof sourceName !== "string" || !SOURCE_NAME_PATTERN.test(sourceName)) {
      throw INVALID_CAPS();
    }
    const path = capabilities.path ?? DEFAULT_PATH;
    if (!isSafePath(path)) {
      throw INVALID_CAPS();
    }
    const active = await this.deps.directory.findActive({
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      pluginKey,
    });
    if (!active) {
      throw SERVICE_NOT_FOUND();
    }
    // The directory validates every declaration against
    // pluginQuerySourceCapabilitySchema and drops mismatches, so a skipped
    // lookup here is the same 404 as a schema-invalid capability (R9).
    const declarations = await this.deps.directory.listQuerySources({
      orgId: input.orgId,
      namespaceId: input.namespaceId,
    });
    const capability = declarations.find(
      (item) => item.pluginKey === pluginKey && item.capability.name === sourceName,
    )?.capability;
    if (capability === undefined) {
      throw SOURCE_NOT_FOUND();
    }
    const timeoutMs = Math.min(input.limits.timeoutMs, capability.limits?.timeout_ms ?? input.limits.timeoutMs);
    const maxBytes = Math.min(input.limits.maxBytes, capability.limits?.max_bytes ?? input.limits.maxBytes);
    const started = Date.now();
    // Invoker AppErrors (plugin_timeout, plugin_response_too_large, ...) pass
    // through with their codes; it audits, so this adapter adds no records.
    const outcome = await this.deps.invoker.invoke({
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      pluginKey,
      path,
      body: { query: input.query, params: input.params, input: input.input },
      timeoutMs,
      maxBytes,
    });
    if (outcome.status < 200 || outcome.status >= 300) {
      throw QUERY_FAILED();
    }
    const table = tableFromJsonValue(outcome.body);
    if (table === null) {
      throw INVALID_RESPONSE();
    }
    return truncateResult(
      {
        columns: table.columns,
        rows: table.rows,
        rowCount: table.rows.length,
        bytesReturned: 0,
        truncated: false,
        elapsedMs: Math.max(0, Date.now() - started),
      },
      { maxRows: input.limits.maxRows, maxBytes },
    );
  }
}
