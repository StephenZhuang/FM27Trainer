import { api } from "./api.js";
import { Poller } from "./poll.js";
import { Shell } from "./shell.js";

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
    <article class="card"><h2>选人与轮换</h2><p class="pending">Phase 2</p></article>
    <article class="card"><h2>同位置人员评估</h2><p class="pending">Phase 2</p></article>
    <article class="card"><h2>转会目标清单</h2><p class="pending">Phase 2</p></article>
    <article class="card"><h2>卖人与续约建议</h2><p class="pending">Phase 2</p></article>
  </main>
  <details class="settings">
    <summary>桥接设置</summary>
    <div class="actions">
      <button id="bridge-check">桥接状态</button>
      <button id="bridge-setup">设置桥接（需先退出 Steam）</button>
      <span id="bridge-status"></span>
    </div>
  </details>
`;

const dot = document.querySelector("#dot");
const statusEl = document.querySelector("#status");
const bridgeStatusEl = document.querySelector("#bridge-status");

const STATUS_TEXT = {
  waiting: "等待游戏",
  noGame: "游戏未运行",
  noSave: "等待读档",
  failed: "读取失败",
};

const poller = new Poller();
poller.on((state) => {
  dot.dataset.level =
    state.status === "ready" ? "ok" : state.status === "waiting" ? "idle" : "error";
  if (state.status === "ready" && state.squad) {
    const squad = state.squad;
    const version = squad.knownBuild ? "" : " · 未验证版本";
    statusEl.textContent = `${squad.club.name} · ${squad.gameDate ?? "未知日期"} · ${squad.squad.length} 人${version}`;
  } else {
    statusEl.textContent = STATUS_TEXT[state.status] ?? "读取失败";
  }
});
poller.start();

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
