mod game;
mod snapshot;
mod writeback;

use game::AppState;
use serde::Serialize;
use tauri::State;

pub fn run() {
    tauri::Builder::default()
        .manage(AppState::new())
        .manage(writeback::State::default())
        .invoke_handler(tauri::generate_handler![
            snapshot::snapshot_squad,
            snapshot::snapshot_tactics,
            snapshot::snapshot_finances,
            snapshot::snapshot_fixtures,
            snapshot::snapshot_details,
            snapshot::search_players,
            snapshot::role_catalog,
            snapshot::scout_position,
            writeback_probe,
            writeback_apply,
            writeback_undo,
            writeback_state,
            bridge_status,
            bridge_setup_now
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[tauri::command]
async fn writeback_probe(
    state: State<'_, AppState>,
) -> Result<writeback::ProbeReport, game::SnapshotError> {
    let state = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || game::with_game(&state, writeback::probe))
        .await
        .map_err(game::SnapshotError::failed)?
}

#[tauri::command]
async fn writeback_apply(
    game: State<'_, AppState>,
    writeback: State<'_, writeback::State>,
    starter_uids: Vec<u32>,
    expected_uids: Vec<u32>,
) -> Result<writeback::ApplyOutcome, game::SnapshotError> {
    let game_state = game.0.clone();
    let writeback = writeback.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        game::with_game(&game_state, |state| {
            writeback::apply(state, &writeback, starter_uids, expected_uids)
        })
    })
    .await
    .map_err(game::SnapshotError::failed)?
}

#[tauri::command]
async fn writeback_undo(
    game: State<'_, AppState>,
    writeback: State<'_, writeback::State>,
) -> Result<writeback::UndoOutcome, game::SnapshotError> {
    let game_state = game.0.clone();
    let writeback = writeback.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        game::with_game(&game_state, |state| writeback::undo(state, &writeback))
    })
    .await
    .map_err(game::SnapshotError::failed)?
}

#[tauri::command]
fn writeback_state(writeback: State<'_, writeback::State>) -> writeback::StateInfo {
    writeback::state_info(writeback.inner())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BridgeInfo {
    ready: bool,
    installed: bool,
    launch_option: String,
    steam_running: bool,
}

#[tauri::command]
fn bridge_status() -> Result<Option<BridgeInfo>, String> {
    imp::status()
}

#[tauri::command]
fn bridge_setup_now() -> Result<Option<BridgeInfo>, String> {
    imp::set_up()
}

#[cfg(target_os = "macos")]
mod imp {
    use std::path::PathBuf;

    use fmlibre_core::bridge_setup::{self, Places, BRIDGE_FILE, LAUNCHER_FILE};

    use super::BridgeInfo;

    fn places() -> Result<Places, String> {
        let home = PathBuf::from(std::env::var_os("HOME").ok_or("找不到用户主目录")?);
        let folder = home.join("Library/Application Support/FM27Trainer");
        Ok(Places {
            bridge: folder.join(BRIDGE_FILE),
            launcher: folder.join(LAUNCHER_FILE),
            steam_users: home.join("Library/Application Support/Steam/userdata"),
        })
    }

    // TODO(Phase 2): 打包后需改为经 AppHandle 解析资源目录，CARGO_MANIFEST_DIR 仅在开发期有效
    fn files_dir() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/macos")
    }

    fn info(status: bridge_setup::BridgeStatus) -> Option<BridgeInfo> {
        Some(BridgeInfo {
            ready: status.ready(),
            installed: status.installed,
            launch_option: status.launch_option,
            steam_running: status.steam_running,
        })
    }

    pub fn status() -> Result<Option<BridgeInfo>, String> {
        let status = bridge_setup::status(&places()?);
        Ok(info(status))
    }

    pub fn set_up() -> Result<Option<BridgeInfo>, String> {
        let status =
            bridge_setup::set_up(&places()?, &files_dir()).map_err(|err| err.to_string())?;
        Ok(info(status))
    }
}

#[cfg(not(target_os = "macos"))]
mod imp {
    use super::BridgeInfo;

    pub fn status() -> Result<Option<BridgeInfo>, String> {
        Ok(None)
    }

    pub fn set_up() -> Result<Option<BridgeInfo>, String> {
        Ok(None)
    }
}
