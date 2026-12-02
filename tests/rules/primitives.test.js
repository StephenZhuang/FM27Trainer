import { describe, expect, it } from "vitest";
import catalog from "../fixtures/catalog.json" with { type: "json" };
import players from "../fixtures/players.json" with { type: "json" };
import { DEFAULTS, mergedThresholds } from "../../src/rules/thresholds.js";
import {
  availability,
  fitFor,
  positionFactor,
  positionDepth,
  roleRating,
} from "../../src/rules/primitives.js";

describe("positionFactor（上游 scouting.rs:1215 同值）", () => {
  it("分段与上游一致", () => {
    expect(positionFactor(18)).toBe(1.0);
    expect(positionFactor(20)).toBe(1.0);
    expect(positionFactor(15)).toBe(0.97);
    expect(positionFactor(13)).toBe(0.88);
    expect(positionFactor(10)).toBe(0.75);
    expect(positionFactor(9)).toBe(0);
  });
});

describe("roleRating（上游 scouting.rs:1203 同公式）", () => {
  it("关键属性 3.0 / 其他 1.0 加权平均", () => {
    const attributes = { finishing: 16, off_the_ball: 15, anticipation: 14, composure: 13, technique: 14, first_touch: 14, acceleration: 15 };
    const roles = catalog.roles.find((role) => role.key === "cf");
    const rating = roleRating(attributes, roles);
    expect(rating).toBeCloseTo(217 / 15, 4);
  });

  it("缺属性返回 null", () => {
    expect(roleRating({ finishing: 16 }, catalog.roles.find((r) => r.key === "cf"))).toBeNull();
  });
});

describe("fitFor（上游 Measure::of 同公式）", () => {
  it("前锋甲打 ST：fit 落在 0–100 且位置系数生效", () => {
    const striker = players[0];
    const fit = fitFor(striker, "st", catalog);
    expect(fit).toBeGreaterThan(40);
    expect(fit).toBeLessThanOrEqual(100);
  });

  it("非 scoutPosition 位置返回 null", () => {
    expect(fitFor(players[0], "gk", catalog)).toBeNull();
  });

  it("无角色可评估时返回 null（上游 (None,None) => None）", () => {
    expect(fitFor(players[1], "st", catalog)).toBeNull();
  });

  it("位置评分低于门槛的球员 fit 为 0", () => {
    const lowRated = {
      ...players[0],
      positionRatings: { ...players[0].positionRatings, st: 2 },
    };
    expect(fitFor(lowRated, "st", catalog)).toBe(0);
  });
});

describe("availability（红黄警）", () => {
  const t = mergedThresholds();
  it("健康主力为 ok 无警", () => {
    expect(availability(players[0].member, t)).toEqual({ state: "ok", red: false, yellow: false });
  });
  it("体能低于预警线 → 红警", () => {
    const result = availability(players[1].member, t);
    expect(result.red).toBe(true);
    expect(result.state).toBe("tired");
  });
  it("伤病优先于疲劳", () => {
    const result = availability(players[2].member, t);
    expect(result.state).toBe("injury");
    expect(result.red).toBe(true);
  });
});

describe("positionDepth（位置深度图）", () => {
  it("过滤不可打与无 fit 者，按 fit 降序、并列按能力降序", () => {
    const squad = [
      { uid: 2, currentAbility: 140, positionRatings: { st: 15 }, fit: { st: 60 } },
      { uid: 1, currentAbility: 150, positionRatings: { st: 18 }, fit: { st: 60 } },
      { uid: 3, currentAbility: 160, positionRatings: { st: 12 }, fit: { st: 30 } },
      { uid: 4, currentAbility: 170, positionRatings: { st: 9 }, fit: { st: 90 } },
      { uid: 5, currentAbility: 180, positionRatings: { st: 16 }, fit: { st: null } },
    ];
    const depth = positionDepth(squad, "st");
    expect(depth.map((player) => player.uid)).toEqual([1, 2, 3]);
  });
});
