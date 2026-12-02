const invoke = window.__TAURI__.core.invoke;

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
  bridgeStatus: () => call("bridge_status"),
  bridgeSetup: () => call("bridge_setup_now"),
};
