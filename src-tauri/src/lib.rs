use fmlibre_core::{find_game, ArraySource, PlayerIndex, Session};
use fmlibre_mem::Process;
use serde_json::{json, Value};

pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![snapshot_preview])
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
