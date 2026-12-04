import type { FastifyRequest } from "fastify";
import type { ModelPrincipal } from "../application/ports.js";

/** Structural copy of the tenancy authenticator; the backend injects it. */
export interface ModelAuthenticator {
  authenticate(request: FastifyRequest): Promise<void>;
  principalOf(request: FastifyRequest): ModelPrincipal;
}
