import { describe, expect, it } from "vitest";
import {
  createTraceId,
  getRequestContext,
  requireRequestContext,
  runWithRequestContext,
  updateRequestContext,
} from "../src/index.js";

describe("request context", () => {
  it("is available inside the callback only", () => {
    expect(getRequestContext()).toBeUndefined();
    const seen = runWithRequestContext({ traceId: "trace-1" }, () => getRequestContext());
    expect(seen).toEqual({ traceId: "trace-1" });
    expect(getRequestContext()).toBeUndefined();
  });

  it("propagates across awaits", async () => {
    const seen = await runWithRequestContext({ traceId: "trace-2" }, async () => {
      await Promise.resolve();
      return requireRequestContext().traceId;
    });
    expect(seen).toBe("trace-2");
  });

  it("throws outside a request", () => {
    expect(() => requireRequestContext()).toThrow(/no request context/);
  });

  it("creates non-empty trace ids", () => {
    expect(createTraceId()).toMatch(/^[0-9a-f]{32}$/);
  });

  it("updates the current context in place", () => {
    runWithRequestContext({ traceId: "trace-3" }, () => {
      updateRequestContext({ actorId: "usr1", orgId: "org1" });
      expect(getRequestContext()).toEqual({
        traceId: "trace-3",
        actorId: "usr1",
        orgId: "org1",
      });
    });
  });

  it("ignores updates outside a request", () => {
    expect(() => updateRequestContext({ actorId: "usr1" })).not.toThrow();
    expect(getRequestContext()).toBeUndefined();
  });
});
