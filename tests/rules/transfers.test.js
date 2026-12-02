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

  it("无缺口位置不出现", () => {
    const shortfalls = findShortfalls({ squad, thresholds: t });
    expect(shortfalls.some((row) => row.position === "gk")).toBe(false);
  });
});
