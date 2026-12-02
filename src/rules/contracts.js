import { DEFAULTS } from "./thresholds.js";

// 合同状态码分组（上游 Standing 同口径）：关键/常规首发见上，边缘与新星分列。
const KEY_STATUS = new Set([1, 2, 3, 15]);
const FRINGE_STATUS = new Set([4, 5, 7, 9, 14, 16, 17, 20, 21, 22]);

// 标签：renew 续 / sell 卖 / release 放；hold 不出现在结果中。
// 判定顺序：放 → 卖 → 续。口径见 spec 卡 4。
export function contractAdvice(squad, { today, thresholds = DEFAULTS } = {}) {
  const squadBest = Math.max(...squad.map((player) => player.bestFit ?? 0), 1);
  return squad
    .map((player) => {
      const monthsLeft = monthsBetween(today, player.contractExpires);
      const youngHighPotential =
        player.age !== null &&
        player.age <= thresholds.wonderAge &&
        player.potentialAbility - player.currentAbility >= thresholds.wonderGap;
      const key = player.squadStatus != null
        ? KEY_STATUS.has(player.squadStatus)
        : (player.bestFit ?? 0) >= squadBest * 0.85;
      const fringe = player.squadStatus != null
        ? FRINGE_STATUS.has(player.squadStatus)
        : !key && !youngHighPotential;
      const valuable = (player.transferValue ?? 0) >= thresholds.valueMin;
      let tag = "hold";
      if (monthsLeft !== null && monthsLeft <= thresholds.contractReleaseMonths && fringe) {
        tag = "release";
      } else if (
        player.age !== null &&
        player.age >= thresholds.sellAge &&
        fringe &&
        valuable
      ) {
        tag = "sell";
      } else if (
        monthsLeft !== null &&
        monthsLeft >= 0 &&
        monthsLeft <= thresholds.contractWarnMonths &&
        (key || youngHighPotential)
      ) {
        tag = "renew";
      }
      return {
        uid: player.uid,
        name: player.name,
        tag,
        monthsLeft,
        age: player.age,
        bestFit: player.bestFit ?? null,
        value: player.transferValue,
      };
    })
    .filter((row) => row.tag !== "hold");
}

// 合同到期距 today 的整月数；today 或到期不明为 null。
export function monthsBetween(today, expires) {
  if (!today || !expires) return null;
  const [ty, tm, td] = today.split("-").map(Number);
  const [ey, em, ed] = expires.split("-").map(Number);
  let months = (ey - ty) * 12 + (em - tm);
  if (ed < td) months -= 1;
  return months;
}
