import { DEFAULTS } from "./thresholds.js";

// 上游 scouting.rs（rev eec46c6）position_factor 的分段，见计划头部对照表。
export function positionFactor(rating) {
  if (rating >= 18) return 1.0;
  if (rating >= 15) return 0.97;
  if (rating >= 13) return 0.88;
  if (rating >= 10) return 0.75;
  return 0;
}

// 上游 weights/role_rating：关键属性权重 3.0、其他 1.0 的加权平均；缺任一属性返回 null。
export function roleRating(attributes, role) {
  let sum = 0;
  let total = 0;
  for (const key of role.keyAttributes) {
    const value = attributes[key];
    if (value === undefined) return null;
    sum += 3.0 * value;
    total += 3.0;
  }
  for (const key of role.otherAttributes) {
    const value = attributes[key];
    if (value === undefined) return null;
    sum += 1.0 * value;
    total += 1.0;
  }
  return total > 0 ? sum / total : null;
}

function rolesForPosition(position, phase, catalog) {
  const scout = catalog.scoutPositions.find((entry) => entry.key === position);
  if (!scout) return [];
  return catalog.roles.filter((role) => role.phase === phase && scout.lines.includes(role.line));
}

// 上游 Measure::of / fit 合成：ip/oop 各取位置内角色最优；both=0.6ip+0.4oop；
// fit = clamp(round((both-5)/12*100*position_factor(rating)), 0, 100)。
export function fitFor(player, position, catalog) {
  const rating = player.positionRatings?.[position] ?? 0;
  const best = (phase) => {
    let top = null;
    for (const role of rolesForPosition(position, phase, catalog)) {
      const value = roleRating(player.attributes ?? {}, role);
      if (value !== null && (top === null || value > top)) top = value;
    }
    return top;
  };
  const ip = best("inPossession");
  const oop = best("outOfPossession");
  if (ip === null && oop === null) return null;
  const both = ip !== null && oop !== null ? 0.6 * ip + 0.4 * oop : (ip ?? oop);
  return Math.max(0, Math.min(100, Math.round(((both - 5) / 12) * 100 * positionFactor(rating))));
}

// 单场可用性：红警 = 伤病 / 停赛 / 体能低于预警线 / 高疲惫；黄警 = 锐度不足 / 士气低。
export function availability(member, thresholds = DEFAULTS) {
  if (member.injuries > 0) return { state: "injury", red: true, yellow: false };
  if (member.bans > 0) return { state: "ban", red: true, yellow: false };
  if (member.condition / 100 < thresholds.fitnessWarn || member.jadedness > thresholds.jadedHigh) {
    return { state: "tired", red: true, yellow: false };
  }
  const yellow =
    member.matchSharpness / 100 < thresholds.sharpWarn || member.morale < thresholds.moraleLow;
  return { state: "ok", red: false, yellow };
}

// 位置深度图：可打该位置（位置评分 ≥ minRating）的球员按 fit 降序。
// 入参 squad 元素需带 fit 对象（uid → {position: fit}，见 calculateFits）。
export function positionDepth(squad, position, thresholds = DEFAULTS) {
  return squad
    .filter((player) => (player.positionRatings?.[position] ?? 0) >= thresholds.minRating)
    .filter((player) => player.fit?.[position] !== null && player.fit?.[position] !== undefined)
    .sort((a, b) => b.fit[position] - a.fit[position] || b.currentAbility - a.currentAbility);
}

// 为整队计算全部 scout 位置的 fit（一次 O(球员×位置×角色)）。
export function calculateFits(squad, catalog) {
  return squad.map((player) => ({
    ...player,
    fit: Object.fromEntries(
      catalog.scoutPositions.map((position) => [position.key, fitFor(player, position.key, catalog)]),
    ),
  }));
}
