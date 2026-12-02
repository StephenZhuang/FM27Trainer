import { describe, expect, it } from "vitest";
import catalog from "../fixtures/catalog.json" with { type: "json" };
import players from "../fixtures/players.json" with { type: "json" };
import { mergedThresholds } from "../../src/rules/thresholds.js";
import { calculateFits } from "../../src/rules/primitives.js";
import { contractAdvice, monthsBetween } from "../../src/rules/contracts.js";

const withBestFit = (rows) =>
  rows.map((row) => ({
    ...row,
    bestFit: Math.max(...Object.values(row.fit).filter((value) => value !== null), 0),
  }));
const squad = withBestFit(calculateFits(players, catalog));
const t = mergedThresholds();
const today = "2034-08-18";

describe("monthsBetween", () => {
  it("整月差与尾月", () => {
    expect(monthsBetween(today, "2035-07-31")).toBe(11);
    expect(monthsBetween(today, "2036-06-30")).toBe(22);
    expect(monthsBetween(today, "2034-01-31")).toBe(-7);
    expect(monthsBetween(today, null)).toBeNull();
  });

  it("缺少 today（游戏日期未知）返回 null", () => {
    expect(monthsBetween(null, "2035-07-31")).toBeNull();
  });
});

describe("contractAdvice", () => {
  it("年轻高潜（合同 11 个月）→ 续", () => {
    const advice = contractAdvice(squad, { today, thresholds: t });
    const entry = advice.find((row) => row.uid === 102);
    expect(entry.tag).toBe("renew");
    expect(entry.monthsLeft).toBe(11);
  });

  it("33 岁、边缘（合同已过期）→ 放", () => {
    const advice = contractAdvice(squad, { today, thresholds: t });
    expect(advice.find((row) => row.uid === 103).tag).toBe("release");
  });

  it("合同充足的主力 → 不出现在建议中（hold 被过滤）", () => {
    const advice = contractAdvice(squad, { today, thresholds: t });
    expect(advice.some((row) => row.uid === 101)).toBe(false);
  });

  it("阈值可调：预警月数调到 3 则 102 不再续约", () => {
    const strict = mergedThresholds({ contractWarnMonths: 3 });
    const advice = contractAdvice(squad, { today, thresholds: strict });
    expect(advice.some((row) => row.uid === 102)).toBe(false);
  });
});
