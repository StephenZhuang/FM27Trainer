import { describe, expect, it } from "vitest";
import { DEFAULTS, mergedThresholds } from "../../src/rules/thresholds.js";

describe("thresholds", () => {
  it("默认值符合 spec 口径", () => {
    expect(DEFAULTS.wonderAge).toBe(21);
    expect(DEFAULTS.wonderGap).toBe(10);
    expect(DEFAULTS.contractWarnMonths).toBe(12);
    expect(DEFAULTS.contractReleaseMonths).toBe(6);
    expect(DEFAULTS.sellAge).toBe(30);
    expect(DEFAULTS.prospectAge).toBe(23);
    expect(DEFAULTS.budgetShare).toBe(0.4);
    expect(DEFAULTS.minRating).toBe(10);
  });

  it("设置覆盖默认值，未知键忽略", () => {
    const merged = mergedThresholds({ sellAge: 32, unknown: 1 });
    expect(merged.sellAge).toBe(32);
    expect(merged.wonderAge).toBe(21);
    expect("unknown" in merged).toBe(false);
  });

  it("非法数值忽略，保留默认", () => {
    const merged = mergedThresholds({ sellAge: Number.NaN, wonderAge: "x" });
    expect(merged.sellAge).toBe(30);
    expect(merged.wonderAge).toBe(21);
  });
});
