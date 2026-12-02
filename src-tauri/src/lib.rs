mod game;
mod snapshot;

use fmlibre_core::{find_game, ArraySource, PlayerIndex, Session};
use fmlibre_mem::Process;
use game::AppState;
use serde::Serialize;
use serde_json::{json, Value};

pub fn run() {
    tauri::Builder::default()
        .manage(AppState::new())
        .invoke_handler(tauri::generate_handler![
            snapshot_preview,
            bridge_status,
            bridge_setup_now
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[tauri::command]
async fn snapshot_preview() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(read_snapshot)
        .await
        .map_err(|err| err.to_string())?
}

fn read_snapshot() -> Result<Value, String> {
    let pid = find_game(None).map_err(|err| err.to_string())?;
    let process = Process::open_read(pid).map_err(|err| err.to_string())?;
    let session =
        Session::connect(process, ArraySource::ProfileFirst).map_err(|err| err.to_string())?;
    let players = PlayerIndex::new(session.players().map_err(|err| err.to_string())?);
    let staff = session.staff().map_err(|err| err.to_string())?;
    let human_clubs: Vec<u32> = staff
        .iter()
        .filter(|member| member.is_human)
        .filter_map(|member| member.club_uid)
        .collect();
    let club = session
        .clubs()
        .map_err(|err| err.to_string())?
        .into_iter()
        .find(|club| human_clubs.contains(&club.uid))
        .ok_or_else(|| "未找到人类主教练执教的俱乐部".to_string())?;
    let senior = session
        .club_teams(&club, &players)
        .map_err(|err| err.to_string())?
        .into_iter()
        .next()
        .ok_or_else(|| "俱乐部没有球队".to_string())?;
    let mut squad = Vec::new();
    for member in &senior.players {
        let Some(summary) = players.get(member.uid) else {
            continue;
        };
        let details = session
            .player_details(summary)
            .map_err(|err| err.to_string())?;
        squad.push(json!({
            "member": member,
            "summary": summary,
            "details": details,
        }));
    }
    let date = session
        .game_date()
        .map(|date| format!("{}-{:02}-{:02}", date.year, date.month, date.day));
    Ok(json!({
        "pid": pid,
        "gameDate": date,
        "knownBuild": session.known_build(),
        "club": { "uid": club.uid, "name": club.name },
        "squad": squad,
    }))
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
