use std::collections::BTreeMap;

use fmlibre_core::{
    sort_players, Buyer, ClubTactic, Finances, FmDate, PlayerDetails, PlayerFilter, PlayerOrder,
    PlayerSummary, Role, ScoutError, ScoutPosition, ScoutRequest, Scouted, SquadMember,
    ATTRIBUTE_GROUPS, PERSONALITY, POSITIONS, ROLES, SCOUT_POSITIONS,
};
use serde::Serialize;
use tauri::State;

use crate::game::{with_game, AppState, Game, SnapshotError};

/// 把 FmDate 格式化为 "YYYY-MM-DD"。
pub fn fmt_date(date: Option<FmDate>) -> Option<String> {
    date.map(|date| format!("{}-{:02}-{:02}", date.year, date.month, date.day))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClubRef {
    pub uid: u32,
    pub name: String,
}

/// 轻量快照：阵容 + 实时状态 + 游戏日期 / 读档计数。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SquadSnapshot {
    pub game_date: Option<String>,
    pub known_build: bool,
    pub loads: Option<u64>,
    pub club: ClubRef,
    pub squad: Vec<RosterPlayer>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RosterPlayer {
    pub uid: u32,
    pub name: String,
    pub age: Option<u16>,
    pub nation: Option<String>,
    /// 可打位置（评分 ≥15），最佳在前。
    pub positions: Vec<&'static str>,
    pub current_ability: u16,
    pub potential_ability: i16,
    pub contract_expires: Option<String>,
    pub transfer_value: Option<i32>,
    pub transfer_listed: bool,
    pub loan_listed: bool,
    /// 位置评分（1–20）按 POSITIONS 键。
    pub position_ratings: BTreeMap<&'static str, u8>,
    /// 属性（1–20）按 ATTRIBUTE_GROUPS 键；0 表示该版本未定位。
    pub attributes: BTreeMap<&'static str, u8>,
    /// 体能 / 锐度 / 疲惫 / 士气 / 伤病 / 停赛，逐次重读。
    pub member: SquadMember,
}

fn ratings(summary: &PlayerSummary) -> (BTreeMap<&'static str, u8>, BTreeMap<&'static str, u8>) {
    let position_ratings = POSITIONS
        .iter()
        .copied()
        .zip(summary.position_ratings)
        .collect();
    let attributes = ATTRIBUTE_GROUPS
        .iter()
        .flat_map(|(_, keys)| keys.iter().copied())
        .zip(summary.attributes.iter().copied())
        .collect();
    (position_ratings, attributes)
}

fn squad_player(summary: &PlayerSummary, member: &SquadMember) -> RosterPlayer {
    let (position_ratings, attributes) = ratings(summary);
    RosterPlayer {
        uid: summary.uid,
        name: summary.name.clone(),
        age: summary.age,
        nation: summary.nation.clone(),
        positions: summary.positions.clone(),
        current_ability: summary.current_ability,
        potential_ability: summary.potential_ability,
        contract_expires: fmt_date(summary.contract_expires),
        transfer_value: summary.transfer_value,
        transfer_listed: summary.transfer_listed,
        loan_listed: summary.loan_listed,
        position_ratings,
        attributes,
        member: member.clone(),
    }
}

pub fn read_squad(game: &mut Game) -> Result<SquadSnapshot, SnapshotError> {
    let senior = game
        .session
        .club_team_at(&game.club, 0, &game.players)
        .map_err(SnapshotError::failed)?;
    let mut squad = Vec::with_capacity(senior.players.len());
    for member in &senior.players {
        if let Some(summary) = game.players.get(member.uid) {
            squad.push(squad_player(summary, member));
        }
    }
    Ok(SquadSnapshot {
        game_date: fmt_date(game.session.game_date()),
        known_build: game.session.known_build(),
        loads: game.loads(),
        club: ClubRef {
            uid: game.club.uid,
            name: game.club.name.clone(),
        },
        squad,
    })
}

#[tauri::command]
pub async fn snapshot_squad(state: State<'_, AppState>) -> Result<SquadSnapshot, SnapshotError> {
    let state = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || with_game(&state, read_squad))
        .await
        .map_err(SnapshotError::failed)?
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TacticsSnapshot {
    pub game_date: Option<String>,
    pub tactics: Vec<ClubTactic>,
}

pub fn read_tactics(game: &mut Game) -> Result<TacticsSnapshot, SnapshotError> {
    let tactics = game
        .session
        .club_tactics(&game.club, &game.players)
        .map_err(SnapshotError::failed)?;
    Ok(TacticsSnapshot {
        game_date: fmt_date(game.session.game_date()),
        tactics,
    })
}

#[tauri::command]
pub async fn snapshot_tactics(
    state: State<'_, AppState>,
) -> Result<TacticsSnapshot, SnapshotError> {
    let state = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || with_game(&state, read_tactics))
        .await
        .map_err(SnapshotError::failed)?
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FinancesSnapshot {
    pub finances: Option<Finances>,
    /// 周薪空间（英镑）：周薪预算减当前工资单；任一侧读不到时为空。
    pub wage_room: Option<i64>,
}

pub fn read_finances(game: &mut Game) -> Result<FinancesSnapshot, SnapshotError> {
    let details = game
        .session
        .club_details(&game.club)
        .map_err(SnapshotError::failed)?;
    let finances = details.and_then(|details| details.finances);
    let wage_room = finances.as_ref().and_then(|finances| {
        let buyer = Buyer {
            club: &game.club,
            transfer_budget: Some(i64::from(finances.transfer_budget)),
            wage_budget: Some(i64::from(finances.wage_budget)),
        };
        game.session.wage_room(&buyer, &game.players)
    });
    Ok(FinancesSnapshot {
        finances,
        wage_room,
    })
}

#[tauri::command]
pub async fn snapshot_finances(
    state: State<'_, AppState>,
) -> Result<FinancesSnapshot, SnapshotError> {
    let state = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || with_game(&state, read_finances))
        .await
        .map_err(SnapshotError::failed)?
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FixturesSnapshot {
    pub game_date: Option<String>,
    /// 赛程是否读取成功；false 时 days 为空（单卡降级）。
    pub available: bool,
    /// 己队未来的比赛日，升序。
    pub days: Vec<String>,
}

pub fn read_fixtures(game: &mut Game) -> Result<FixturesSnapshot, SnapshotError> {
    let today = game.session.game_date();
    let cached = match &game.fixtures {
        Some((day, fixtures)) if Some(*day) == today => Some(fixtures.clone()),
        _ => None,
    };
    let fixtures = match cached {
        Some(fixtures) => fixtures,
        None => {
            // 只缓存成功结果：瞬时读取失败不拖累整个游戏日。
            let read = game.session.fixtures().ok();
            if let (Some(day), Some(fixtures)) = (today, &read) {
                game.fixtures = Some((day, Some(fixtures.clone())));
            }
            read
        }
    };
    let mut days = Vec::new();
    let mut available = false;
    if let (Some(fixtures), Some(today)) = (fixtures, today) {
        if let Ok(team) = game.session.team_object(&game.club, 0) {
            available = true;
            days.extend(
                fixtures
                    .days_of(team)
                    .filter(|&day| day > today)
                    .filter_map(|day| fmt_date(Some(day))),
            );
        }
    }
    Ok(FixturesSnapshot {
        game_date: fmt_date(today),
        available,
        days,
    })
}

#[tauri::command]
pub async fn snapshot_fixtures(
    state: State<'_, AppState>,
) -> Result<FixturesSnapshot, SnapshotError> {
    let state = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || with_game(&state, read_fixtures))
        .await
        .map_err(SnapshotError::failed)?
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetailsSnapshot {
    pub players: Vec<PlayerDetails>,
}

pub fn read_details(game: &mut Game) -> Result<DetailsSnapshot, SnapshotError> {
    let senior = game
        .session
        .club_team_at(&game.club, 0, &game.players)
        .map_err(SnapshotError::failed)?;
    let mut players = Vec::with_capacity(senior.players.len());
    for member in &senior.players {
        if let Some(summary) = game.players.get(member.uid) {
            let details = game
                .session
                .player_details(summary)
                .map_err(SnapshotError::failed)?;
            if let Some(details) = details {
                players.push(details);
            }
        }
    }
    Ok(DetailsSnapshot { players })
}

#[tauri::command]
pub async fn snapshot_details(
    state: State<'_, AppState>,
) -> Result<DetailsSnapshot, SnapshotError> {
    let state = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || with_game(&state, read_details))
        .await
        .map_err(SnapshotError::failed)?
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchSnapshot {
    pub total: usize,
    pub players: Vec<SearchPlayer>,
}

/// 搜索结果的球员摘要（无实时状态）。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchPlayer {
    pub uid: u32,
    pub name: String,
    pub age: Option<u16>,
    pub nation: Option<String>,
    pub club: Option<String>,
    pub club_uid: Option<u32>,
    pub positions: Vec<&'static str>,
    pub current_ability: u16,
    pub potential_ability: i16,
    pub contract_expires: Option<String>,
    pub transfer_value: Option<i32>,
    pub transfer_listed: bool,
    pub loan_listed: bool,
    pub position_ratings: BTreeMap<&'static str, u8>,
    pub attributes: BTreeMap<&'static str, u8>,
}

