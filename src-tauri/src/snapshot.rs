use std::collections::BTreeMap;

use fmlibre_core::{FmDate, PlayerSummary, SquadMember, ATTRIBUTE_GROUPS, POSITIONS};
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
    let teams = game
        .session
        .club_teams(&game.club, &game.players)
        .map_err(SnapshotError::failed)?;
    let senior = teams
        .iter()
        .find(|team| team.index == 0)
        .ok_or_else(|| SnapshotError::failed("俱乐部没有高级球队"))?;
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
