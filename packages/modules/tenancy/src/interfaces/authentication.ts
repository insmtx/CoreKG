import { AppError, getRequestContext, updateRequestContext } from "@corekg/framework";
import { setSpanIdentity } from "@corekg/framework/telemetry";
import type { Principal } from "../domain/auth.js";
import type { FastifyRequest } from "fastify";

/** Resolves a bearer token to a principal; satisfied by `AuthService`. */
export interface TokenAuthenticator {
  authenticate(token: string): Promise<Principal>;
}

export interface Authenticator {
  authenticate(request: FastifyRequest): Promise<void>;
  principalOf(request: FastifyRequest): Principal;
}

/** Shared bearer authentication for every `/v3` route that needs a caller. */
export function createAuthenticator(accounts: TokenAuthenticator): Authenticator {
  const principals = new WeakMap<FastifyRequest, Principal>();

  const authenticate = async (request: FastifyRequest): Promise<void> => {
    const header = request.headers.authorization;
    const token = header?.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
    if (token === "") {
      throw new AppError("unauthenticated", 401, "unauthenticated");
    }
    const principal = await accounts.authenticate(token);
    principals.set(request, principal);
    if (getRequestContext() === undefined) {
      return;
    }
    const identity = {
      ...(principal.userPublicId === undefined ? {} : { actorId: principal.userPublicId }),
      ...(principal.orgPublicId === undefined ? {} : { orgId: principal.orgPublicId }),
    };
    updateRequestContext(identity);
    setSpanIdentity(identity);
  };

  const principalOf = (request: FastifyRequest): Principal => {
    const principal = principals.get(request);
    if (principal === undefined) {
      throw new AppError("unauthenticated", 401, "unauthenticated");
    }
    return principal;
  };

  return { authenticate, principalOf };
}
