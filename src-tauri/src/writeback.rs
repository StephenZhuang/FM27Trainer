//! 阵容写回：本模块是唯一调用游戏内存写接口的代码路径（只读路径与之隔离）。
//!
//! 范围仅限己队当前战术的首发 11 槽：写入为 26 槽整块快照（before/after），写后读回
//! 校验，可一键撤销；未知 build 禁用；绝不由轮询或任何自动路径触发。

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, PoisonError};

use fmlibre_core::{layout_for, rtti, Layout, SelectionLayout, GAME_PLUGIN};
use fmlibre_mem::{list_modules, Module, Process};
use serde::Serialize;

use crate::game::{Game, SnapshotError};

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
    /// 当前使用的 tactic block 指针；读取失败或未知为 None（写回不选中未知分组）。
    pub block: Option<u64>,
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

/// FM27 内置布局无 selection 覆盖，但 build profile 可覆盖 `[layout.tactics]`
/// （如 macOS 最新 build 0x1008/0x1020 对应内置 0x1000/0x1018，差值均为 0x18）；
/// 本模块只用该差值定位 list 后的在用索引字节。
fn layout_27() -> Result<Layout, SnapshotError> {
    layout_for(27).ok_or_else(|| SnapshotError::rejected("缺少 FM27 布局"))
}

fn game_plugin(process: &Process) -> Result<Module, SnapshotError> {
    list_modules(process)
        .map_err(SnapshotError::failed)?
        .into_iter()
        .find(|module| module.name.eq_ignore_ascii_case(GAME_PLUGIN))
        .ok_or_else(|| SnapshotError::failed("未找到游戏插件模块"))
}

/// 己队球员的 person id → uid（写回识别与校验共用）。
fn people_uids(
    process: &Process,
    game: &Game,
    layout: &Layout,
) -> Result<HashMap<u32, u32>, SnapshotError> {
    let (Some(selection), p) = (&layout.selection, &layout.player) else {
        return Err(SnapshotError::rejected("布局未放置 selection"));
    };
    let mut people = HashMap::new();
    for player in game
        .players
        .iter()
        .filter(|player| player.club_uid == Some(game.club.uid))
    {
        if let Ok(id) =
            process.read_u32(player.address + p.at(selection.player_person, player.shift))
        {
            people.insert(id, player.uid);
        }
    }
    if people.is_empty() {
        return Err(SnapshotError::rejected("未找到己队球员的 person id"));
    }
    Ok(people)
}

/// 全部 selection 副本的对象地址。
fn selection_objects(
    process: &Process,
    plugin: &Module,
    layout: &Layout,
) -> Result<Vec<u64>, SnapshotError> {
    let selection = layout
        .selection
        .as_ref()
        .ok_or_else(|| SnapshotError::rejected("布局未放置 selection"))?;
    let vtables = rtti::vtables(process, plugin, &selection.class);
    if vtables.is_empty() {
        return Err(SnapshotError::rejected("未找到 selection 类"));
    }
    Ok(rtti::objects(process, plugin, &vtables)
        .map_err(SnapshotError::failed)?
        .into_values()
        .flatten()
        .collect())
}

/// 从 list 头（begin, end, capacity）取出块列表区间；不健全返回 None。
fn block_range(header: &[u8; 24]) -> Option<(u64, u64)> {
    let word = |i: usize| u64::from_le_bytes(header[i * 8..i * 8 + 8].try_into().expect("8 bytes"));
    let (begin, end) = (word(0), word(1));
    if begin == 0 || end <= begin || (end - begin) % 8 != 0 || end - begin > 24 * 8 {
        return None;
    }
    Some((begin, end))
}

/// 在用 tactic block：list 头/块列表/索引字节任一读不出，或索引越界，都视为未知（None）。
fn read_block(
    process: &Process,
    selection: &SelectionLayout,
    object: u64,
    index_at: u64,
) -> Option<u64> {
    let header: [u8; 24] = process
        .read_bytes(object + selection.list, 24)
        .ok()?
        .try_into()
        .ok()?;
    let (begin, end) = block_range(&header)?;
    let bytes = process.read_bytes(begin, (end - begin) as usize).ok()?;
    let blocks: Vec<u64> = bytes
        .as_chunks::<8>()
        .0
        .iter()
        .map(|chunk| u64::from_le_bytes(*chunk))
        .collect();
    let index = process.read_bytes(object + index_at, 1).ok()?;
    blocks.get(usize::from(index[0])).copied()
}

