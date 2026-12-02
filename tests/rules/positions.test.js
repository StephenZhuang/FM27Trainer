import { describe, expect, it } from "vitest";
import catalog from "../fixtures/catalog.json" with { type: "json" };
import players from "../fixtures/players.json" with { type: "json" };
import { calculateFits } from "../../src/rules/primitives.js";
import { mergedThresholds } from "../../src/rules/thresholds.js";
import { positionGroups } from "../../src/rules/positions.js";

const squad = calculateFits(players, catalog);
const t = mergedThresholds();

// 合成行：只带 positionTag / sortRows 所需字段（mc 单位置组）。
const mcRow = (overrides) => ({
  uid: 1,
  name: "x",
  age: 24,
  currentAbility: 120,
  potentialAbility: 130,
  transferValue: 0,
  positionRatings: { mc: 15 },
  fit: { mc: 50 },
  personality: null,
  ...overrides,
});

describe("positionGroups", () => {
  it("每个有人的位置一个组，组内按 fit 降序", () => {
    const groups = positionGroups(squad, { thresholds: t, sortBy: "fit" });
    const st = groups.find((group) => group.position === "st");
    expect(st.players.length).toBeGreaterThan(0);
    expect(st.players[0].uid).toBe(101);
    const mc = groups.find((group) => group.position === "mc");
    expect(mc.players.some((player) => player.uid === 102)).toBe(true);
  });

  it("年轻高潜且位置饱和（组内第 3+）→ 租", () => {
    const rows = [
      mcRow({ uid: 11, fit: { mc: 70 } }),
      mcRow({ uid: 12, fit: { mc: 60 } }),
      mcRow({ uid: 13, fit: { mc: 50 }, age: 20, currentAbility: 100, potentialAbility: 130 }),
    ];
    const mc = positionGroups(rows, { thresholds: t, sortBy: "fit" })[0];
    expect(mc.players.find((player) => player.uid === 13).tag).toBe("loan");
    expect(mc.players.find((player) => player.uid === 11).tag).toBe("keep");
  });

  it("组仅 2 人时年轻高潜不租", () => {
    const rows = [
      mcRow({ uid: 21, fit: { mc: 70 } }),
      mcRow({ uid: 22, fit: { mc: 60 }, age: 20, currentAbility: 100, potentialAbility: 130 }),
    ];
    const mc = positionGroups(rows, { thresholds: t, sortBy: "fit" })[0];
    expect(mc.players.find((player) => player.uid === 22).tag).toBe("keep");
  });

  it("边缘（组内第 3+）且身价可观 → 卖", () => {
    const rows = [
      mcRow({ uid: 31, fit: { mc: 70 } }),
      mcRow({ uid: 32, fit: { mc: 60 } }),
      mcRow({ uid: 33, fit: { mc: 50 }, age: 30, transferValue: 2_000_000 }),
    ];
    const mc = positionGroups(rows, { thresholds: t, sortBy: "fit" })[0];
    expect(mc.players.find((player) => player.uid === 33).tag).toBe("sell");
  });

  it("按潜力排序可用", () => {
    const rows = [
      mcRow({ uid: 41, fit: { mc: 70 }, potentialAbility: 120 }),
      mcRow({ uid: 42, fit: { mc: 60 }, potentialAbility: 150 }),
    ];
    const mc = positionGroups(rows, { thresholds: t, sortBy: "potential" })[0];
    expect(mc.players.map((player) => player.uid)).toEqual([42, 41]);
  });

  it("按性格排序：职业素养优先，缺失按 0", () => {
    const rows = [
      mcRow({ uid: 51, fit: { mc: 70 }, personality: { professionalism: 8 } }),
      mcRow({ uid: 52, fit: { mc: 60 }, personality: { professionalism: 15 } }),
      mcRow({ uid: 53, fit: { mc: 50 }, personality: null }),
    ];
    const mc = positionGroups(rows, { thresholds: t, sortBy: "personality" })[0];
    expect(mc.players.map((player) => player.uid)).toEqual([52, 51, 53]);
  });
});
