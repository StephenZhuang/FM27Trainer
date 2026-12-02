import { DEFAULTS } from "./rules/thresholds.js";

const KEY = "fm27.settings";

export function loadSettings() {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null") ?? {};
  } catch {
    return {};
  }
}

export function saveSettings(settings) {
  localStorage.setItem(KEY, JSON.stringify(settings));
}

// 设置面板条目：键 / 中文名 / 默认值。
export const SETTING_FIELDS = [
  { key: "rotation", label: "轮换档", fallback: DEFAULTS.rotation, min: 0, max: 100 },
  { key: "wonderAge", label: "小妖年龄上限", fallback: DEFAULTS.wonderAge },
  { key: "wonderGap", label: "小妖 PA−CA 下限", fallback: DEFAULTS.wonderGap },
  { key: "fitnessWarn", label: "体能预警线", fallback: DEFAULTS.fitnessWarn },
  { key: "sharpWarn", label: "锐度预警线", fallback: DEFAULTS.sharpWarn },
  { key: "moraleLow", label: "士气低线", fallback: DEFAULTS.moraleLow },
  { key: "contractWarnMonths", label: "合同预警月数", fallback: DEFAULTS.contractWarnMonths },
  { key: "contractReleaseMonths", label: "不续约月数", fallback: DEFAULTS.contractReleaseMonths },
  { key: "sellAge", label: "卖出年龄线", fallback: DEFAULTS.sellAge },
  { key: "valueMin", label: "身价下限", fallback: DEFAULTS.valueMin },
  { key: "prospectAge", label: "年轻替补年龄上限", fallback: DEFAULTS.prospectAge },
  { key: "budgetShare", label: "转会预算份额", fallback: DEFAULTS.budgetShare, step: 0.05 },
];

// 渲染数值设置项与排除位置开关；settings 就地修改，每次变更后回调 onChange()。
export function renderSettingsPanel(container, settings, catalog, onChange) {
  container.innerHTML = "";
  for (const field of SETTING_FIELDS) {
    const row = document.createElement("label");
    row.textContent = field.label;
    const input = document.createElement("input");
    input.type = "number";
    if (field.step) input.step = String(field.step);
    if (field.min !== undefined) input.min = String(field.min);
    if (field.max !== undefined) input.max = String(field.max);
    input.value = String(settings[field.key] ?? field.fallback);
    input.addEventListener("change", () => {
      const value = Number(input.value);
      if (Number.isFinite(value)) {
        settings[field.key] = value;
        onChange();
      } else {
        input.value = String(settings[field.key] ?? field.fallback);
      }
    });
    row.appendChild(input);
    container.appendChild(row);
  }
  if (!catalog) return;
  const group = document.createElement("div");
  group.className = "exclude";
  group.append("排除位置");
  for (const position of catalog.scoutPositions) {
    const label = document.createElement("label");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = (settings.excludePositions ?? []).includes(position.key);
    box.addEventListener("change", () => {
      const next = new Set(settings.excludePositions ?? []);
      if (box.checked) next.add(position.key);
      else next.delete(position.key);
      settings.excludePositions = [...next];
      onChange();
    });
    label.appendChild(box);
    label.append(position.key.toUpperCase());
    group.appendChild(label);
  }
  container.appendChild(group);
}
