import { DEFAULTS } from "./thresholds.js";
import { positionDepth } from "./primitives.js";

// sortBy: fit 适配 / potential 潜力 / personality 性格（职业素养优先）。
export function positionGroups(squad, { thresholds = DEFAULTS, sortBy = "fit" } = {}) {
  const groups = [];
  for (const position of squad[0]?.fit ? Object.keys(squad[0].fit) : []) {
    const depth = positionDepth(squad, position, thresholds);
    if (depth.length === 0) continue;
    const rows = depth.map((player) => ({
      ...player,
      tag: positionTag(player, depth, thresholds),
    }));
    sortRows(rows, position, sortBy);
    groups.push({ position, players: rows });
  }
  return groups;
}

// 留/卖/租：年轻且位置饱和 → 租；边缘且身价可观 → 卖；其余留。
function positionTag(player, depth, thresholds) {
  const rank = depth.findIndex((row) => row.uid === player.uid);
  const saturated = depth.length >= 3;
  const young =
    player.age !== null &&
    player.age <= thresholds.wonderAge &&
    player.potentialAbility - player.currentAbility >= thresholds.wonderGap;
  if (young && saturated && rank >= 2) return "loan";
  const fringe = rank >= 2 && !young;
  const valuable = (player.transferValue ?? 0) >= thresholds.valueMin;
  if (fringe && valuable && player.age !== null && player.age >= thresholds.sellAge - 2) {
    return "sell";
  }
  return "keep";
}

function sortRows(rows, position, sortBy) {
  if (sortBy === "potential") {
    rows.sort((a, b) => b.potentialAbility - a.potentialAbility || b.fit[position] - a.fit[position]);
    return;
  }
  if (sortBy === "personality") {
    const professionalism = (row) => row.personality?.professionalism ?? 0;
    rows.sort((a, b) => professionalism(b) - professionalism(a) || b.fit[position] - a.fit[position]);
    return;
  }
  // fit：positionDepth 已按 fit 排好，无需重排。
}
