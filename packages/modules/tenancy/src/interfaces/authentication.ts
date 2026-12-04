import { AppError } from "@corekg/framework";
import type { Principal } from "../domain/auth.js";
import type { AuthService } from "../application/auth-service.js";
import type { FastifyRequest } from "fastify";

/** Shared bearer authentication for every `/v3` route that needs a caller. */
export function createAuthenticator(accounts: AuthService) {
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
