import { availability } from "./rules/primitives.js";
import { contractAdvice } from "./rules/contracts.js";
import { positionGroups } from "./rules/positions.js";
import { pickXI, lineupText, writebackRequest } from "./rules/selection.js";
import { findShortfalls } from "./rules/transfers.js";
import { mergedThresholds } from "./rules/thresholds.js";

const TAG_TEXT = { renew: "续", sell: "卖", release: "放", keep: "留", loan: "租" };
const PERSONALITY_TEXT = {
  adaptability: "适应",
  ambition: "雄心",
  loyalty: "忠诚",
  pressure: "抗压",
  professionalism: "职业",
  sportsmanship: "体育",
  temperament: "情绪",
  controversy: "争议",
};
const HIDDEN_TEXT = {
  consistency: "稳定",
  dirtiness: "肮脏",
  important_matches: "大赛",
  injury_proneness: "伤倾",
  versatility: "多面",
};
const SORT_OPTIONS = [
  { key: "fit", label: "适配" },
  { key: "potential", label: "潜力" },
  { key: "personality", label: "性格" },
];

// 卡② 展开行与卡① 滑块拖动：轮询全量重绘时保持交互状态。
const expandedRows = new Set();
let draggingSlider = false;

// state 由 main.js 派生：{ today, squad, tactics, finances, fixtures, fixtureDays,
// detailsByUid, fits, redCount, catalog, scoutResults, scanError }。
export function renderCards(root, state, settings, handlers) {
  if (!state?.fits || state.fits.length === 0) return;
  const thresholds = mergedThresholds(settings);
  renderSelection(root, state, thresholds, settings, handlers);
  renderPositions(root, state, thresholds, settings, handlers);
  renderTransfers(root, state, thresholds, settings, handlers);
  renderContracts(root, state.fits, thresholds, state.today);
}

function renderSelection(root, state, thresholds, settings, handlers) {
  const body = root.querySelector("#card-selection .body");
  if (draggingSlider) return;
  const tactics = state.tactics?.tactics ?? [];
  if (tactics.length === 0) {
    body.innerHTML = `<p class="pending">无战术</p>`;
    return;
  }
  const rotation = settings.rotation ?? thresholds.rotation;
  const result = pickXI({
    slots: tactics[0].slots,
    squad: state.fits,
    thresholds,
    locks: settings.locks ?? {},
    rotation,
    fixtureDays: state.fixtureDays,
  });
  const byUid = new Map(state.fits.map((player) => [player.uid, player]));
  const rows = result.assignments.map((row) => {
    const position = row.slot.position ? row.slot.position.toUpperCase() : "—";
    let starter = `<span class="warn">空缺</span>`;
    let lock = "";
    if (row.starter) {
      const player = byUid.get(row.starter.uid);
      starter = `${row.starter.name}${yellowMark(player, thresholds)}`;
      const locked = settings.locks?.[row.starter.uid] === row.slot.position;
      lock = `<button class="mini-lock${locked ? " active" : ""}" data-uid="${row.starter.uid}" data-position="${row.slot.position ?? ""}" title="锁定">锁</button>`;
    }
    const backups = row.backups.map((player) => player.name).join("、") || "—";
    return `<tr><td>${position}</td><td>${starter}</td><td class="dim">${backups}</td><td>${lock}</td></tr>`;
  });
  const request = writebackRequest(result, tactics[0].slots);
  const startersReady = request.starterUids.every((uid) => uid !== null);
  const expectedReady = request.expectedUids.every((uid) => uid !== null);
  const canApply = state.writebackEnabled && !state.writebackBusy && startersReady && expectedReady;
  const actions = state.writebackEnabled
    ? `<div class="card-actions">
       <button id="copy-lineup" title="复制对照卡">⧉</button>
       <button id="apply-game" title="${expectedReady ? "应用到游戏" : "游戏当前首发有空缺"}" ${canApply ? "" : "disabled"}>✓</button>
       ${state.writebackCanUndo ? `<button id="undo-game" title="撤销写回" ${state.writebackBusy ? "disabled" : ""}>↺</button>` : ""}
     </div>`
    : `<button class="copy" id="copy-lineup" title="复制对照卡">⧉</button>`;
  body.innerHTML = `
    <div class="rotation">
      <input type="range" id="rotation" min="0" max="100" step="5" value="${rotation}">
      <span id="rotation-label">${rotation}</span>
    </div>
    ${result.congested ? `<p class="warn">赛程密集</p>` : ""}
    <table>${rows.join("")}</table>
    ${actions}
    ${state.writebackMessage ? `<p class="writeback-note${state.writebackError ? " warn" : ""}" id="writeback-note">${state.writebackMessage}</p>` : ""}
  `;
  const slider = body.querySelector("#rotation");
  slider.addEventListener("pointerdown", () => {
    draggingSlider = true;
    window.addEventListener(
      "pointerup",
      () => {
        draggingSlider = false;
      },
      { once: true },
    );
  });
  slider.addEventListener("input", () => {
    body.querySelector("#rotation-label").textContent = slider.value;
  });
  slider.addEventListener("change", () => {
    settings.rotation = Number(slider.value);
    handlers.onSettingsChange();
  });
  body.querySelector("#copy-lineup").addEventListener("click", () => {
    navigator.clipboard.writeText(lineupText(result, state.fits)).catch(() => {});
  });
  body.querySelector("#apply-game")?.addEventListener("click", () => handlers.onApplyToGame?.(result, tactics[0].slots));
  body.querySelector("#undo-game")?.addEventListener("click", () => handlers.onUndoWriteback?.());
  body.querySelectorAll(".mini-lock").forEach((button) => {
    button.addEventListener("click", () => {
      const uid = Number(button.dataset.uid);
      const position = button.dataset.position;
      settings.locks = settings.locks ?? {};
      if (settings.locks[uid] === position) delete settings.locks[uid];
      else settings.locks[uid] = position;
      handlers.onSettingsChange();
    });
  });
}

