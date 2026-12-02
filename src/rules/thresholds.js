// 全部默认阈值集中定义；口径见 spec「规则引擎」节与 .qoder/rules/40-analysis-rules.md。
// 单位：体能/锐度为 0–100（原始值 0–10000 /100）；士气 1–20；jadedness 原始值。
export const DEFAULTS = Object.freeze({
  // 小妖口径
  wonderAge: 21,
  wonderGap: 10,
  // 预警线（选人卡）
  fitnessWarn: 60,
  sharpWarn: 60,
  moraleLow: 6,
  jadedHigh: 300,
  // 合同（月）
  contractWarnMonths: 12,
  contractReleaseMonths: 6,
  // 年龄
  sellAge: 30,
  prospectAge: 23,
  // 转会
  budgetShare: 0.4,
  valueMin: 1_000_000,
  // 位置与适配
  minRating: 10,        // 上游 LOWEST_RATING
  naturalRating: 15,    // 上游 accomplished 门槛
  depthCount: 2,        // 数量缺口：可用人数 < 2
  qualityGap: 10,       // 质量缺口：最佳 fit 低于阵容基准 10 分
  // 赛程
  congestDays: 7,       // 未来 N 天 ≥2 场视为密集
  congestMatches: 3,    // 或 N 天内 ≥3 场
  // 轮换档（0 争胜 ↔ 100 培养）
  rotation: 50,
});

export function mergedThresholds(settings = {}) {
  const merged = {};
  for (const [key, fallback] of Object.entries(DEFAULTS)) {
    const value = settings?.[key];
    merged[key] = typeof value === "number" && Number.isFinite(value) ? value : fallback;
  }
  return merged;
}