fn search_player(summary: &PlayerSummary) -> SearchPlayer {
    let (position_ratings, attributes) = ratings(summary);
    SearchPlayer {
        uid: summary.uid,
        name: summary.name.clone(),
        age: summary.age,
        nation: summary.nation.clone(),
        club: summary.club.clone(),
        club_uid: summary.club_uid,
        positions: summary.positions.clone(),
        current_ability: summary.current_ability,
        potential_ability: summary.potential_ability,
        contract_expires: fmt_date(summary.contract_expires),
        transfer_value: summary.transfer_value,
        transfer_listed: summary.transfer_listed,
        loan_listed: summary.loan_listed,
        position_ratings,
        attributes,
    }
}

pub fn read_search(
    game: &mut Game,
    filter: PlayerFilter,
    order: PlayerOrder,
    limit: usize,
) -> Result<SearchSnapshot, SnapshotError> {
    let mut matched: Vec<&PlayerSummary> = game
        .players
        .iter()
        .filter(|player| filter.matches(player))
        .collect();
    let total = matched.len();
    sort_players(&mut matched, order);
    let players = matched
        .iter()
        .take(limit)
        .map(|summary| search_player(summary))
        .collect();
    Ok(SearchSnapshot { total, players })
}

#[tauri::command]
pub async fn search_players(
    state: State<'_, AppState>,
    filter: PlayerFilter,
    order: PlayerOrder,
    limit: Option<usize>,
) -> Result<SearchSnapshot, SnapshotError> {
    let state = state.0.clone();
    let limit = limit.unwrap_or(200).min(1000);
    tauri::async_runtime::spawn_blocking(move || {
        with_game(&state, |game| read_search(game, filter, order, limit))
    })
    .await
    .map_err(SnapshotError::failed)?
}

