import { DEFAULTS } from "./thresholds.js";
import { positionDepth } from "./primitives.js";

// 短板三类：count 数量（可打人数 < depthCount）/ quality 质量（最佳 fit 低于阵容基准 qualityGap）/
// age 年龄结构（最佳者 ≥ sellAge 且无年轻高潜替补）。
export function findShortfalls({ squad, thresholds = DEFAULTS } = {}) {
  const positions = squad[0]?.fit ? Object.keys(squad[0].fit) : [];
  const benchmarks = positions
    .map((position) => positionDepth(squad, position, thresholds)[0]?.fit[position] ?? null)
    .filter((value) => value !== null)
    .sort((a, b) => a - b);
  const median = benchmarks.length > 0 ? benchmarks[Math.floor(benchmarks.length / 2)] : 0;
  const shortfalls = [];
  for (const position of positions) {
    const depth = positionDepth(squad, position, thresholds);
    const reasons = [];
    if (depth.length < thresholds.depthCount) reasons.push("count");
    const best = depth[0];
    if (best && median - best.fit[position] > thresholds.qualityGap) reasons.push("quality");
    if (best) {
      const youngBackup = depth.some(
        (player) =>
          player.uid !== best.uid &&
          player.age !== null &&
          player.age <= thresholds.prospectAge &&
          player.potentialAbility - player.currentAbility >= thresholds.wonderGap,
      );
      if (best.age !== null && best.age >= thresholds.sellAge && !youngBackup) reasons.push("age");
    }
    if (reasons.length > 0 && depth.length > 0) {
      shortfalls.push({
        position,
        reasons,
        best: best ? { uid: best.uid, name: best.name, fit: best.fit[position], age: best.age } : null,
        count: depth.length,
      });
    }
  }
  return shortfalls;
}
