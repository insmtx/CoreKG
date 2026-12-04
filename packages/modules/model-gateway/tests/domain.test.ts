import { describe, expect, it } from "vitest";
import {
  assertProfileDimensions,
  checkQuota,
  costOf,
  periodStart,
} from "../src/domain/model.js";

describe("model profile dimensions", () => {
  it("requires a positive dimension for embedding profiles", () => {
    expect(() => assertProfileDimensions({ scene: "embedding", dimensions: null })).toThrow(
      /dimensions/,
    );
    expect(() => assertProfileDimensions({ scene: "embedding", dimensions: 0 })).toThrow(
      /dimensions/,
    );
    expect(() =>
      assertProfileDimensions({ scene: "embedding", dimensions: 1024 }),
    ).not.toThrow();
  });

  it("does not require dimensions for chat or rerank profiles", () => {
    expect(() => assertProfileDimensions({ scene: "qa", dimensions: null })).not.toThrow();
    expect(() => assertProfileDimensions({ scene: "rerank", dimensions: null })).not.toThrow();
  });
});

describe("model cost", () => {
  it("charges input and output tokens per thousand", () => {
    expect(costOf({ priceInPer1k: 0.001, priceOutPer1k: 0.002 }, 1_000, 500)).toBeCloseTo(0.002);
  });

  it("returns zero when the profile has no price", () => {
    expect(costOf({ priceInPer1k: 0, priceOutPer1k: 0 }, 10_000, 10_000)).toBe(0);
  });
});

describe("usage period", () => {
  it("starts the period at the first day of the month in UTC", () => {
    expect(periodStart(new Date("2026-12-04T23:30:00Z"))).toBe("2026-12-01");
    expect(periodStart(new Date("2027-01-01T00:00:00Z"))).toBe("2027-01-01");
  });
});

describe("quota", () => {
  const usage = { tokensIn: 60, tokensOut: 50, cost: 1.5 };

  it("reports a token breach", () => {
    expect(checkQuota({ monthlyTokens: 100, monthlyCost: null, requestsPerMinute: null }, usage)).toEqual({
      exceeded: true,
      reason: "tokens",
    });
  });

  it("reports a cost breach", () => {
    expect(checkQuota({ monthlyTokens: null, monthlyCost: 1, requestsPerMinute: null }, usage)).toEqual({
      exceeded: true,
      reason: "cost",
    });
  });

  it("allows usage under the limits", () => {
    expect(checkQuota({ monthlyTokens: 1_000, monthlyCost: 10, requestsPerMinute: 60 }, usage)).toEqual({
      exceeded: false,
    });
  });

  it("treats null limits as unlimited", () => {
    expect(
      checkQuota({ monthlyTokens: null, monthlyCost: null, requestsPerMinute: null }, usage),
    ).toEqual({ exceeded: false });
  });
});
