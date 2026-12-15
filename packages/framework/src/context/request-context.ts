import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";

export interface RequestContext {
  traceId: string;
  requestId?: string;
  actorId?: string;
  orgId?: string;
  namespaceId?: string;
  /** @deprecated use namespaceId */
  spaceId?: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

export function runWithRequestContext<T>(context: RequestContext, fn: () => T): T {
  return storage.run(context, fn);
}

/** Sets the context for the current async execution; used by the HTTP hook. */
export function enterRequestContext(context: RequestContext): void {
  storage.enterWith(context);
}

export function getRequestContext(): RequestContext | undefined {
  return storage.getStore();
}

/** Merges fields into the context object shared by everything handling this request. */
export function updateRequestContext(patch: Partial<Omit<RequestContext, "traceId">>): void {
  const current = storage.getStore();
  if (current === undefined) {
    return;
  }
  // Mutate in place: enterWith inside an awaited callee does not reach the caller.
  Object.assign(current, patch);
}

export function requireRequestContext(): RequestContext {
  const context = storage.getStore();
  if (context === undefined) {
    throw new Error("no request context");
  }
  return context;
}

export function createTraceId(): string {
  return randomBytes(16).toString("hex");
}
