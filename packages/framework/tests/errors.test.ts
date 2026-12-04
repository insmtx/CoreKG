import { describe, expect, it } from "vitest";
import { AppError, toApiError } from "../src/index.js";

describe("AppError", () => {
  it("serializes to the ApiError wire shape", () => {
    const error = new AppError("not_found", 404, "space not found", { space: "abc" });
    expect(toApiError(error, "trace-1")).toEqual({
      code: "not_found",
      message: "space not found",
      trace_id: "trace-1",
      details: { space: "abc" },
    });
  });

  it("maps unknown errors to internal without leaking the message", () => {
    expect(toApiError(new Error("db password leaked"), "trace-2")).toEqual({
      code: "internal",
      message: "internal server error",
      trace_id: "trace-2",
    });
  });

  it("keeps a thrown AppError status", () => {
    expect(new AppError("permission_denied", 403, "no").status).toBe(403);
  });
});
