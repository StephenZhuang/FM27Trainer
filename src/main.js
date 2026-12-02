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
  <pre id="output"></pre>
`;

const status = document.querySelector("#status");
const output = document.querySelector("#output");
const button = document.querySelector("#read");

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
