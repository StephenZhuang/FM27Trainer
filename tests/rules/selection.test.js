import { describe, expect, it } from "vitest";
import catalog from "../fixtures/catalog.json" with { type: "json" };
import players from "../fixtures/players.json" with { type: "json" };
import { calculateFits } from "../../src/rules/primitives.js";
import { mergedThresholds } from "../../src/rules/thresholds.js";
import { pickXI, lineupText, writebackRequest } from "../../src/rules/selection.js";

const squad = calculateFits(players, catalog);
const t = mergedThresholds();
const slots = [
  { index: 0, position: "dc", side: null, player: null },
  { index: 1, position: "mc", side: null, player: null },
  { index: 2, position: "mc", side: null, player: null },
  { index: 3, position: "st", side: null, player: null },
];

// 合成行：只带 pickXI 所需字段（st 单位置）。
const stRow = (overrides) => ({
  uid: 900,
  name: "x",
  age: 24,
  currentAbility: 120,
  potentialAbility: 120,
  transferValue: 0,
  positionRatings: { st: 18 },
  fit: { st: 80 },
  member: {
    playsHere: true,
    loan: false,
    condition: 9000,
    matchSharpness: 8000,
    jadedness: 0,
    morale: 15,
    injuries: 0,
    bans: 0,
  },
  ...overrides,
});

describe("pickXI", () => {
  it("自然位优先：ST 槽给前锋甲", () => {
    const result = pickXI({ slots, squad, thresholds: t, locks: {}, rotation: 0 });
    const st = result.assignments.find((row) => row.slot.index === 3);
    expect(st.starter.uid).toBe(101);
  });

  it("红警球员不得首发：后卫丙（伤病）不进首发", () => {
    const result = pickXI({ slots, squad, thresholds: t, locks: {}, rotation: 0 });
    const dc = result.assignments.find((row) => row.slot.index === 0);
    expect(dc.starter?.uid).not.toBe(103);
  });

  it("红警排除优先于加权：健康球员优先于红警高 fit 球员", () => {
    const healthy = stRow({ uid: 911, fit: { st: 70 } });
    const redStar = stRow({ uid: 912, fit: { st: 95 }, member: { ...healthy.member, injuries: 1 } });
    const oneSlot = [{ index: 0, position: "st", side: null, player: null }];
    const result = pickXI({ slots: oneSlot, squad: [redStar, healthy], thresholds: t, rotation: 100 });
    expect(result.assignments[0].starter.uid).toBe(911);
  });

  it("次选位置轮：最佳位是 st、mc 评分 ≥15 的球员可填 mc 槽", () => {
    const versatile = stRow({ uid: 921, positionRatings: { st: 18, mc: 16 }, fit: { st: 80, mc: 60 } });
    const pureSt = stRow({ uid: 922, positionRatings: { st: 17 }, fit: { st: 70 } });
    const mcSlot = [{ index: 0, position: "mc", side: null, player: null }];
    const result = pickXI({ slots: mcSlot, squad: [versatile, pureSt], thresholds: t, rotation: 0 });
    expect(result.assignments[0].starter.uid).toBe(921);
  });

  it("兜底轮：位置评分低于 naturalRating 仍可按 fit 补位", () => {
    const squadLow = [stRow({ uid: 931, positionRatings: { st: 10 }, fit: { st: 50 } })];
    const oneSlot = [{ index: 0, position: "st", side: null, player: null }];
    const result = pickXI({ slots: oneSlot, squad: squadLow, thresholds: t, rotation: 0 });
    expect(result.assignments[0].starter.uid).toBe(931);
  });

  it("锁定生效：锁定 102 到 mc 后不进入其他槽", () => {
    const locks = { 102: "mc" };
    const result = pickXI({ slots, squad, thresholds: t, locks, rotation: 0 });
    const mcSlots = result.assignments.filter((row) => row.slot.position === "mc");
    expect(mcSlots.some((row) => row.starter?.uid === 102)).toBe(true);
    const usedTwice = result.assignments.filter((row) => row.starter?.uid === 102);
    expect(usedTwice.length).toBe(1);
  });

  it("轮换档加权：培养档让年轻高潜+低锐度球员上位", () => {
    const veteran = stRow({ uid: 901, fit: { st: 80 } });
    const prospect = stRow({
      uid: 902,
      age: 20,
      currentAbility: 100,
      potentialAbility: 130,
      fit: { st: 73 },
      member: { ...veteran.member, matchSharpness: 5000 },
    });
    const oneSlot = [{ index: 0, position: "st", side: null, player: null }];
    const zero = pickXI({ slots: oneSlot, squad: [veteran, prospect], thresholds: t, rotation: 0 });
    expect(zero.assignments[0].starter.uid).toBe(901);
    const full = pickXI({ slots: oneSlot, squad: [veteran, prospect], thresholds: t, rotation: 100 });
    expect(full.assignments[0].starter.uid).toBe(902);
    expect(full.assignments[0].warnings).toContain("sharp");
  });

  it("赛程密集标记", () => {
    const dense = pickXI({ slots, squad, thresholds: t, fixtureDays: 3 });
    expect(dense.congested).toBe(true);
    const calm = pickXI({ slots, squad, thresholds: t, fixtureDays: 2 });
    expect(calm.congested).toBe(false);
  });

  it("对照卡文本按槽位顺序且含替补", () => {
    const result = pickXI({ slots, squad, thresholds: t, locks: {}, rotation: 0 });
    const text = lineupText(result, squad);
    expect(text.split("\n").length).toBe(4);
    expect(text).toContain("前锋甲");
  });
});

describe("writebackRequest", () => {
  it("按槽序给出推荐首发与当前阵容 uid", () => {
    const result = { assignments: [{ starter: { uid: 1 } }, { starter: { uid: 2 } }] };
    const slots = [{ player: 11 }, { player: null }];
    expect(writebackRequest(result, slots)).toEqual({
      starterUids: [1, 2],
      expectedUids: [11, null],
    });
  });

  it("缺位槽输出 null", () => {
    const result = { assignments: [{ starter: null }] };
    expect(writebackRequest(result, [{ player: 11 }]).starterUids).toEqual([null]);
  });
});
