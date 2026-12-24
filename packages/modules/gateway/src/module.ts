import { getRequestContext, type Db, type ModuleDefinition } from "@corekg/framework";
import type { FastifyRequest } from "fastify";
import { GatewayService } from "./application/gateway-service.js";
import { bucketForPath } from "./domain/quota.js";
import { PostgresGatewayRepository } from "./infrastructure/postgres-gateway.repository.js";

/** Structural match for the tenancy authenticator; keeps the module independent. */
export interface GatewayCaller {
  orgId: number;
  apiKeyId?: number;
  namespaceId?: number;
}

export interface GatewayAuthenticator {
  authenticate(request: FastifyRequest): Promise<void>;
  principalOf(request: FastifyRequest): GatewayCaller;
}

export interface GatewayModuleDeps {
  /** Built from the module db at register time; a function keeps one instance. */
  authenticator: (db: Db) => GatewayAuthenticator;
  /** Requests allowed per key per bucket in one window. Defaults from env, then 600. */
  rateLimit?: number;
  /** Window length in seconds. Defaults from env, then 60. */
  windowSeconds?: number;
}

interface CallState {
  startedAt: number;
  orgId: number;
  apiKeyId: number;
  namespaceId: number;
}

const SKIP_PREFIXES = ["/v3/auth/", "/v3/bootstrap", "/v3/bootstrap/", "/healthz"];

/** Only keyed `/v3` and public `/api` traffic is metered; login and health stay unthrottled. */
function shouldSkip(path: string): boolean {
  if (!path.startsWith("/v3/") && !path.startsWith("/api/")) return true;
  return SKIP_PREFIXES.some((prefix) => path.startsWith(prefix));
}

function positiveEnv(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function contextNamespaceId(): number {
  const context = getRequestContext();
  const parsed = Number(context?.namespaceId);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 0;
}

export function createGatewayModule(deps: GatewayModuleDeps): ModuleDefinition {
  const calls = new WeakMap<FastifyRequest, CallState>();

  return {
    name: "gateway",
    register(app, context) {
      if (context.db === undefined) {
        context.logger.warn("gateway module skipped: DATABASE_URL is not set");
        return;
      }
      const env = process.env;
      const service = new GatewayService({
        repository: new PostgresGatewayRepository(context.db),
        rateLimit: deps.rateLimit ?? positiveEnv(env.GATEWAY_RATE_LIMIT, 600),
        windowSeconds: deps.windowSeconds ?? positiveEnv(env.GATEWAY_RATE_WINDOW_SECONDS, 60),
      });
      const authenticator = deps.authenticator(context.db);

      app.addHook("onRequest", async (request) => {
        const path = request.url.split("?")[0] ?? request.url;
        if (shouldSkip(path)) return;
        try {
          await authenticator.authenticate(request);
        } catch {
          // The route's own preHandler owns the 401; nothing keyed to meter here.
          return;
        }
        const caller = authenticator.principalOf(request);
        if (caller.apiKeyId === undefined) return;
        const state: CallState = {
          startedAt: Date.now(),
          orgId: caller.orgId,
          apiKeyId: caller.apiKeyId,
          namespaceId: caller.namespaceId ?? contextNamespaceId(),
        };
        calls.set(request, state);
        await service.checkApiKey({
          orgId: state.orgId,
          apiKeyId: state.apiKeyId,
          bucket: bucketForPath(request.method, path),
        });
      });

      app.addHook("onResponse", async (request, reply) => {
        const state = calls.get(request);
        if (state === undefined) return;
        calls.delete(request);
        try {
          const namespaceId = contextNamespaceId() || state.namespaceId;
          await service.recordCall({
            orgId: state.orgId,
            namespaceId,
            apiKeyId: state.apiKeyId,
            method: request.method,
            path: request.url.split("?")[0] ?? request.url,
            status: reply.statusCode,
            latencyMs: Date.now() - state.startedAt,
            traceId: getRequestContext()?.traceId ?? "",
          });
        } catch (error) {
          request.log.warn({ err: error }, "gateway call log write failed");
        }
      });
    },
  };
}