/// 规则引擎所需的静态权重表：位置 / 性格 / 属性分组 / 角色 / 搜索位置。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogSnapshot {
    pub positions: Vec<&'static str>,
    pub personality: Vec<&'static str>,
    pub attribute_groups: Vec<(&'static str, Vec<&'static str>)>,
    pub roles: Vec<&'static Role>,
    pub scout_positions: Vec<&'static ScoutPosition>,
}

fn read_catalog() -> CatalogSnapshot {
    CatalogSnapshot {
        positions: POSITIONS.to_vec(),
        personality: PERSONALITY.to_vec(),
        attribute_groups: ATTRIBUTE_GROUPS
            .iter()
            .map(|(group, keys)| (*group, keys.to_vec()))
            .collect(),
        roles: ROLES.iter().collect(),
        scout_positions: SCOUT_POSITIONS.iter().collect(),
    }
}

/// 纯静态表，不依赖游戏会话，游戏未运行时也可调用。
#[tauri::command]
pub async fn role_catalog() -> Result<CatalogSnapshot, SnapshotError> {
    tauri::async_runtime::spawn_blocking(read_catalog)
        .await
        .map_err(SnapshotError::failed)
}

fn read_scout(game: &mut Game, request: &ScoutRequest) -> Result<Scouted, SnapshotError> {
    let buyer = {
        let details = game
            .session
            .club_details(&game.club)
            .map_err(SnapshotError::failed)?;
        let finances = details.and_then(|details| details.finances);
        Buyer {
            club: &game.club,
            transfer_budget: finances.as_ref().map(|f| i64::from(f.transfer_budget)),
            wage_budget: finances.as_ref().map(|f| i64::from(f.wage_budget)),
        }
    };
    game.session
        .scout(
            request,
            &buyer,
            &game.players,
            &game.clubs,
            &game.human_clubs,
        )
        .map_err(|err| match err {
            // Memory 类错误说明会话可能已失效，丢会话下次重建；其余（无战术 / 请求校验）
            // 是逻辑错误，重建也无效，保留会话。
            ScoutError::Memory(_) => SnapshotError::failed(err.to_string()),
            _ => SnapshotError::rejected(err.to_string()),
        })
}

#[tauri::command]
pub async fn scout_position(
    state: State<'_, AppState>,
    request: ScoutRequest,
) -> Result<Scouted, SnapshotError> {
    let state = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        with_game(&state, |game| read_scout(game, &request))
    })
    .await
    .map_err(SnapshotError::failed)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fmt_date_pads_month_and_day() {
        assert_eq!(
            fmt_date(Some(FmDate {
                year: 2034,
                month: 8,
                day: 18
            }))
            .as_deref(),
            Some("2034-08-18")
        );
        assert_eq!(fmt_date(None), None);
    }
}
