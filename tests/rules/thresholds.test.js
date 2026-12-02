import { describe, expect, it } from "vitest";
import { DEFAULTS, mergedThresholds } from "../../src/rules/thresholds.js";

const EXPECTED_DEFAULTS = {
  wonderAge: 21,
  wonderGap: 10,
  fitnessWarn: 60,
  sharpWarn: 60,
  moraleLow: 6,
  jadedHigh: 300,
  contractWarnMonths: 12,
  contractReleaseMonths: 6,
  sellAge: 30,
  prospectAge: 23,
  budgetShare: 0.4,
  valueMin: 1_000_000,
  minRating: 10,
  naturalRating: 15,
  depthCount: 2,
  qualityGap: 10,
  congestDays: 7,
  congestMatches: 3,
  rotation: 50,
};

describe("thresholds", () => {
  it("默认值符合 spec 口径", () => {
    expect(mergedThresholds()).toEqual(EXPECTED_DEFAULTS);
    expect(Object.isFrozen(DEFAULTS)).toBe(true);
  });

  it("设置覆盖默认值，未知键忽略", () => {
    const merged = mergedThresholds({ sellAge: 32, unknown: 1 });
    expect(merged.sellAge).toBe(32);
    expect(merged.wonderAge).toBe(21);
    expect("unknown" in merged).toBe(false);
  });

  it("非法数值忽略，保留默认", () => {
    const merged = mergedThresholds({
      sellAge: Number.NaN,
      wonderAge: "x",
      fitnessWarn: Number.POSITIVE_INFINITY,
    });
    expect(merged.sellAge).toBe(30);
    expect(merged.wonderAge).toBe(21);
    expect(merged.fitnessWarn).toBe(60);
  });

  it("0 是合法阈值，null 设置回退默认", () => {
    expect(mergedThresholds({ rotation: 0 }).rotation).toBe(0);
    expect(mergedThresholds(null)).toEqual(EXPECTED_DEFAULTS);
  });
});
