// 浏览器直接打开 dev URL（?fixture 预览）时无 __TAURI__：调用一律失败，而不是模块加载崩溃。
const invoke = window.__TAURI__?.core?.invoke ?? (() => Promise.reject(new Error("Tauri 未注入")));

async function call(command, args) {
  try {
    return { ok: true, data: await invoke(command, args) };
  } catch (error) {
    if (error && typeof error === "object" && typeof error.kind === "string") {
      return { ok: false, kind: error.kind, message: error.message ?? "" };
    }
    return { ok: false, kind: "failed", message: String(error) };
  }
}

export const api = {
  squad: () => call("snapshot_squad"),
  tactics: () => call("snapshot_tactics"),
  finances: () => call("snapshot_finances"),
  fixtures: () => call("snapshot_fixtures"),
  details: () => call("snapshot_details"),
  search: (filter = {}, order = {}, limit) => call("search_players", { filter, order, limit }),
  catalog: () => call("role_catalog"),
  scout: (request) => call("scout_position", { request }),
  bridgeStatus: () => call("bridge_status"),
  bridgeSetup: () => call("bridge_setup_now"),
  writebackProbe: () => call("writeback_probe"),
  writebackApply: (starterUids, expectedUids) => call("writeback_apply", { starterUids, expectedUids }),
  writebackUndo: () => call("writeback_undo"),
  writebackState: () => call("writeback_state"),
};
