import { api } from "./api.js";
import { Poller } from "./poll.js";
import { Shell } from "./shell.js";
import { loadCatalog } from "./catalog.js";
import { availability, calculateFits } from "./rules/primitives.js";
import { mergedThresholds } from "./rules/thresholds.js";
import { renderCards } from "./cards.js";
import { loadSettings, saveSettings, renderSettingsPanel } from "./settings.js";
import { writebackRequest } from "./rules/selection.js";

const app = document.querySelector("#app");
app.innerHTML = `
  <header class="titlebar" data-tauri-drag-region>
    <span class="dot" id="dot"></span>
    <h1 data-tauri-drag-region>FM27 助教</h1>
    <div class="titlebar-buttons">
      <button id="pin" title="置顶">置顶</button>
      <button id="fold" title="折叠">折叠</button>
      <button id="close" title="关闭">✕</button>
    </div>
  </header>
  <section class="statusbar">
    <span id="status">等待游戏</span>
  </section>
  <main class="cards">
    <article class="card" id="card-selection"><h2>选人与轮换</h2><div class="body"><p class="pending">等待游戏</p></div></article>
    <article class="card" id="card-positions"><h2>同位置人员评估</h2><div class="body"><p class="pending">等待游戏</p></div></article>
    <article class="card" id="card-transfers"><h2>转会目标清单</h2><div class="body"><p class="pending">等待游戏</p></div></article>
    <article class="card" id="card-contracts"><h2>卖人与续约建议</h2><div class="body"><p class="pending">等待游戏</p></div></article>
  </main>
  <details class="settings">
    <summary>桥接设置</summary>
    <div class="actions">
      <button id="bridge-check">桥接状态</button>
      <button id="bridge-setup">设置桥接（需先退出 Steam）</button>
      <button id="writeback-probe">写回诊断</button>
      <span id="bridge-status"></span>
    </div>
    <pre id="writeback-probe-output" class="probe"></pre>
  </details>
  <details class="settings">
    <summary>分析设置</summary>
    <div class="fields" id="analysis-settings"></div>
  </details>
`;

const dot = document.querySelector("#dot");
const statusEl = document.querySelector("#status");
const bridgeStatusEl = document.querySelector("#bridge-status");
const cardsRoot = document.querySelector(".cards");

const STATUS_TEXT = {
  waiting: "等待游戏",
  noGame: "游戏未运行",
  noSave: "等待读档",
  failed: "读取失败",
};

const poller = new Poller();
let catalog = null;
let settings = loadSettings();
const analysisEl = document.querySelector("#analysis-settings");

function renderSettings() {
  renderSettingsPanel(analysisEl, settings, catalog, () => {
    saveSettings(settings);
    renderAll();
  });
}

let derived = null;
let lastStatus = "waiting";
let scoutResults = {};
let scanError = "";
let scanning = false;
let writeback = { canUndo: false, busy: false, error: false, message: "" };
let writebackSeq = 0;

// 撤销可用性以后端快照为准（重复应用无变化时快照仍保留）。
async function syncWritebackState() {
  const state = await api.writebackState();
  if (state.ok) writeback.canUndo = state.data.canUndo;
}

async function onApplyToGame(result, slots) {
  if (writeback.busy) return;
  const request = writebackRequest(result, slots);
  if (request.starterUids.some((uid) => uid === null)) {
    writeback.error = true;
    writeback.message = "推荐首发不完整，无法写回";
    renderAll();
    return;
  }
  if (request.expectedUids.some((uid) => uid === null)) {
    writeback.error = true;
    writeback.message = "游戏当前首发有空缺，无法写回";
    renderAll();
    return;
  }
  const seq = ++writebackSeq;
  writeback.busy = true;
  writeback.error = false;
  writeback.message = "写回中…";
  renderAll();
  try {
    const response = await api.writebackApply(request.starterUids, request.expectedUids);
    if (seq !== writebackSeq) return;
    if (!response.ok) {
      writeback.error = true;
      writeback.message = response.message || "写回失败";
      return;
    }
    await syncWritebackState();
    if (seq !== writebackSeq) return;
    writeback.message = response.data.changed ? `已写入 ${response.data.copies} 份副本` : "阵容一致，无需写入";
    void poller.refreshMid();
    void poller.refreshLight();
  } finally {
    if (seq === writebackSeq) {
      writeback.busy = false;
      renderAll();
    }
  }
}

async function onUndoWriteback() {
  if (writeback.busy) return;
  const seq = ++writebackSeq;
  writeback.busy = true;
  writeback.error = false;
  renderAll();
  try {
    const response = await api.writebackUndo();
    if (seq !== writebackSeq) return;
    await syncWritebackState();
    if (seq !== writebackSeq) return;
    writeback.error = !response.ok;
    writeback.message = response.ok ? `已撤销 ${response.data.copies} 份副本` : response.message || "撤销失败";
    if (response.ok) {
      void poller.refreshMid();
      void poller.refreshLight();
    }
  } finally {
    if (seq === writebackSeq) {
      writeback.busy = false;
      renderAll();
    }
  }
}

