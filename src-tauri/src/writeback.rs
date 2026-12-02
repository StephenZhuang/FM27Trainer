//! 阵容写回：本模块是唯一调用游戏内存写接口的代码路径（只读路径与之隔离）。
//!
//! 范围仅限己队当前战术的首发 11 槽：写入为 26 槽整块快照（before/after），写后读回
//! 校验，可一键撤销；未知 build 禁用；绝不由轮询或任何自动路径触发。

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, PoisonError};

use serde::Serialize;

/// 空槽位的 person id。
pub const EMPTY: u32 = u32::MAX;
/// 槽位总数：首发 11 + 替补 9 + 余量。
pub const SLOTS: usize = 26;
/// 首发槽数。
pub const STARTERS: usize = 11;

/// 游戏内存中的一份己队战术副本。
#[derive(Debug, Clone)]
pub struct Copy {
    /// 槽位块起始地址（object + selection.slots）。
    pub address: u64,
    /// 当前使用的 tactic block 指针；同战术的多份副本按它归组。
    pub block: u64,
    /// 26 槽 person ids。
    pub slots: [u32; SLOTS],
}

/// 上一次写回的撤销快照；进程内有效，应用重启后不可撤销。
#[derive(Default, Clone)]
pub struct State(pub Arc<Mutex<Option<Applied>>>);

#[derive(Clone)]
pub struct Applied {
    pub club_uid: u32,
    pub loads: Option<u64>,
    pub patches: Vec<Block>,
}

