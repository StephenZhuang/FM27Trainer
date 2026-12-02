const invoke = window.__TAURI__.core.invoke;

const app = document.querySelector("#app");
app.innerHTML = `
  <header>
    <h1>FM27 助教</h1>
    <p class="hint">Phase 0 · 只读预览</p>
  </header>
  <section class="actions">
    <button id="read">读取阵容</button>
    <span id="status"></span>
  </section>
  <section class="actions">
    <button id="bridge-check">桥接状态</button>
    <button id="bridge-setup">设置桥接（需先退出 Steam）</button>
    <span id="bridge-status"></span>
  </section>
  <pre id="output"></pre>
`;

const status = document.querySelector("#status");
const output = document.querySelector("#output");
const button = document.querySelector("#read");
const bridgeStatusEl = document.querySelector("#bridge-status");

button.addEventListener("click", async () => {
  status.textContent = "读取中…";
  button.disabled = true;
  try {
    const snapshot = await invoke("snapshot_preview");
    status.textContent = `${snapshot.club.name} · ${snapshot.gameDate ?? "未知日期"} · ${snapshot.squad.length} 人`;
    output.textContent = JSON.stringify(snapshot, null, 2);
  } catch (error) {
    status.textContent = "";
    output.textContent = String(error);
  } finally {
    button.disabled = false;
  }
});

document.querySelector("#bridge-check").addEventListener("click", async () => {
  bridgeStatusEl.textContent = "检查中…";
  try {
    const info = await invoke("bridge_status");
    if (info === null) {
      bridgeStatusEl.textContent = "Windows 无需桥接";
    } else if (info.ready) {
      bridgeStatusEl.textContent = "已就绪";
    } else if (info.installed) {
      bridgeStatusEl.textContent = "文件已安装，但启动选项未生效";
    } else {
      bridgeStatusEl.textContent = "未安装";
    }
  } catch (error) {
    bridgeStatusEl.textContent = String(error);
  }
});

document.querySelector("#bridge-setup").addEventListener("click", async () => {
  bridgeStatusEl.textContent = "设置中…";
  try {
    const info = await invoke("bridge_setup_now");
    if (info === null) {
      bridgeStatusEl.textContent = "Windows 无需桥接";
    } else if (info.ready) {
      bridgeStatusEl.textContent = "已就绪";
    } else {
      bridgeStatusEl.textContent = `未就绪：${info.launchOption}`;
    }
  } catch (error) {
    bridgeStatusEl.textContent = String(error);
  }
});
