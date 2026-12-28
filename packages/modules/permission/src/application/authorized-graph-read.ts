import type { AuthenticatedCaller, Id, ResourceType } from "@corekg/shared";
import { AppError } from "@corekg/framework";
import type { Authorizer, AuthorizerPrincipal } from "./authorizer.js";
import type { ReadFilter } from "./ports.js";

/**
 * Module-private brand. Not exported, so no other module can name the symbol or
 * construct a value of the public type; runtime trust is enforced by the WeakMap
 * below regardless of the type-level brand.
 */
const brand = Symbol("AuthorizedGraphReadContext");

/**
 * Trusted server-side capability to read the graph in one namespace. Only
 * `createGraphReadContextAuthority` can produce it; the constructor and the
 * internal `ReadFilter`/permission version are never exposed to callers.
 */
export type AuthorizedGraphReadContext = {
  readonly [brand]: true;
  readonly __brand: "AuthorizedGraphReadContext";
  readonly orgId: Id;
  readonly namespaceId: Id;
  readonly caller: AuthenticatedCaller;
  readonly resourceTypes: readonly ResourceType[];
};

export interface GraphReadContextAuthority {
  /** Authorizes namespace read, then mints a capability bound to that caller/space. */
  issue(input: {
    caller: AuthenticatedCaller;
    namespaceId: Id;
    resourceTypes: ResourceType[];
  }): Promise<AuthorizedGraphReadContext>;
  /**
   * Fail-closed gate: returns the internal `ReadFilter` only for a genuine issued
   * capability whose org/namespace and permission version still match. Any
   * missing/forged/tampered/cross-namespace/stale context throws 403.
   */
  verify(ctx: unknown, expected: { orgId: Id; namespaceId: Id }): ReadFilter;
}

interface GraphReadRecord {
  orgId: Id;
  namespaceId: Id;
  caller: AuthenticatedCaller;
  readFilter: ReadFilter;
  permissionVersion: number;
  resourceTypes: readonly ResourceType[];
}

function invalidContext(): AppError {
  return new AppError("permission_denied", 403, "graph_read_context_invalid");
}

function principalOf(caller: AuthenticatedCaller): AuthorizerPrincipal {
  return {
    kind: caller.apiKeyId === undefined ? "user" : "api_key",
    userId: caller.userId,
    orgId: caller.orgId,
    ...(caller.apiKeyId === undefined ? {} : { apiKeyId: caller.apiKeyId }),
    ...(caller.sysRole === undefined ? {} : { sysRole: caller.sysRole }),
  };
}

function scopeKey(orgId: Id, namespaceId: Id, caller: AuthenticatedCaller): string {
  const subject = caller.apiKeyId === undefined ? `u${caller.userId}` : `k${caller.apiKeyId}`;
  return `${orgId}:${namespaceId}:${subject}`;
}

/**
 * The single constructor/verifier of {@link AuthorizedGraphReadContext}. Real
 * context lives in a module-private WeakMap keyed by the issued object, so a
 * forged literal, `Object.create({})`, a spread copy or a tampered caller can
 * never look up a record. Permission version is per caller+namespace and is
 * rotated when a later `issue` observes revocation, invalidating stale contexts.
 */
export function createGraphReadContextAuthority(deps: {
  readFilter: ReadFilter;
  authorize: Authorizer;
}): GraphReadContextAuthority {
  const records = new WeakMap<object, GraphReadRecord>();
  const scopeVersions = new Map<string, number>();

  return {
    async issue({ caller, namespaceId, resourceTypes }) {
      const key = scopeKey(caller.orgId, namespaceId, caller);
      try {
        await deps.authorize.require({
          principal: principalOf(caller),
          action: "read",
          resourceType: "space",
          resourceId: namespaceId,
          namespaceId,
        });
      } catch (error) {
        // Observed revocation: rotate this scope's version so every previously
        // issued context fails closed until it is re-issued.
        scopeVersions.set(key, (scopeVersions.get(key) ?? 0) + 1);
        throw error;
      }
      const permissionVersion = scopeVersions.get(key) ?? 0;
      const snapshot = Object.freeze({ ...caller });
      const ctx = Object.freeze({
        [brand]: true,
        __brand: "AuthorizedGraphReadContext",
        orgId: caller.orgId,
        namespaceId,
        caller: snapshot,
        resourceTypes: Object.freeze([...resourceTypes]),
      }) as AuthorizedGraphReadContext;
      records.set(ctx, {
        orgId: caller.orgId,
        namespaceId,
        caller: snapshot,
        readFilter: deps.readFilter,
        permissionVersion,
        resourceTypes,
      });
      return ctx;
    },

    verify(ctx, expected) {
      const record =
        typeof ctx === "object" && ctx !== null ? records.get(ctx) : undefined;
      if (record === undefined) throw invalidContext();
      if (record.orgId !== expected.orgId || record.namespaceId !== expected.namespaceId) {
        throw invalidContext();
      }
      const current =
        scopeVersions.get(scopeKey(record.orgId, record.namespaceId, record.caller)) ?? 0;
      if (record.permissionVersion !== current) throw invalidContext();
      return record.readFilter;
    },
  };
}
