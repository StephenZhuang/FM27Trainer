import { DEFAULTS } from "./thresholds.js";
import { availability } from "./primitives.js";

// slots: tactics[0].slots（含 position/side）；locks: {uid: position}；rotation: 0–100。
// 返回 assignments: [{slot, starter, backups: [..], warnings: []}] 与整队提示。
export function pickXI({ slots, squad, thresholds = DEFAULTS, locks = {}, rotation = DEFAULTS.rotation, fixtureDays = null }) {
  const byUid = new Map(squad.map((player) => [player.uid, player]));
  const state = new Map(
    squad.map((player) => [player.uid, availability(player.member, thresholds)]),
  );
  const used = new Set();
  const lockedTo = (uid) => locks[uid] ?? null;
  const fitAt = (player, position) => player.fit?.[position] ?? null;
  const score = (player, position) => {
    const fit = fitAt(player, position);
    if (fit === null) return -Infinity;
    return fit + rotationBonus(player, thresholds, rotation);
  };
  const rank = (position) =>
    squad
      .filter((player) => !state.get(player.uid).red)
      .filter((player) => fitAt(player, position) !== null)
      .sort((a, b) => score(b, position) - score(a, position));

  const assignments = slots.map((slot) => ({ slot, starter: null, backups: [], warnings: [] }));

  // 第零轮：玩家锁定优先落位（锁定即使红警也生效——玩家显式决定，不被自动规则覆盖）。
  for (const [rawUid, position] of Object.entries(locks)) {
    const uid = Number(rawUid);
    const player = byUid.get(uid);
    if (!player) continue;
    const row = assignments.find(
      (entry) => entry.slot.position === position && entry.starter === null,
    );
    if (row) {
      row.starter = player;
      used.add(uid);
    }
  }
  // 第一轮：自然位（该槽位置是球员最佳位置之一且评分 ≥ naturalRating），未锁定他处。
  assign(assignments, used, (player, slot) => {
    const rating = player.positionRatings?.[slot.position] ?? 0;
    const best = Math.max(...Object.values(player.positionRatings ?? {}));
    return rating >= thresholds.naturalRating && rating >= best && lockedTo(player.uid) === null;
  }, rank);
  // 第二轮：次选位置（评分 ≥ naturalRating），未锁定他处。
  assign(assignments, used, (player, slot) => {
    const rating = player.positionRatings?.[slot.position] ?? 0;
    return rating >= thresholds.naturalRating && lockedTo(player.uid) === null;
  }, rank, true);
  // 第三轮：兜底（任意未锁定且未用球员，按该槽 fit 排序）。
  assign(assignments, used, (player) => lockedTo(player.uid) === null, rank, true);

  // 替补：每槽深度里未首发的下一个（含黄警，1–2 人）。
  for (const row of assignments) {
    if (row.starter === null) continue;
    const avail = state.get(row.starter.uid);
    if (avail.yellow) row.warnings.push("sharp");
    row.backups = rank(row.slot.position)
      .filter((player) => !used.has(player.uid))
      .slice(0, 2);
  }
  const congested = fixtureDays !== null && fixtureDays >= thresholds.congestMatches;
  return { assignments, congested };
}

function rotationBonus(player, thresholds, rotation) {
  const t = rotation / 100;
  if (t <= 0) return 0;
  let bonus = 0;
  const youngHighPotential =
    player.age !== null && player.age <= thresholds.wonderAge &&
    player.potentialAbility - player.currentAbility >= thresholds.wonderGap;
  if (youngHighPotential) bonus += 8 * t;
  if (player.member.matchSharpness / 100 < thresholds.sharpWarn) bonus += 6 * t;
  return Math.min(8, bonus);
}

function assign(rows, used, eligible, rank, skipFilled = false) {
  for (const row of rows) {
    if (skipFilled && row.starter !== null) continue;
    row.starter ??= rank(row.slot.position).find((player) => !used.has(player.uid) && eligible(player, row.slot)) ?? null;
    if (row.starter) used.add(row.starter.uid);
  }
}

// 对照卡：槽位顺序 位置 首发（替补：X、Y）。
export function lineupText(result, squad) {
  const byUid = new Map(squad.map((player) => [player.uid, player]));
  return result.assignments
    .map((row) => {
      const starter = row.starter ? byUid.get(row.starter.uid)?.name ?? "?" : "空缺";
      const backups = row.backups.map((player) => player.name).join("、");
      return `${row.slot.position.toUpperCase()} ${starter}${backups ? `（替补：${backups}）` : ""}`;
    })
    .join("\n");
}

// 写回请求：推荐首发 uid 与当前阵容 uid（按槽序；null 表示该边缺位，由调用方拦截）。
export function writebackRequest(result, slots) {
  return {
    starterUids: result.assignments.map((row) => row.starter?.uid ?? null),
    expectedUids: slots.map((slot) => slot.player ?? null),
  };
}