function yellowMark(player, thresholds) {
  if (!player?.member) return "";
  return availability(player.member, thresholds).yellow ? `<span class="warn">锐</span>` : "";
}

function renderPositions(root, state, thresholds, settings, handlers) {
  const body = root.querySelector("#card-positions .body");
  const sortBy = settings.positionSort ?? "fit";
  const groups = positionGroups(state.fits, { thresholds, sortBy });
  const active = settings.positionGroup ?? groups[0]?.position;
  const group = groups.find((row) => row.position === active) ?? groups[0];
  if (!group) {
    body.innerHTML = `<p class="pending">无数据</p>`;
    return;
  }
  const groupChips = groups
    .map(
      (row) =>
        `<button class="chip${row.position === group.position ? " active" : ""}" data-group="${row.position}">${row.position.toUpperCase()}</button>`,
    )
    .join("");
  const sortChips = SORT_OPTIONS.map(
    (option) =>
      `<button class="chip${sortBy === option.key ? " active" : ""}" data-sort="${option.key}">${option.label}</button>`,
  ).join("");
  const personalityKeys = state.catalog.personality;
  const hiddenKeys = state.catalog.attributeGroups.find(([name]) => name === "hidden")?.[1] ?? [];
  const rows = group.players.map((player) => {
    const tag = `<span class="tag tag-${player.tag}">${TAG_TEXT[player.tag] ?? "—"}</span>`;
    const main = `<tr class="player" data-uid="${player.uid}"><td>${player.name}</td><td>${player.fit[group.position] ?? "—"}</td><td>${player.currentAbility}/${player.potentialAbility}</td><td>${player.age ?? "—"}</td><td>${player.personality?.professionalism ?? "—"}</td><td>${player.contractExpires ?? "—"}</td><td>${formatValue(player.transferValue)}</td><td>${tag}</td></tr>`;
    const personality = personalityKeys
      .map((key) => `${PERSONALITY_TEXT[key] ?? key} ${player.personality?.[key] ?? "—"}`)
      .join(" · ");
    const hidden = hiddenKeys
      .map((key) => `${HIDDEN_TEXT[key] ?? key} ${player.hidden?.[key] ?? "—"}`)
      .join(" · ");
    const wage =
      player.wage !== null && player.wage !== undefined ? `周薪 ${formatValue(player.wage)}` : "周薪 —";
    const detail = `<tr class="detail" data-detail="${player.uid}"${expandedRows.has(player.uid) ? "" : " hidden"}><td colspan="8"><div>${personality}</div><div>${hidden}</div><div>${wage}</div></td></tr>`;
    return main + detail;
  });
  body.innerHTML = `
    <div class="chips">${groupChips}</div>
    <div class="chips">${sortChips}</div>
    <table>${rows.join("")}</table>
  `;
  body.querySelectorAll("[data-group]").forEach((chip) => {
    chip.addEventListener("click", () => {
      settings.positionGroup = chip.dataset.group;
      handlers.onSettingsChange();
    });
  });
  body.querySelectorAll("[data-sort]").forEach((chip) => {
    chip.addEventListener("click", () => {
      settings.positionSort = chip.dataset.sort;
      handlers.onSettingsChange();
    });
  });
  body.querySelectorAll("tr.player").forEach((row) => {
    row.addEventListener("click", () => {
      const detail = body.querySelector(`[data-detail="${row.dataset.uid}"]`);
      if (!detail) return;
      const uid = Number(row.dataset.uid);
      if (expandedRows.has(uid)) expandedRows.delete(uid);
      else expandedRows.add(uid);
      detail.hidden = !expandedRows.has(uid);
    });
  });
}