const handlers = {
  onSettingsChange() {
    saveSettings(settings);
    renderAll();
  },
  onScan: scanTransfers,
  onApplyToGame,
  onUndoWriteback,
};

function renderAll() {
  if (!derived) return;
  renderCards(cardsRoot, {
    ...derived,
    scoutResults,
    scanError,
    scanning,
    writebackEnabled: Boolean(window.__TAURI__?.core?.invoke) && Boolean(derived.squad.knownBuild),
    writebackCanUndo: writeback.canUndo,
    writebackBusy: writeback.busy,
    writebackError: writeback.error,
    writebackMessage: writeback.message,
  }, settings, handlers);
  updateStatus();
}

function updateStatus() {
  if (derived) {
    const squad = derived.squad;
    const version = squad.knownBuild ? "" : " · 未验证版本";
    const red = derived.redCount > 0 ? ` · 红警 ${derived.redCount}` : "";
    statusEl.textContent = `${squad.club.name} · ${derived.today ?? "未知日期"} · ${squad.squad.length} 人${version}${red}`;
    dot.dataset.level = "ok";
    return;
  }
  if (lastStatus === "ready") {
    statusEl.textContent = "加载规则";
    dot.dataset.level = "idle";
    return;
  }
  statusEl.textContent = STATUS_TEXT[lastStatus] ?? "读取失败";
  dot.dataset.level = lastStatus === "waiting" ? "idle" : "error";
}

function unwrap(settled) {
  return settled?.status === "fulfilled" && settled.value?.ok ? settled.value.data : null;
}

