import { sql } from "kysely";
import { describe, expect, it } from "vitest";
import { AppError } from "@corekg/framework";
import type { AuthenticatedCaller, ResourceType } from "@corekg/shared";
import {
  createGraphReadContextAuthority,
  type AuthorizedGraphReadContext,
  type AuthorizeInput,
  type Authorizer,
  type GraphReadContextAuthority,
  type ReadFilter,
} from "../src/index.js";

const caller: AuthenticatedCaller = { orgId: 100, userId: 300, uinId: 1, employeeId: 1 };
const namespaceId = 200;
const otherNamespaceId = 201;
const otherOrgId = 999;
const resourceTypes: ResourceType[] = ["entity", "relation", "fact"];

/** Server-side filter sentinel; verify must hand back this exact instance. */
const readFilter: ReadFilter = {
  readableSql: () => sql<boolean>`true`,
  readableAnchorSql: () => sql<boolean>`true`,
};

function authorityWith(initiallyAllowed = true) {
  const state = { allowed: initiallyAllowed };
  const calls: AuthorizeInput[] = [];
  const authorize: Authorizer = {
    async require(input) {
      calls.push(input);
      if (!state.allowed) throw new AppError("permission_denied", 403, "space_read_denied");
    },
  };
  const authority = createGraphReadContextAuthority({ readFilter, authorize });
  return { authority, state, calls };
}

const issueInput = { caller, namespaceId, resourceTypes };
const expected = { orgId: caller.orgId, namespaceId };

function expectInvalid(fn: () => unknown): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({
      code: "permission_denied",
      status: 403,
      message: "graph_read_context_invalid",
    });
    return;
  }
  throw new Error("expected verify to throw graph_read_context_invalid");
}

describe("authorized graph read context", () => {
  it("issues a context that verifies and returns the server-side ReadFilter", async () => {
    const { authority } = authorityWith();
    const ctx = await authority.issue(issueInput);
    expect(authority.verify(ctx, expected)).toBe(readFilter);
  });

  it("authorizes namespace read before issuing", async () => {
    const { authority, calls } = authorityWith();
    await authority.issue(issueInput);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      action: "read",
      resourceType: "space",
      resourceId: namespaceId,
      namespaceId,
    });
    expect(calls[0]?.principal).toMatchObject({ kind: "user", userId: caller.userId, orgId: caller.orgId });
  });

  it("propagates authorizer denial at issue time", async () => {
    const { authority } = authorityWith(false);
    await expect(authority.issue(issueInput)).rejects.toMatchObject({ status: 403 });
  });

  it("rejects a forged object literal carrying the public brand and fields", async () => {
    const { authority } = authorityWith();
    const forged = {
      __brand: "AuthorizedGraphReadContext",
      orgId: caller.orgId,
      namespaceId,
      caller,
      resourceTypes,
    };
    expectInvalid(() => authority.verify(forged, expected));
  });

  it("rejects Object.create({}) and other non-issued objects", async () => {
    const { authority } = authorityWith();
    expectInvalid(() => authority.verify(Object.create({}), expected));
    expectInvalid(() => authority.verify({}, expected));
  });

  it("rejects missing or non-object contexts", async () => {
    const { authority } = authorityWith();
    for (const bad of [undefined, null, 42, "ctx", true, Symbol("ctx")]) {
      expectInvalid(() => authority.verify(bad, expected));
    }
  });

  it("rejects a tampered caller (copy with a swapped principal)", async () => {
    const { authority } = authorityWith();
    const ctx = await authority.issue(issueInput);
    const tampered = { ...ctx, caller: { ...caller, userId: 999 } };
    expectInvalid(() => authority.verify(tampered, expected));
    const orgTampered = { ...ctx, caller: { ...caller, orgId: otherOrgId } };
    expectInvalid(() => authority.verify(orgTampered, expected));
  });

  it("rejects cross-namespace reuse", async () => {
    const { authority } = authorityWith();
    const ctx = await authority.issue(issueInput);
    expectInvalid(() => authority.verify(ctx, { orgId: caller.orgId, namespaceId: otherNamespaceId }));
  });

  it("rejects a mismatched expected orgId", async () => {
    const { authority } = authorityWith();
    const ctx = await authority.issue(issueInput);
    expectInvalid(() => authority.verify(ctx, { orgId: otherOrgId, namespaceId }));
  });

  it("rejects a context whose permission version was invalidated by revocation", async () => {
    const { authority, state } = authorityWith();
    const ctx = await authority.issue(issueInput);
    expect(authority.verify(ctx, expected)).toBe(readFilter);

    // Permission is revoked; the next issue observes it and invalidates the scope.
    state.allowed = false;
    await expect(authority.issue(issueInput)).rejects.toMatchObject({ status: 403 });
    expectInvalid(() => authority.verify(ctx, expected));

    // Re-granting and re-issuing yields a fresh, valid context.
    state.allowed = true;
    const renewed = await authority.issue(issueInput);
    expect(authority.verify(renewed, expected)).toBe(readFilter);
  });

  it("keeps contexts for different namespaces independent", async () => {
    const { authority } = authorityWith();
    const a = await authority.issue(issueInput);
    const b = await authority.issue({ caller, namespaceId: otherNamespaceId, resourceTypes });
    expect(authority.verify(a, expected)).toBe(readFilter);
    expect(authority.verify(b, { orgId: caller.orgId, namespaceId: otherNamespaceId })).toBe(readFilter);
    expectInvalid(() => authority.verify(a, { orgId: caller.orgId, namespaceId: otherNamespaceId }));
  });

  it("does not expose readFilter on the context or the issue input (type test)", async () => {
    const { authority } = authorityWith();
    const ctx = await authority.issue(issueInput);
    expect(ctx).not.toHaveProperty("readFilter");
    expect(Object.keys(ctx)).not.toContain("readFilter");

    // Compile-time guards: assigning `true` fails if `readFilter` ever appears.
    type NoReadFilter<T> = "readFilter" extends keyof T ? false : true;
    type IssueInput = Parameters<GraphReadContextAuthority["issue"]>[0];
    const issueInputClean: NoReadFilter<IssueInput> = true;
    const contextClean: NoReadFilter<AuthorizedGraphReadContext> = true;
    expect(issueInputClean).toBe(true);
    expect(contextClean).toBe(true);
  });
});