function renderTransfers(root, state, thresholds, settings, handlers) {
  const body = root.querySelector("#card-transfers .body");
  const excluded = new Set(settings.excludePositions ?? []);
  const shortfalls = findShortfalls({ squad: state.fits, thresholds }).filter(
    (row) => !excluded.has(row.position),
  );
  if (shortfalls.length === 0) {
    body.innerHTML = `<p class="pending">无短板</p>`;
    return;
  }
  const results = state.scoutResults ?? {};
  const rows = shortfalls.map(
    (row) =>
      `<tr><td>${row.position.toUpperCase()}</td><td>${row.reasons.map(reasonText).join(" ")}</td><td>${row.best?.name ?? "—"}</td><td>${row.best?.fit ?? "—"}</td></tr>`,
  );
  const groups = shortfalls
    .filter((row) => results[row.position])
    .map((row) => {
      const result = results[row.position];
      return `<h3>${row.position.toUpperCase()}</h3>${suggestionTable("即战力", result.first)}${suggestionTable("潜力股", result.future)}`;
    })
    .join("");
  body.innerHTML = `
    <table>${rows.join("")}</table>
    ${state.scanError ? `<p class="warn">${state.scanError}</p>` : ""}
    ${groups}
    <button class="copy" id="scan-transfers" title="扫描"${state.scanning ? " disabled" : ""}>⟳</button>
  `;
  body.querySelector("#scan-transfers").addEventListener("click", () => {
    handlers.onScan(shortfalls);
  });
}

function suggestionTable(label, scouted) {
  const suggestions = scouted?.suggestions ?? [];
  if (suggestions.length === 0) return `<p class="pending">${label} 无</p>`;
  const rows = suggestions.map(
    (row) =>
      `<tr><td>${row.player.name}</td><td>${row.player.age ?? "—"}</td><td>${row.fit}</td><td>${row.probability}</td><td>${formatValue(row.fee)}</td><td>${formatValue(row.wage)}</td></tr>`,
  );
  return `<p class="dim">${label}</p><table>${rows.join("")}</table>`;
}

function renderContracts(root, fits, thresholds, today) {
  const body = root.querySelector("#card-contracts .body");
  if (!today) {
    body.innerHTML = `<p class="pending">无日期</p>`;
    return;
  }
  const advice = contractAdvice(fits, { today, thresholds });
  if (advice.length === 0) {
    body.innerHTML = `<p class="pending">无操作</p>`;
    return;
  }
  const rows = advice.map(
    (row) =>
      `<tr><td>${row.name}</td><td>${row.age ?? "—"}</td><td>${row.monthsLeft ?? "—"}</td><td>${formatValue(row.value)}</td><td class="tag tag-${row.tag}">${TAG_TEXT[row.tag]}</td></tr>`,
  );
  body.innerHTML = `<table>${rows.join("")}</table>`;
}

function reasonText(reason) {
  return { count: "人少", quality: "质弱", age: "老化" }[reason] ?? reason;
}

function formatValue(value) {
  if (value === null || value === undefined) return "—";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${Math.round(value / 1_000)}K`;
  return String(value);
}