function deriveState(state) {
  if (state.status !== "ready" || !state.squad || !catalog) return null;
  const squad = state.squad;
  const mid = state.mid ?? {};
  const details = unwrap(mid.details);
  const detailsByUid = {};
  for (const detail of details?.players ?? []) detailsByUid[detail.uid] = detail;
  const thresholds = mergedThresholds(settings);
  const fits = calculateFits(squad.squad, catalog).map((player) => {
    const detail = detailsByUid[player.uid];
    return {
      ...player,
      squadStatus: detail?.contract?.squadStatus ?? null,
      personality: detail?.personality ?? null,
      wage: detail?.contract?.wage ?? null,
      hidden: detail?.attributes
        ? Object.fromEntries(
            (catalog.attributeGroups.find(([name]) => name === "hidden")?.[1] ?? []).map(
              (key) => [key, detail.attributes[key]?.value ?? null],
            ),
          )
        : null,
      bestFit: Math.max(...Object.values(player.fit).filter((value) => value !== null), 0),
    };
  });
  const today = squad.gameDate ?? null;
  const fixtures = unwrap(mid.fixtures);
  const fixtureDays =
    today && fixtures?.available
      ? fixtures.days.filter((date) => {
          const diff =
            (Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000;
          return diff >= 0 && diff <= thresholds.congestDays;
        }).length
      : 0;
  const redCount = fits.filter((player) => availability(player.member, thresholds).red).length;
  return {
    ready: true,
    today,
    squad,
    tactics: unwrap(mid.tactics),
    finances: unwrap(mid.finances),
    fixtures,
    fixtureDays,
    detailsByUid,
    fits,
    redCount,
    catalog,
  };
}

const HEAVY_TTL_MS = 10 * 60 * 1000;
const scoutCache = new Map();

async function scanTransfers(shortfalls) {
  if (!derived || scanning) return;
  scanning = true;
  scanError = "";
  renderAll();
  const thresholds = mergedThresholds(settings);
  const budget = derived.finances?.finances?.transferBudget ?? null;
  const futureFee = budget !== null ? Math.floor(budget * thresholds.budgetShare) : undefined;
  const firstExtra = { minAge: 24, maxAge: 29, ...(budget !== null ? { maxFee: budget } : {}) };
  const futureExtra = futureFee !== undefined ? { maxFee: futureFee } : {};
  // 键含俱乐部归属：同日读入不同存档时不得复用他队扫描结果。
  const cacheKey = (position, purpose, extra) =>
    `${derived.squad.club.uid}|${derived.today}|${position}|${purpose}|${extra.maxFee ?? ""}`;
  const load = async (position, purpose, extra = {}) => {
    const key = cacheKey(position, purpose, extra);
    const hit = scoutCache.get(key);
    if (hit && Date.now() - hit.at < HEAVY_TTL_MS) return hit.data;
    const result = await api.scout({ position, purpose, limit: 10, ...extra });
    if (!result.ok) throw new Error(result.message);
    scoutCache.set(key, { at: Date.now(), data: result.data });
    return result.data;
  };
  try {
    const results = {};
    await Promise.all(
      shortfalls.map(async (row) => {
        const [first, future] = await Promise.all([
          load(row.position, "firstTeam", firstExtra),
          load(row.position, "future", futureExtra),
        ]);
        results[row.position] = { first, future };
      }),
    );
    scoutResults = results;
  } catch (error) {
    scanError = String(error?.message ?? error);
  }
  scanning = false;
  renderAll();
}

let lastSnapshotKey = "";

poller.on((state) => {
  lastStatus = state.status;
  derived = deriveState(state);
  const key = derived ? `${derived.squad.club.uid}|${derived.today}` : "";
  if (key && lastSnapshotKey && key !== lastSnapshotKey) scoutResults = {};
  if (key) lastSnapshotKey = key;
  updateStatus();
  renderAll();
});

const shell = new Shell();
const pinButton = document.querySelector("#pin");
const foldButton = document.querySelector("#fold");

async function initShell() {
  const alwaysOnTop = await shell.init({ onCollapse: (collapsed) => poller.setCollapsed(collapsed) });
  pinButton.dataset.active = String(alwaysOnTop);
}
initShell().catch((error) => console.error(error));

foldButton.addEventListener("click", async () => {
  const collapsed = await shell.toggleCollapsed();
  foldButton.textContent = collapsed ? "展开" : "折叠";
});

pinButton.addEventListener("click", async () => {
  const alwaysOnTop = await shell.toggleAlwaysOnTop();
  pinButton.dataset.active = String(alwaysOnTop);
});

document.querySelector("#close").addEventListener("click", () => shell.close());

document.querySelector("#bridge-check").addEventListener("click", async () => {
  bridgeStatusEl.textContent = "检查中…";
  const result = await api.bridgeStatus();
  if (!result.ok) {
    bridgeStatusEl.textContent = result.message;
    return;
  }
  const info = result.data;
  if (info === null) {
    bridgeStatusEl.textContent = "Windows 无需桥接";
  } else if (info.ready) {
    bridgeStatusEl.textContent = "已就绪";
  } else if (info.installed) {
    bridgeStatusEl.textContent = "文件已安装，但启动选项未生效";
  } else {
    bridgeStatusEl.textContent = "未安装";
  }
});

document.querySelector("#bridge-setup").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  bridgeStatusEl.textContent = "设置中…";
  try {
    const result = await api.bridgeSetup();
    if (!result.ok) {
      bridgeStatusEl.textContent = result.message;
      return;
    }
    const info = result.data;
    if (info === null) {
      bridgeStatusEl.textContent = "Windows 无需桥接";
    } else if (info.ready) {
      bridgeStatusEl.textContent = "已就绪";
    } else {
      bridgeStatusEl.textContent = `未就绪：${info.launchOption}`;
    }
  } finally {
    button.disabled = false;
  }
});

document.querySelector("#writeback-probe").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  const output = document.querySelector("#writeback-probe-output");
  button.disabled = true;
  output.textContent = "扫描中…";
  try {
    const result = await api.writebackProbe();
    output.textContent = result.ok ? JSON.stringify(result.data, null, 2) : result.message;
  } finally {
    button.disabled = false;
  }
});

async function ensureCatalog() {
  while (!catalog) {
    try {
      catalog = await loadCatalog();
    } catch (error) {
      console.error(error);
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
  }
}

async function initFixtureMode(data) {
  lastStatus = "ready";
  derived = deriveState({
    status: "ready",
    message: "",
    squad: data.squad,
    mid: {
      tactics: { status: "fulfilled", value: { ok: true, data: data.tactics } },
      finances: { status: "fulfilled", value: { ok: true, data: data.finances } },
      fixtures: { status: "fulfilled", value: { ok: true, data: data.fixtures } },
      details: { status: "fulfilled", value: { ok: true, data: data.details } },
    },
  });
  updateStatus();
  renderAll();
}

// fixture 模式自包含（catalog 内嵌 offline.json），不依赖 Tauri；也用于浏览器直接打开 dev URL 预览。
// 注意：动态 import JSON 不能带 { with: { type: "json" } }——Vite dev 返回 text/javascript，
// 浏览器按 JSON module 校验会拒绝；Vite 会自行把 JSON 编译为 JS 模块。
async function boot() {
  if (new URLSearchParams(location.search).has("fixture")) {
    const data = (await import("./fixtures/offline.json")).default;
    catalog = data.catalog;
    renderSettings();
    await initFixtureMode(data);
    return;
  }
  await ensureCatalog();
  renderSettings();
  poller.start();
  void syncWritebackState().then(renderAll);
}
boot().catch((error) => console.error(error));
