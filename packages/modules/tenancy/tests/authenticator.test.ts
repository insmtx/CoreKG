import { describe, expect, it } from "vitest";
import type { FastifyRequest } from "fastify";
import type { Db } from "@corekg/framework";
import { getRequestContext, runWithRequestContext } from "@corekg/framework";
import type { AuthenticatedCaller } from "@corekg/shared";
import type { Principal } from "../src/domain/auth.js";
import { createAuthenticator } from "../src/interfaces/authentication.js";
import { createTenancyAuthenticator } from "../src/index.js";

const request = (authorization?: string): FastifyRequest =>
  ({ headers: authorization === undefined ? {} : { authorization } }) as FastifyRequest;

const principal: Principal = {
  kind: "user",
  userId: 7,
  orgId: 3,
  uinId: 11,
  employeeId: 5,
  sysRole: "sys_admin",
  orgPublicId: "org000000001",
  userPublicId: "usr000000001",
};

describe("createAuthenticator", () => {
  it("rejects a request with no Authorization header", async () => {
    const auth = createAuthenticator({ authenticate: async () => principal });
    await expect(auth.authenticate(request())).rejects.toMatchObject({
      code: "unauthenticated",
      status: 401,
    });
  });

  it("rejects a header without the Bearer prefix", async () => {
    const auth = createAuthenticator({ authenticate: async () => principal });
    await expect(auth.authenticate(request("Basic abc"))).rejects.toMatchObject({
      code: "unauthenticated",
      status: 401,
    });
  });

  it("propagates a 401 from the credential check", async () => {
    const auth = createAuthenticator({
      authenticate: async () => {
        throw Object.assign(new Error("unauthenticated"), { code: "unauthenticated", status: 401 });
      },
    });
    await expect(auth.authenticate(request("Bearer expired"))).rejects.toMatchObject({
      code: "unauthenticated",
      status: 401,
    });
  });

  it("exposes the resolved principal after authentication", async () => {
    const auth = createAuthenticator({ authenticate: async () => principal });
    const req = request("Bearer good");
    await auth.authenticate(req);
    const caller: AuthenticatedCaller = auth.principalOf(req);
    expect(caller).toMatchObject({ orgId: 3, userId: 7, uinId: 11, employeeId: 5 });
  });

  it("rejects principalOf before authenticate", () => {
    const auth = createAuthenticator({ authenticate: async () => principal });
    expect(() => auth.principalOf(request())).toThrow();
  });

  it("resolves credentials once per request even when read repeatedly", async () => {
    let calls = 0;
    const auth = createAuthenticator({
      authenticate: async () => {
        calls += 1;
        return principal;
      },
    });
    const req = request("Bearer good");
    await auth.authenticate(req);
    auth.principalOf(req);
    auth.principalOf(req);
    expect(calls).toBe(1);
  });

  it("writes public identity into the request context", async () => {
    const auth = createAuthenticator({ authenticate: async () => principal });
    const req = request("Bearer good");
    await runWithRequestContext({ traceId: "trace-1" }, async () => {
      await auth.authenticate(req);
      expect(getRequestContext()).toMatchObject({
        traceId: "trace-1",
        actorId: "usr000000001",
        orgId: "org000000001",
      });
    });
  });

  it("authenticates without an active request context", async () => {
    const auth = createAuthenticator({ authenticate: async () => principal });
    await expect(auth.authenticate(request("Bearer good"))).resolves.toBeUndefined();
  });
});

describe("createTenancyAuthenticator", () => {
  it("returns an authenticator that rejects before authentication without touching the db", () => {
    // No pool connection is opened by the repository constructors, so an empty handle is enough
    // to prove the factory wires the shared authenticator.
    const auth = createTenancyAuthenticator({} as Db);
    expect(() => auth.principalOf(request())).toThrow();
  });
});
