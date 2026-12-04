import { AppError } from "@corekg/framework";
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
    principals.set(request, await accounts.authenticate(token));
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
