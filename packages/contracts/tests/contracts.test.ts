import { describe, expect, it } from "vitest";
import { ERROR_STATUS, statusOf } from "../src/index.js";
import type { ApiError, CursorPage } from "../src/index.js";

describe("error contract", () => {
  it("maps public error codes to http status", () => {
    expect(ERROR_STATUS.invalid_argument).toBe(400);
    expect(ERROR_STATUS.unauthenticated).toBe(401);
    expect(ERROR_STATUS.permission_denied).toBe(403);
    expect(ERROR_STATUS.not_found).toBe(404);
    expect(ERROR_STATUS.rate_limited).toBe(429);
    expect(ERROR_STATUS.not_implemented).toBe(501);
    expect(statusOf("degraded")).toBe(200);
  });

  it("keeps the wire shape explicit", () => {
    const body: ApiError = { code: "not_found", message: "missing", trace_id: "t" };
    expect(Object.keys(body).sort()).toEqual(["code", "message", "trace_id"]);
  });
});

describe("pagination contract", () => {
  it("uses a cursor rather than offsets", () => {
    const page: CursorPage<number> = { items: [1, 2], nextCursor: "abc" };
    expect(page.nextCursor).toBe("abc");
  });
});
