import { describe, expect, it } from "vitest";
import catalog from "../fixtures/catalog.json" with { type: "json" };
import players from "../fixtures/players.json" with { type: "json" };
import { calculateFits } from "../../src/rules/primitives.js";
import { mergedThresholds } from "../../src/rules/thresholds.js";
import { findShortfalls } from "../../src/rules/transfers.js";

const squad = calculateFits(players, catalog);
const t = mergedThresholds();

describe("findShortfalls", () => {
  it("人数不足（可打者 < 2）→ 数量缺口", () => {
    const shortfalls = findShortfalls({ squad, thresholds: t });
    const st = shortfalls.find((row) => row.position === "st");
    expect(st.reasons).toContain("count"); // 仅 1 人可打 ST
  });

  it("0 人可打位置仍报数量缺口（best 为空）", () => {
    const noDc = squad.filter((player) => player.uid !== 103);
    const rows = findShortfalls({ squad: noDc, thresholds: t });
    const dc = rows.find((row) => row.position === "dc");
    expect(dc.reasons).toEqual(["count"]);
    expect(dc.best).toBeNull();
    expect(dc.count).toBe(0);
  });

  it("年龄结构（最佳者 ≥ sellAge 且无年轻高潜替补）→ 年龄缺口", () => {
    const shortfalls = findShortfalls({ squad, thresholds: t });
    const dc = shortfalls.find((row) => row.position === "dc");
    // dc 仅 103（33 岁，后腰组无年轻人）→ 同时命中 count 与 age；quality 视基准而定，不锁全量。
    expect(dc.reasons).toEqual(expect.arrayContaining(["count", "age"]));
    expect(dc.best.age).toBe(33);
  });

  it("最佳 fit 低于阵容基准 → 质量缺口", () => {
    // 合成：st 最佳拉高到 100、mc 最佳 80、dc 最佳压到 0 → 中位 80，dc 缺口 80 > qualityGap。
    const weak = squad.map((player) => {
      if (player.uid === 101) return { ...player, fit: { ...player.fit, st: 100 } };
      if (player.uid === 102) return { ...player, fit: { ...player.fit, mc: 80 } };
      if (player.uid === 103) return { ...player, fit: { ...player.fit, dc: 0 } };
      return player;
    });
    const rows = findShortfalls({ squad: weak, thresholds: t });
    const dc = rows.find((row) => row.position === "dc");
    expect(dc.reasons).toContain("quality");
  });
});
