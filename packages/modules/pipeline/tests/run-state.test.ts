import { describe, expect, it } from "vitest";
import { advanceAfterComplete, nextPending, type PipelineStep } from "../src/domain/run.js";

const step = (no: number, status: PipelineStep["status"]): PipelineStep => ({
  id: no,
  stepNo: no,
  kind: "parser",
  plugin: "p",
  pluginVersion: "1",
  config: {},
  status,
});

describe("advanceAfterComplete", () => {
  it("returns next pending step no", () => {
    expect(advanceAfterComplete([step(1, "succeeded"), step(2, "pending")], 1)).toEqual({
      next: 2,
    });
  });
  it("returns terminal when none left", () => {
    expect(advanceAfterComplete([step(1, "succeeded")], 1)).toEqual({ next: undefined });
  });
  it("nextPending returns lowest pending", () => {
    expect(nextPending([step(2, "pending"), step(1, "succeeded")])?.stepNo).toBe(2);
  });
});
