import type { FastifyReply } from "fastify";

/** Legacy `{code, message, response}` body; code is an HTTP status, 0 on success. */
export interface LegacyEnvelope<T> {
  code: number;
  message: string;
  response: T;
}

export function legacySuccess<T>(response: T): LegacyEnvelope<T> {
  return { code: 0, message: "", response };
}

export function legacyFailure(
  reply: FastifyReply,
  status: number,
  message: string,
): LegacyEnvelope<null> {
  reply.code(status);
  return { code: status, message, response: null };
}

export function markDeprecated(reply: FastifyReply, sunset: string): void {
  reply.header("Deprecated", "true");
  reply.header("Sunset", sunset);
}

/** Legacy clients post `{request: T}`; anything else is treated as an empty request. */
export function requestOf(body: unknown): Record<string, unknown> {
  if (typeof body !== "object" || body === null) return {};
  const request = (body as Record<string, unknown>).request;
  if (typeof request !== "object" || request === null || Array.isArray(request)) return {};
  return request as Record<string, unknown>;
}