/// 读一份副本的 26 槽与在用 tactic block；非己队副本（多数槽不是己队球员）或
/// 已失效对象（槽块读不出）返回 None；block 未知时为 None（写回不会选中）。
fn read_copy(
    process: &Process,
    selection: &SelectionLayout,
    index_gap: u64,
    object: u64,
    people: &HashMap<u32, u32>,
) -> Option<Copy> {
    let index_at = selection.list.saturating_add(index_gap);
    let block = read_block(process, selection, object, index_at);
    let raw: [u8; SLOTS * 4] = process
        .read_bytes(object + selection.slots, SLOTS * 4)
        .ok()?
        .try_into()
        .ok()?;
    let slots = slots_of(&raw);
    let filled = slots.iter().filter(|&&slot| slot != EMPTY).count();
    let ours = slots
        .iter()
        .filter(|slot| people.contains_key(slot))
        .count();
    if filled == 0 || 2 * ours <= filled {
        return None;
    }
    Some(Copy {
        address: object + selection.slots,
        block,
        slots,
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeGroup {
    pub block: String,
    pub copies: usize,
    pub eleven: Vec<String>,
    pub subs: Vec<String>,
    pub addresses: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeReport {
    pub known_build: bool,
    /// 仅表示可取得读写句柄，不保证系统允许写入。
    pub can_open_writable: bool,
    pub club: String,
    pub game_date: Option<String>,
    pub loads: Option<u64>,
    /// selection 对象总数。
    pub objects: usize,
    /// 属己队的副本数（通过归属过滤）。
    pub copies: usize,
    pub groups: Vec<ProbeGroup>,
}

/// 副本分组：键为（在用 tactic block，前 11 槽 person ids）；未知 block 归 None 键。
type Groups = HashMap<(Option<u64>, [u32; STARTERS]), Vec<Copy>>;

/// 副本扫描结果：分组（未知 block 归 None 键，只展示不写回）与计数。
struct Scan {
    groups: Groups,
    objects: usize,
    copies: usize,
}

/// 全部己队副本按（在用 tactic block，前 11 槽 person ids）分组；同战术的多份副本归一组。
fn scan_groups(
    process: &Process,
    plugin: &Module,
    layout: &Layout,
    people: &HashMap<u32, u32>,
) -> Result<Scan, SnapshotError> {
    let (Some(selection), Some(tactics)) = (&layout.selection, &layout.tactics) else {
        return Err(SnapshotError::rejected("布局未放置 selection/tactics"));
    };
    // 索引字节位于 list 头后 0x18（内置与 macOS build 覆盖 0x1000/0x1018 与 0x1008/0x1020
    // 的差值一致）；上游若变更该差值即拒绝识别。
    let gap = tactics
        .current
        .checked_sub(tactics.tactics)
        .filter(|gap| *gap == 0x18)
        .ok_or_else(|| SnapshotError::rejected("战术布局索引差值非预期，写回识别已取消"))?;
    let objects = selection_objects(process, plugin, layout)?;
    let total = objects.len();
    let mut copies = 0;
    let mut groups: Groups = HashMap::new();
    for object in objects {
        if let Some(copy) = read_copy(process, selection, gap, object, people) {
            copies += 1;
            let eleven: [u32; STARTERS] = copy.slots[..STARTERS].try_into().expect("11 slots");
            groups.entry((copy.block, eleven)).or_default().push(copy);
        }
    }
    Ok(Scan {
        groups,
        objects: total,
        copies,
    })
}

/// 诊断：列出己队全部 selection 副本及其分组（不写内存）。
pub fn probe(game: &mut Game) -> Result<ProbeReport, SnapshotError> {
    let layout = layout_27()?;
    let process = Process::open_read(game.pid).map_err(SnapshotError::failed)?;
    let can_open_writable = Process::open_read_write(game.pid).is_ok();
    let plugin = game_plugin(&process)?;
    let people = people_uids(&process, game, &layout)?;
    let names: HashMap<u32, &str> = game
        .players
        .iter()
        .filter(|player| player.club_uid == Some(game.club.uid))
        .map(|player| (player.uid, player.name.as_str()))
        .collect();
    let label = |person: &u32| {
        if *person == EMPTY {
            return "（空）".to_owned();
        }
        people
            .get(person)
            .and_then(|uid| names.get(uid))
            .map_or_else(|| format!("person:{person}"), |name| (*name).to_owned())
    };

    let scan = scan_groups(&process, &plugin, &layout, &people)?;
    let mut groups: Vec<ProbeGroup> = scan
        .groups
        .into_iter()
        .map(|((block, _), copies)| ProbeGroup {
            block: block.map_or_else(|| "unknown".to_owned(), |block| format!("{block:#x}")),
            copies: copies.len(),
            eleven: copies[0].slots[..STARTERS].iter().map(label).collect(),
            subs: copies[0].slots[STARTERS..STARTERS + 9]
                .iter()
                .filter(|&&slot| slot != EMPTY)
                .map(label)
                .collect(),
            addresses: copies
                .iter()
                .map(|copy| format!("{:#x}", copy.address))
                .collect(),
        })
        .collect();
    groups.sort_by_key(|group| std::cmp::Reverse(group.copies));
    Ok(ProbeReport {
        known_build: game.session.known_build(),
        can_open_writable,
        club: format!("{} ({})", game.club.name, game.club.uid),
        game_date: crate::snapshot::fmt_date(game.session.game_date()),
        loads: game.loads(),
        objects: scan.objects,
        copies: scan.copies,
        groups,
    })
}

fn write_blocks(process: &Process, patches: &[Block]) -> Result<(), SnapshotError> {
    for (done, block) in patches.iter().enumerate() {
        if let Err(error) = process.write_bytes(block.address, &block.after) {
            for back in &patches[..done] {
                let _ = process.write_bytes(back.address, &back.before);
            }
            return Err(SnapshotError::rejected(format!(
                "写入游戏内存失败：{error}"
            )));
        }
    }
    Ok(())
}

fn rollback(process: &Process, patches: &[Block]) {
    for block in patches {
        let _ = process.write_bytes(block.address, &block.before);
    }
}

/// 写回推荐首发（显式操作）：识别当前战术副本组 → 整组写 26 槽 → 读回校验 → 存撤销快照。
/// 失败路径不清空既有快照（是否仍可撤销由 undo 的读档/换队与 ==after 校验兜底）。
pub fn apply(
    game: &mut Game,
    state: &State,
    starter_uids: Vec<u32>,
    expected_uids: Vec<u32>,
) -> Result<ApplyOutcome, SnapshotError> {
    if !game.session.known_build() {
        return Err(SnapshotError::rejected("未验证的游戏版本，写回已禁用"));
    }
    let layout = layout_27()?;
    let process = Process::open_read_write(game.pid).map_err(SnapshotError::failed)?;
    let plugin = game_plugin(&process)?;
    let people = people_uids(&process, game, &layout)?;
    let mut by_uid: HashMap<u32, u32> = HashMap::new();
    for (person, uid) in &people {
        by_uid.insert(*uid, *person);
    }
    check_request(&starter_uids, &expected_uids, &by_uid).map_err(SnapshotError::rejected)?;
    let starters: [u32; STARTERS] = std::array::from_fn(|i| by_uid[&starter_uids[i]]);

    let scan = scan_groups(&process, &plugin, &layout, &people)?;
    let mut matches: Vec<(u64, Vec<Copy>)> = Vec::new();
    for ((block, eleven), copies) in scan.groups {
        let uids: Vec<u32> = eleven
            .iter()
            .filter_map(|person| people.get(person).copied())
            .collect();
        if uids != expected_uids {
            continue;
        }
        match block {
            Some(block) => matches.push((block, copies)),
            // eleven 与当前阵容一致的副本却无法确认在用分组：整体取消，避免只写部分副本留下不一致。
            None => {
                return Err(SnapshotError::rejected(
                    "存在无法识别归属的阵容副本，写回已取消（详见写回诊断）",
                ))
            }
        }
    }
    let target = pick_target(matches).map_err(SnapshotError::rejected)?;

    let mut patches = Vec::new();
    for copy in &target {
        let before = bytes_of(&copy.slots);
        let after = bytes_of(&slot_block_after(&copy.slots, &starters));
        if after != before {
            patches.push(Block {
                address: copy.address,
                before,
                after,
            });
        }
    }
    if patches.is_empty() {
        // 内容已与推荐阵容一致：保留既有撤销快照——上次写回仍留在内存里。
        return Ok(ApplyOutcome {
            copies: 0,
            changed: false,
        });
    }
    // 写前校验：当前值仍是我们读到的 before（读后写前游戏可能改动）。
    for block in &patches {
        let now = process
            .read_bytes(block.address, block.before.len())
            .map_err(SnapshotError::failed)?;
        if now != block.before {
            return Err(SnapshotError::rejected(
                "阵容在校验与写入之间发生了变化，写回已取消",
            ));
        }
    }
    let copies = patches.len();
    write_blocks(&process, &patches)?;
    for block in &patches {
        // 读错误与字节不等同路径处理：全部补丁已写入，先回滚再报错。
        let verified = matches!(
            process.read_bytes(block.address, block.after.len()),
            Ok(now) if now == block.after
        );
        if !verified {
            rollback(&process, &patches);
            return Err(SnapshotError::rejected("写后校验失败，已尝试回滚"));
        }
    }
    *state.0.lock().unwrap_or_else(PoisonError::into_inner) = Some(Applied {
        club_uid: game.club.uid,
        loads: game.loads(),
        patches,
    });
    Ok(ApplyOutcome {
        copies,
        changed: true,
    })
}

/// 撤销上一次写回：读档/换队/阵容被改动后拒绝；校验全部块 == after 才回写 before。
pub fn undo(game: &mut Game, state: &State) -> Result<UndoOutcome, SnapshotError> {
    if !game.session.known_build() {
        return Err(SnapshotError::rejected("未验证的游戏版本，写回已禁用"));
    }
    let applied = state
        .0
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone()
        .ok_or_else(|| SnapshotError::rejected("没有可撤销的写回"))?;
    if applied.club_uid != game.club.uid || applied.loads != game.loads() {
        *state.0.lock().unwrap_or_else(PoisonError::into_inner) = None;
        return Err(SnapshotError::rejected("游戏已读档或换队，撤销不可用"));
    }
    let process = Process::open_read_write(game.pid).map_err(SnapshotError::failed)?;
    for block in &applied.patches {
        let now = process
            .read_bytes(block.address, block.after.len())
            .map_err(SnapshotError::failed)?;
        if now != block.after {
            return Err(SnapshotError::rejected(
                "阵容已被游戏或手动改动，撤销不可用",
            ));
        }
    }
    for (done, block) in applied.patches.iter().enumerate() {
        if let Err(error) = process.write_bytes(block.address, &block.before) {
            for back in &applied.patches[..done] {
                let _ = process.write_bytes(back.address, &back.after);
            }
            return Err(SnapshotError::rejected(format!("撤销写入失败：{error}")));
        }
    }
    for block in &applied.patches {
        // 读错误与字节不等同路径处理：内存已回写 before，先恢复 after 再报错。
        let verified = matches!(
            process.read_bytes(block.address, block.before.len()),
            Ok(now) if now == block.before
        );
        if !verified {
            for again in &applied.patches {
                let _ = process.write_bytes(again.address, &again.after);
            }
            return Err(SnapshotError::rejected(
                "撤销校验失败，已尝试恢复写回后的阵容",
            ));
        }
    }
    let copies = applied.patches.len();
    *state.0.lock().unwrap_or_else(PoisonError::into_inner) = None;
    Ok(UndoOutcome { copies })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn copy(address: u64, block: u64) -> Copy {
        Copy {
            address,
            block: Some(block),
            slots: [EMPTY; SLOTS],
        }
    }

    #[test]
    fn block_range_reads_a_whole_list() {
        let header = |begin: u64, end: u64| {
            let mut bytes = [0u8; 24];
            bytes[..8].copy_from_slice(&begin.to_le_bytes());
            bytes[8..16].copy_from_slice(&end.to_le_bytes());
            bytes
        };
        assert_eq!(block_range(&header(0x5000, 0x5018)), Some((0x5000, 0x5018)));
        // begin 为 0（未初始化）
        assert_eq!(block_range(&header(0, 0x5018)), None);
        // end 不大于 begin
        assert_eq!(block_range(&header(0x5000, 0x5000)), None);
        assert_eq!(block_range(&header(0x5018, 0x5000)), None);
        // 未按 8 字节对齐
        assert_eq!(block_range(&header(0x5000, 0x500c)), None);
        // 超长（超过 24 个块）
        assert_eq!(block_range(&header(0x5000, 0x5000 + 200)), None);
    }

    #[test]
    fn the_largest_group_is_the_target() {
        let groups = vec![
            (1, vec![copy(0x1000, 1)]),
            (2, vec![copy(0x2000, 2), copy(0x3000, 2)]),
        ];
        let target = pick_target(groups).expect("a target");
        assert_eq!(target.len(), 2);
        assert!(target.iter().all(|copy| copy.block == Some(2)));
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