#[derive(Clone)]
pub struct Block {
    pub address: u64,
    pub before: Vec<u8>,
    pub after: Vec<u8>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyOutcome {
    /// 实际写入的块数（仅统计内容发生变化的副本）。
    pub copies: usize,
    pub changed: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoOutcome {
    pub copies: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StateInfo {
    pub can_undo: bool,
}

/// 写回目标：与期望阵容一致的副本组中，副本数最多且唯一的一组。
pub fn pick_target(mut groups: Vec<(u64, Vec<Copy>)>) -> Result<Vec<Copy>, String> {
    groups.retain(|(_, copies)| !copies.is_empty());
    groups.sort_by_key(|(_, copies)| std::cmp::Reverse(copies.len()));
    let Some((_, best)) = groups.first() else {
        return Err("游戏里没有找到与当前阵容一致的己队战术副本，写回已取消".to_owned());
    };
    if groups.len() > 1 && groups[1].1.len() == best.len() {
        return Err("无法唯一确定当前战术的副本，写回已取消".to_owned());
    }
    Ok(best.clone())
}

/// 26 槽的 after 内容：前 11 槽换成推荐首发，替补与空槽保持原值。
pub fn slot_block_after(before: &[u32; SLOTS], starters: &[u32; STARTERS]) -> [u32; SLOTS] {
    let mut after = *before;
    after[..STARTERS].copy_from_slice(starters);
    after
}

/// 写回请求校验：两组 uid 各 11 个且各自无重复；推荐首发必须都在己队（`by_uid` 含 uid）。
pub fn check_request(
    starter_uids: &[u32],
    expected_uids: &[u32],
    by_uid: &HashMap<u32, u32>,
) -> Result<(), String> {
    if starter_uids.len() != STARTERS || expected_uids.len() != STARTERS {
        return Err("写回请求必须包含 11 名首发，写回已取消".to_owned());
    }
    let mut seen = HashSet::new();
    if !starter_uids.iter().all(|uid| seen.insert(*uid)) {
        return Err("推荐首发有重复球员，写回已取消".to_owned());
    }
    seen.clear();
    if !expected_uids.iter().all(|uid| seen.insert(*uid)) {
        return Err("当前阵容有重复球员，写回已取消".to_owned());
    }
    for uid in starter_uids {
        if !by_uid.contains_key(uid) {
            return Err(format!("球员 {uid} 不在己队，写回已取消"));
        }
    }
    Ok(())
}

/// 把 26 槽解码为 u32 数组。
pub fn slots_of(bytes: &[u8; SLOTS * 4]) -> [u32; SLOTS] {
    std::array::from_fn(|i| {
        u32::from_le_bytes(bytes[i * 4..i * 4 + 4].try_into().expect("4 bytes"))
    })
}

/// 把 26 槽编码为字节。
pub fn bytes_of(slots: &[u32; SLOTS]) -> Vec<u8> {
    slots.iter().flat_map(|slot| slot.to_le_bytes()).collect()
}

pub fn state_info(state: &State) -> StateInfo {
    // 锁中毒只可能来自 panic；快照是纯数据，恢复后最坏 can_undo 短暂失真。
    StateInfo {
        can_undo: state
            .0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .is_some(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn copy(address: u64, block: u64) -> Copy {
        Copy {
            address,
            block,
            slots: [EMPTY; SLOTS],
        }
    }

    #[test]
    fn the_largest_group_is_the_target() {
        let groups = vec![
            (1, vec![copy(0x1000, 1)]),
            (2, vec![copy(0x2000, 2), copy(0x3000, 2)]),
        ];
        let target = pick_target(groups).expect("a target");
        assert_eq!(target.len(), 2);
        assert!(target.iter().all(|copy| copy.block == 2));
        let mut addresses: Vec<u64> = target.iter().map(|copy| copy.address).collect();
        addresses.sort();
        assert_eq!(addresses, vec![0x2000, 0x3000]);
    }

    #[test]
    fn no_group_or_a_tie_cancels() {
        assert!(pick_target(vec![]).is_err());
        assert!(pick_target(vec![(1, vec![copy(1, 1)]), (2, vec![copy(2, 2)])]).is_err());
        // 空组不计数：一个 2 副本组仍唯一。
        assert!(pick_target(vec![(1, vec![]), (2, vec![copy(2, 2), copy(3, 2)])]).is_ok());
    }

    #[test]
    fn the_substitutes_and_empty_slots_are_kept() {
        let mut before = [EMPTY; SLOTS];
        for (index, slot) in before.iter_mut().enumerate().take(20) {
            *slot = 100 + index as u32;
        }
        let starters: [u32; STARTERS] = std::array::from_fn(|i| 900 + i as u32);
        let after = slot_block_after(&before, &starters);
        assert_eq!(&after[..STARTERS], &starters);
        assert_eq!(&after[STARTERS..], &before[STARTERS..]);
    }

    #[test]
    fn a_bad_request_is_refused() {
        let by_uid: HashMap<u32, u32> = (1..=30).map(|uid| (uid, uid + 1000)).collect();
        let starters: Vec<u32> = (1..=11).collect();
        let expected: Vec<u32> = (21..=31).collect();
        // 正常请求
        assert!(check_request(&starters, &expected, &by_uid).is_ok());
        // 重复球员
        let mut dup = starters.clone();
        dup[1] = dup[0];
        assert!(check_request(&dup, &expected, &by_uid).is_err());
        // 不在队
        let mut outsider = starters.clone();
        outsider[0] = 99;
        assert!(check_request(&outsider, &expected, &by_uid).is_err());
        // 空槽位混入首发
        let mut empty = starters.clone();
        empty[0] = EMPTY;
        assert!(check_request(&empty, &expected, &by_uid).is_err());
        // 当前阵容重复
        let mut dup_expected = expected.clone();
        dup_expected[1] = dup_expected[0];
        assert!(check_request(&starters, &dup_expected, &by_uid).is_err());
        // 长度不对
        assert!(check_request(&starters[..10], &expected, &by_uid).is_err());
    }

    #[test]
    fn slots_round_trip_through_bytes() {
        let slots: [u32; SLOTS] = std::array::from_fn(|i| 1000 + i as u32);
        let bytes = bytes_of(&slots);
        assert_eq!(bytes.len(), SLOTS * 4);
        assert_eq!(&bytes[..4], &1000u32.to_le_bytes());
        let back: &[u8; SLOTS * 4] = bytes.as_slice().try_into().expect("104 bytes");
        assert_eq!(slots_of(back), slots);
    }
}
