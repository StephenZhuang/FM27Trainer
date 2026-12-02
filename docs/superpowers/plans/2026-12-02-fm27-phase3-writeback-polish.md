# FM27 助教 Phase 3 写回与打磨实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 按 spec 闸门特性 F7 完成阵容写回（spike 验证 → 集成或废弃），并完成 Phase 3 打磨：设置生效核查、升 rev 演练、双平台手测与验收记录。

**Architecture:** 写回逻辑全部收敛在新模块 `src-tauri/src/writeback.rs`（只读路径不引用它），经独立 `Process::open_read_write` 句柄操作内存。识别"当前战术副本"用三重口径：副本 26 槽多数为己队球员（同上游 selection 语义）、副本前 11 槽映射回 uid 后与前端期望的当前阵容一致、同 tactic block 指针的副本归一组；取匹配组中副本数最多且唯一的一组整组写。写入为 26 槽整块快照（before/after），写后读回校验，撤销校验当前值 == after 后回写 before。前端在卡①对照卡角上提供「应用/撤销」纯图标按钮。

**Tech Stack:** Tauri 2、fmlibre-core 公开 API（`layout_for` / `rtti::{vtables,objects}` / `ClubSummary` / `PlayerIndex` / `Session::known_build`）、fmlibre-mem（`Process::open_read_write` / `write_bytes` / `list_modules`）、vanilla ES modules、vitest。

---

## 前置约定

- spec 是唯一需求事实源：写回范围、保护、spike 硬闸门与废弃条款见 spec「阵容写回模块（闸门特性 F7）」节；本计划不新增需求。
- 执行模式：子代理逐任务 + 双审查（spec 合规 → 代码质量），Important 修复后必须复审；任务间连续执行不停下问进度。
- **真机结论只能由用户给出**：spike 判定（写后界面一致 / 不频繁反向覆盖 / 撤销可恢复）、macOS 与 Windows 手测结果，全部由用户回报后填入「验收记录」节；AI 不得代填、不得声称 Windows 已验证。
- spike 前用户先**在游戏内存档**（应用不写存档文件）；写前提醒一次即可。
- 写回只由用户显式点击触发；任何代码路径不得自动调用 apply/undo。
- 分支：Phase 2 的 `feature/phase2-rules-engine` 尚未合回 develop（等真机验收）。Phase 3 从它切出 `feature/phase3-writeback` 继续（Phase 2 验收通过先合 develop，Phase 3 随后合并）。
- macOS 桥接产物与 tauri dev 的既有事实不变：`cargo` 需 `export PATH="$HOME/.cargo/bin:$PATH"`；改 Rust 后需重启 tauri dev。
- Rust 任务验证门禁：`cargo fmt --check`、`cargo clippy --all-targets`（骨架阶段允许 dead_code 类警告）、`cargo test` 全部通过才算完成。

## 关键事实（调研结论，写代码时直接引用）

- selection 布局在 `layout-macos.toml` / `layout.toml` 的 `[selection]` 段：class `simatch::PREPARED_TACTICS_CREATOR_ARRAY`、list=0x08、slots=0x28、count=26、player_person=0x390；FM27 的 build profiles **没有** selection 布局覆盖（只有 club_finance/tactics 覆盖，如 macOS 最新 build 把 tactics 覆盖为 0x1008/0x1020、内置 0x1000/0x1018，差值均为 0x18），因此 `layout_for(27)` 得到的 selection 与 `Session` 内部使用的完全一致。
- 副本 26 槽 u32 person id，空槽 `0xFFFF_FFFF`；前 11 槽为首发，其后 9 槽替补，其余为空（上游测试注释："Eleven and nine substitutes, the rest empty"）。
- list（0x08 起 24 字节）是 tactic block 指针列表的 (begin,end,capacity)；**list 头后一字节**（0x08+0x18=0x20）是"在用战术"的索引（上游 `club_tactics` 的算法：`selection.list + (tactics.current - tactics.tactics)` = 0x08+0x18）。
- 上游 `club_tactics`（pub）已实现副本过滤（`2 * ours > filled`）、index 取 block、按 (tactic key, 11 人) 合并计数；`tactics[0]`（copies 最多）即在用战术——卡①就是用它。
- 上游撤销语义（selection.rs）：整块 before/after 一次写；撤销时先校验 vtable 与当前值 == after 才回写 before。我们只写槽块（`object + selection.slots`），校验以"当前块 == after"为准，语义等价。
- `Session::known_build()` / `Game::loads()` / `ClubSummary.address|uid` / `PlayerIndex::iter()` / `PlayerLayout::at(offset, shift)` / `person_block_shifts` 全部公开；`Game::connect` 里已有 `pid`（`find_game` 返回值），只需存进 `Game`。
- 写句柄：`Process::open_read_write(pid)`（macOS 经 bridge task port、Windows 直接，两端 fmlibre-mem 均支持）；`write_bytes` 只写堆数据区（拒绝模块映像/代码），槽位块在堆上。
- `Game.players` 是 `PlayerIndex`（可 `iter()`）；`PlayerSummary` 有 `uid/name/address/shift/club_uid`（`shift` 用于 `p.at(...)`）。
- probe/apply 都要做全内存 RTTI 扫描（同 `club_tactics`，上游自注"数秒"）——它们只在用户显式点击时执行，不进入轮询。

---

### Task 1: 写回模块骨架（纯逻辑 + 单测）

**Files:**
- Create: `src-tauri/src/writeback.rs`
- Modify: `src-tauri/src/game.rs:50-98`（`Game` 加 `pub pid`）、`src-tauri/src/lib.rs:1`（`mod writeback;`）

- [x] **Step 1: `Game` 保存 pid**

`game.rs` 的 `Game` 结构体加字段：

```rust
pub struct Game {
    /// 游戏进程 pid；写回模块另开读写句柄时使用。
    pub pid: u32,
    pub session: Session,
    ...
}
```

`connect()` 里 `let pid = fmlibre_core::find_game(None)...` 已有，`Ok(Self { ... })` 中加 `pid,`。

- [x] **Step 2: 写 `writeback.rs` 骨架与纯函数**

```rust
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
    std::array::from_fn(|i| u32::from_le_bytes(bytes[i * 4..i * 4 + 4].try_into().expect("4 bytes")))
}

/// 把 26 槽编码为字节。
pub fn bytes_of(slots: &[u32; SLOTS]) -> Vec<u8> {
    slots.iter().flat_map(|slot| slot.to_le_bytes()).collect()
}

pub fn state_info(state: &State) -> StateInfo {
    // 锁中毒只可能来自 panic；快照是纯数据，恢复后最坏 can_undo 短暂失真。
    StateInfo { can_undo: state.0.lock().unwrap_or_else(PoisonError::into_inner).is_some() }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn copy(address: u64, block: u64) -> Copy {
        Copy { address, block: Some(block), slots: [EMPTY; SLOTS] }
    }

    #[test]
    fn the_largest_group_is_the_target() {
        let groups = vec![(1, vec![copy(0x1000, 1)]), (2, vec![copy(0x2000, 2), copy(0x3000, 2)])];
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
```

- [x] **Step 3: lib.rs 挂模块**

`src-tauri/src/lib.rs` 顶部：

```rust
mod game;
mod snapshot;
mod writeback;
```

- [x] **Step 4: 跑测试与门禁**

```bash
export PATH="$HOME/.cargo/bin:$PATH" && cd src-tauri && cargo fmt --check && cargo clippy --all-targets 2>&1 | tail -5 && cargo test writeback
```

Expected: fmt 无输出；clippy 仅 dead_code 类警告（骨架阶段预期）；5 个测试通过。

- [x] **Step 5: 提交**

```bash
git add src-tauri/src/writeback.rs src-tauri/src/game.rs src-tauri/src/lib.rs
git commit -m "feat: 写回模块骨架与目标选择纯逻辑"
```

---

### Task 2: 副本扫描与诊断命令 writeback_probe

**Files:**
- Modify: `src-tauri/src/writeback.rs`（读内存实现 + ProbeReport）
- Modify: `src-tauri/src/lib.rs`（注册命令）
- Modify: `src/api.js`、`src/main.js`（诊断按钮与输出区）

- [x] **Step 1: writeback.rs 增加读内存实现**

```rust
use fmlibre_core::{layout_for, rtti, Layout, SelectionLayout, GAME_PLUGIN};
use fmlibre_mem::{list_modules, Module, Process};

use crate::game::{Game, SnapshotError};

/// FM27 内置布局无 selection 覆盖；build profile 可覆盖 [layout.tactics]（如 macOS 最新 build
/// 0x1008/0x1020，内置 0x1000/0x1018，差值均为 0x18）。本模块只用差值定位 list 后的在用索引字节。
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
    for player in game.players.iter().filter(|player| player.club_uid == Some(game.club.uid)) {
        if let Ok(id) = process.read_u32(player.address + p.at(selection.player_person, player.shift)) {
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
    let selection = layout.selection.as_ref().ok_or_else(|| SnapshotError::rejected("布局未放置 selection"))?;
    let vtables = rtti::vtables(process, plugin, &selection.class);
    if vtables.is_empty() {
        return Err(SnapshotError::rejected("未找到 selection 类"));
    }
    Ok(rtti::objects(process, plugin, &vtables).map_err(SnapshotError::failed)?.into_values().flatten().collect())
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
fn read_block(process: &Process, selection: &SelectionLayout, object: u64, index_at: u64) -> Option<u64> {
    let header: [u8; 24] = process.read_bytes(object + selection.list, 24).ok()?.try_into().ok()?;
    let (begin, end) = block_range(&header)?;
    let bytes = process.read_bytes(begin, (end - begin) as usize).ok()?;
    let blocks: Vec<u64> = bytes.as_chunks::<8>().0.iter().map(|chunk| u64::from_le_bytes(*chunk)).collect();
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
    let raw: [u8; SLOTS * 4] = process.read_bytes(object + selection.slots, SLOTS * 4).ok()?.try_into().ok()?;
    let slots = slots_of(&raw);
    let filled = slots.iter().filter(|&&slot| slot != EMPTY).count();
    let ours = slots.iter().filter(|slot| people.contains_key(slot)).count();
    if filled == 0 || 2 * ours <= filled {
        return None;
    }
    Some(Copy { address: object + selection.slots, block, slots })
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
    Ok(Scan { groups, objects: total, copies })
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
            addresses: copies.iter().map(|copy| format!("{:#x}", copy.address)).collect(),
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
```

- [x] **Step 2: 注册命令**

`lib.rs`：

```rust
use tauri::State;

#[tauri::command]
pub async fn writeback_probe(state: State<'_, AppState>) -> Result<writeback::ProbeReport, game::SnapshotError> {
    let state = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || game::with_game(&state, writeback::probe))
        .await
        .map_err(game::SnapshotError::failed)?
}
```

注意 `with_game` 的可见性：`game::with_game` 当前是 `pub fn`；`AppState` 是 `pub struct AppState(pub Arc<Mutex<Option<Game>>>)`——`state.0` 可访问。`generate_handler![...]` 追加 `writeback_probe`。

- [x] **Step 3: 前端诊断入口**

`api.js`：

```js
writebackProbe: () => call("writeback_probe"),
```

`main.js` 桥接设置 details 里追加按钮与输出区：

```html
<button id="writeback-probe">写回诊断</button>
<pre id="writeback-probe-output" class="probe"></pre>
```

```js
document.querySelector("#writeback-probe").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  const output = document.querySelector("#writeback-probe-output");
  button.disabled = true;
  output.textContent = "扫描中…";
  try {
    const result = await api.writebackProbe();
    output.textContent = result.ok ? JSON.stringify(result.data, null, 2) : result.message;
  } finally {
    button.disabled = false;
  }
});
```

`styles.css` 加：

```css
.settings .probe { max-height: 260px; overflow: auto; font-size: 11px; color: #999; white-space: pre-wrap; }
```

- [x] **Step 4: 编译与冒烟**

```bash
export PATH="$HOME/.cargo/bin:$PATH" && cd src-tauri && cargo build
```

Expected: 编译通过。tauri dev 重启后（或构建后），浏览器 fixture 模式下确认新按钮可见（点击报 Tauri 未注入属预期；fixture 模式可隐藏诊断按钮——`?fixture` 时整个桥接 details 已存在，诊断按钮点击失败可接受，不特殊处理）。

- [x] **Step 5: 提交**

```bash
git add src-tauri/src/writeback.rs src-tauri/src/lib.rs src/api.js src/main.js src/styles.css
git commit -m "feat: 写回诊断命令与桥接设置入口"
```

---

### Task 3: apply / undo / state 命令

**Files:**
- Modify: `src-tauri/src/writeback.rs`
- Modify: `src-tauri/src/lib.rs`（注册三个命令 + 第二个 managed state）

- [x] **Step 1: 实现 apply**

（`scan_groups` 已在 Task 2 实现，直接复用。）

```rust
fn write_blocks(process: &Process, patches: &[Block]) -> Result<(), SnapshotError> {
    for (done, block) in patches.iter().enumerate() {
        if let Err(error) = process.write_bytes(block.address, &block.after) {
            for back in &patches[..done] {
                let _ = process.write_bytes(back.address, &back.before);
            }
            return Err(SnapshotError::rejected(format!("写入游戏内存失败：{error}")));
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
    let starters: [u32; STARTERS] =
        std::array::from_fn(|i| by_uid[&starter_uids[i]]);

    let scan = scan_groups(&process, &plugin, &layout, &people)?;
    let mut matches: Vec<(u64, Vec<Copy>)> = Vec::new();
    for ((block, eleven), copies) in scan.groups {
        let uids: Vec<u32> = eleven.iter().filter_map(|person| people.get(person).copied()).collect();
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
            patches.push(Block { address: copy.address, before, after });
        }
    }
    if patches.is_empty() {
        // 内容已与推荐阵容一致：保留既有撤销快照——上次写回仍留在内存里。
        return Ok(ApplyOutcome { copies: 0, changed: false });
    }
    // 写前校验：当前值仍是我们读到的 before（读后写前游戏可能改动）。
    for block in &patches {
        let now = process.read_bytes(block.address, block.before.len()).map_err(SnapshotError::failed)?;
        if now != block.before {
            return Err(SnapshotError::rejected("阵容在校验与写入之间发生了变化，写回已取消"));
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
    *state.0.lock().unwrap_or_else(PoisonError::into_inner) =
        Some(Applied { club_uid: game.club.uid, loads: game.loads(), patches });
    Ok(ApplyOutcome { copies, changed: true })
}
```

- [x] **Step 2: 实现 undo 与 state_info**

```rust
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
        let now = process.read_bytes(block.address, block.after.len()).map_err(SnapshotError::failed)?;
        if now != block.after {
            return Err(SnapshotError::rejected("阵容已被游戏或手动改动，撤销不可用"));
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
            return Err(SnapshotError::rejected("撤销校验失败，已尝试恢复写回后的阵容"));
        }
    }
    let copies = applied.patches.len();
    *state.0.lock().unwrap_or_else(PoisonError::into_inner) = None;
    Ok(UndoOutcome { copies })
}
```

- [x] **Step 3: 命令与 managed state**

`lib.rs`：

```rust
.use manage(writeback::State::default())
```

命令：

```rust
#[tauri::command]
pub async fn writeback_apply(
    game: State<'_, AppState>,
    writeback: State<'_, writeback::State>,
    starter_uids: Vec<u32>,
    expected_uids: Vec<u32>,
) -> Result<writeback::ApplyOutcome, game::SnapshotError> {
    let game_state = game.0.clone();
    let writeback = writeback.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        game::with_game(&game_state, |state| writeback::apply(state, &writeback, starter_uids, expected_uids))
    })
    .await
    .map_err(game::SnapshotError::failed)?
}

#[tauri::command]
pub async fn writeback_undo(
    game: State<'_, AppState>,
    writeback: State<'_, writeback::State>,
) -> Result<writeback::UndoOutcome, game::SnapshotError> {
    let game_state = game.0.clone();
    let writeback = writeback.0.clone();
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
```

注意命令参数名：Tauri 2 默认把 Rust snake_case 参数以 camelCase 暴露给 JS（`starterUids` / `expectedUids`）。`generate_handler!` 追加三个命令。`State::inner()` 取出内层引用（`&State<'_, T>` 不自动解引用到 `&T`）。

- [x] **Step 4: 编译与单测**

```bash
export PATH="$HOME/.cargo/bin:$PATH" && cd src-tauri && cargo build && cargo test
```

Expected: 编译通过，全部测试通过。

- [x] **Step 5: 提交**

```bash
git add src-tauri/src/writeback.rs src-tauri/src/lib.rs
git commit -m "feat: 写回应用与撤销命令（写前校验/读回/回滚）"
```

---

### Task 4: 前端写回 UI（卡①应用/撤销）

**Files:**
- Modify: `src/rules/selection.js`、`tests/rules/selection.test.js`
- Modify: `src/cards.js`、`src/main.js`、`src/api.js`、`src/styles.css`

- [x] **Step 1: 先写测试（vitest）**

`tests/rules/selection.test.js` 追加：

```js
import { writebackRequest } from "../../src/rules/selection.js";

describe("writebackRequest", () => {
  it("按槽序给出推荐首发与当前阵容 uid", () => {
    const result = { assignments: [{ starter: { uid: 1 } }, { starter: { uid: 2 } }] };
    const slots = [{ player: 11 }, { player: null }];
    expect(writebackRequest(result, slots)).toEqual({
      starterUids: [1, 2],
      expectedUids: [11, null],
    });
  });

  it("缺位槽输出 null", () => {
    const result = { assignments: [{ starter: null }] };
    expect(writebackRequest(result, [{ player: 11 }]).starterUids).toEqual([null]);
  });
});
```

Run: `npm test` — 先见证失败（`writebackRequest` 不存在）。

- [x] **Step 2: selection.js 实现**

```js
// 写回请求：推荐首发 uid 与当前阵容 uid（按槽序；null 表示该边缺位，由调用方拦截）。
export function writebackRequest(result, slots) {
  return {
    starterUids: result.assignments.map((row) => row.starter?.uid ?? null),
    expectedUids: slots.map((slot) => slot.player ?? null),
  };
}
```

Run: `npm test` — 通过。

- [x] **Step 3: api.js 增加调用**

```js
writebackApply: (starterUids, expectedUids) => call("writeback_apply", { starterUids, expectedUids }),
writebackUndo: () => call("writeback_undo"),
writebackState: () => call("writeback_state"),
```

- [x] **Step 4: cards.js 卡①按钮**

`renderSelection` 中（第 4 行 import 追加 `writebackRequest`）：

```js
import { pickXI, lineupText, writebackRequest } from "./rules/selection.js";
```

- 计算（expected 侧同样校验：游戏当前首发有空缺时按钮禁用并以 title 说明）：

```js
const request = writebackRequest(result, tactics[0].slots);
const startersReady = request.starterUids.every((uid) => uid !== null);
const expectedReady = request.expectedUids.every((uid) => uid !== null);
const canApply = state.writebackEnabled && !state.writebackBusy && startersReady && expectedReady;
```

- 模板在表格后追加按钮容器（替换原单独 `#copy-lineup` 位置；在途时两按钮均禁用）：

```js
const actions = state.writebackEnabled
  ? `<div class="card-actions">
       <button id="copy-lineup" title="复制对照卡">⧉</button>
       <button id="apply-game" title="${expectedReady ? "应用到游戏" : "游戏当前首发有空缺"}" ${canApply ? "" : "disabled"}>✓</button>
       ${state.writebackCanUndo ? `<button id="undo-game" title="撤销写回" ${state.writebackBusy ? "disabled" : ""}>↺</button>` : ""}
     </div>`
  : `<button class="copy" id="copy-lineup" title="复制对照卡">⧉</button>`;
```

- 写回结果提示：模板末尾按 `writebackMessage` 渲染（失败用 warn 色；padding-right 避免被右下角按钮遮挡）：

```js
${state.writebackMessage ? `<p class="writeback-note${state.writebackError ? " warn" : ""}" id="writeback-note">${state.writebackMessage}</p>` : ""}
```
- 事件：

```js
body.querySelector("#apply-game")?.addEventListener("click", () => handlers.onApplyToGame?.(result, tactics[0].slots));
body.querySelector("#undo-game")?.addEventListener("click", () => handlers.onUndoWriteback?.());
```

- [x] **Step 5: styles.css**

```css
.card .card-actions { position: absolute; right: 8px; bottom: 8px; display: flex; gap: 6px; }
.card .card-actions button { background: none; border: none; color: #888; cursor: pointer; }
.card .card-actions button:disabled { color: #444; cursor: default; }
.card .writeback-note { margin: 6px 0 0; padding-right: 64px; color: #777; }
.card .writeback-note.warn { color: #e6a23c; }
```

- [x] **Step 6: main.js 接线**

导入 `writebackRequest`；新增状态与 handlers：

```js
let writeback = { canUndo: false, busy: false, error: false, message: "" };
let writebackSeq = 0;

// 撤销可用性以后端快照为准（重复应用无变化时快照仍保留）。
async function syncWritebackState() {
  const state = await api.writebackState();
  if (state.ok) writeback.canUndo = state.data.canUndo;
}

async function onApplyToGame(result, slots) {
  if (writeback.busy) return;
  const request = writebackRequest(result, slots);
  if (request.starterUids.some((uid) => uid === null)) {
    writeback.error = true;
    writeback.message = "推荐首发不完整，无法写回";
    renderAll();
    return;
  }
  if (request.expectedUids.some((uid) => uid === null)) {
    writeback.error = true;
    writeback.message = "游戏当前首发有空缺，无法写回";
    renderAll();
    return;
  }
  const seq = ++writebackSeq;
  writeback.busy = true;
  writeback.error = false;
  writeback.message = "写回中…";
  renderAll();
  try {
    const response = await api.writebackApply(request.starterUids, request.expectedUids);
    if (seq !== writebackSeq) return;
    if (!response.ok) {
      writeback.error = true;
      writeback.message = response.message || "写回失败";
      return;
    }
    await syncWritebackState();
    if (seq !== writebackSeq) return;
    writeback.message = response.data.changed ? `已写入 ${response.data.copies} 份副本` : "阵容一致，无需写入";
    void poller.refreshMid();
    void poller.refreshLight();
  } finally {
    if (seq === writebackSeq) {
      writeback.busy = false;
      renderAll();
    }
  }
}

async function onUndoWriteback() {
  if (writeback.busy) return;
  const seq = ++writebackSeq;
  writeback.busy = true;
  writeback.error = false;
  renderAll();
  try {
    const response = await api.writebackUndo();
    if (seq !== writebackSeq) return;
    await syncWritebackState();
    if (seq !== writebackSeq) return;
    writeback.error = !response.ok;
    writeback.message = response.ok ? `已撤销 ${response.data.copies} 份副本` : response.message || "撤销失败";
    if (response.ok) {
      void poller.refreshMid();
      void poller.refreshLight();
    }
  } finally {
    if (seq === writebackSeq) {
      writeback.busy = false;
      renderAll();
    }
  }
}
```

启动同步：`boot()` 成功后调用 `void syncWritebackState().then(renderAll);`（fixture 模式下该调用被 api 层捕获为 `ok:false`，无副作用）。

`renderAll` 传参追加：

```js
renderCards(cardsRoot, {
  ...derived,
  scoutResults,
  scanError,
  scanning,
  writebackEnabled: Boolean(window.__TAURI__?.core?.invoke) && Boolean(derived.squad.knownBuild),
  writebackCanUndo: writeback.canUndo,
  writebackBusy: writeback.busy,
  writebackError: writeback.error,
  writebackMessage: writeback.message,
}, settings, handlers);
```

`handlers` 追加 `onApplyToGame, onUndoWriteback`。

- [x] **Step 7: 单测与构建**

```bash
npm test && npm run build
```

Expected: vitest 全通过；Vite 构建通过。

- [x] **Step 8: 浏览器 fixture 冒烟**

启动 dev URL（tauri dev 的 Vite 部分或 `npx vite`），打开 `?fixture`：卡①无写回按钮（`writebackEnabled=false`）、复制按钮正常、布局不重叠（按钮仍贴右下角）。

- [x] **Step 9: 提交**

```bash
git add src/rules/selection.js tests/rules/selection.test.js src/api.js src/cards.js src/main.js src/styles.css
git commit -m "feat: 卡①写回应用/撤销按钮与状态提示"
```

---

### Task 5: 代码侧预验证

**Files:** 无新增（验证任务）

- [x] **Step 1: 全量检查**

```bash
export PATH="$HOME/.cargo/bin:$PATH" && cd src-tauri && cargo build && cargo test
cd .. && npm test && npm run build
```

Expected: 全部通过。

- [x] **Step 2: 重启 tauri dev 确认应用正常**

停掉旧 dev 任务，重新 `npm run tauri dev`（后台，日志看 `Running` 行或应用窗口出现）；浏览器打开 dev URL `?fixture` 冒烟四卡回归（写回按钮不出现、其他卡不变）。

- [x] **Step 3: 提交（如有微调）**

无代码变化则跳过。

---

### Task 6: spike 真机验证（用户参与，硬闸门）

**Files:**
- Modify: `docs/superpowers/plans/2026-12-02-fm27-phase3-writeback-polish.md`（验收记录节）

前置：用户启动游戏并读档，**先在游戏内存档**；应用运行、桥接就绪。

- [ ] **Step 1: 用户操作：写回诊断对照**

用户点击看板「桥接设置 → 写回诊断」，将输出复制给 AI。检查（AI 与用户共同核对）：

- `knownBuild: true`、`canOpenWritable: true`（仅句柄可得，不保证系统允许写入）
- `objects` / `copies` 计数：`copies` 应 ≥ 最大组副本数（多数 selection 对象会被归属过滤）
- `groups` 数量与每组 `copies`/`eleven`/`subs`；出现 `block: "unknown"` 的组说明该组只诊断、写回会拒绝或忽略
- 最大组的 11 人是否与游戏内「战术 → 选择阵容」界面的首发一致（含位置序）

若最大组与游戏阵容不一致或组数/tie 异常 → 中止，排查后再继续（spike 未完成不进入 Step 2）。

- [ ] **Step 2: 用户操作：写回**

在看板卡①点「✓ 应用到游戏」（可先用锁定/轮换调整推荐名单使与游戏内不同）。预期提示"已写入 N 份副本"。

- [ ] **Step 3: 用户观察（硬闸门）**

1. 切换回游戏阵容界面：首发是否立即变为推荐名单（**写后界面一致**）
2. 游戏内继续若干分钟 / 推进一天（未存档观察）：阵容是否保持（**不频繁反向覆盖**）；看板轮询同步显示新阵容
3. 游戏内存档并读档一次：阵容保持
4. 点「↺ 撤销」：游戏阵容恢复原样（**撤销可恢复**）

- [ ] **Step 4: 记录判定**

用户逐条回报通过/失败与现象，AI 填入本计划「验收记录」节：

```markdown
### 写回 spike（2026-12-0X，macOS，build <指纹>）

| 闸门 | 结果 | 现象 |
|------|------|------|
| 写后游戏界面显示与写入一致 | 用户填 | 用户填 |
| 游戏不频繁反向覆盖 | 用户填 | 用户填 |
| 撤销可恢复 | 用户填 | 用户填 |

结论：用户填（通过 → 保留写回 / 不通过 → 执行 Task 7 废弃分支）
```

三条全通过 → spike 通过，写回保留；任一失败 → 执行 Task 7。

---

### Task 7: 废弃分支（仅当 spike 不通过）

**Files:**
- Delete: `src-tauri/src/writeback.rs`
- Modify: `src-tauri/src/lib.rs`、`src-tauri/src/game.rs`（撤销 pid 字段）、`src/api.js`、`src/cards.js`、`src/main.js`、`src/styles.css`、`src/rules/selection.js`、`tests/rules/selection.test.js`
- Modify: `docs/superpowers/specs/2026-12-02-fm27-ai-analyst-design.md`（写回节标注废弃——**需用户确认后再改 spec**）

- [ ] **Step 1: 按 spec 废弃条款移除写回**

删除写回模块、命令注册、前端按钮/诊断入口、`writebackRequest` 与其测试；卡①保留分析 + 对照卡。`Game.pid` 若他处无用一并移除。

- [ ] **Step 2: 更新 spec 写回节**

经用户确认后，在 spec「阵容写回模块（闸门特性 F7）」节标注「spike 未通过，按废弃条款移除（记录日期与原因）」。

- [ ] **Step 3: 验证与提交**

```bash
export PATH="$HOME/.cargo/bin:$PATH" && cd src-tauri && cargo build && cd .. && npm test && npm run build
git add -A && git commit -m "refactor: 按闸门结论移除写回模块"
```

---

### Task 8: 设置项生效核查（对照 spec）

**Files:** 核对为主；若发现缺口按 doc-first 修复（先说明再改）

- [x] **Step 1: 逐项核对**

| spec 要求 | 代码位置 | 核对点 |
|-----------|----------|--------|
| 阈值全部可设置（spec 121-126） | `src/settings.js` SETTING_FIELDS | 11 项 + 排除位置均生效于规则引擎/scout 参数 |
| 轮换档 | 卡①滑杆 + `settings.rotation` | 0–100 即时生效 |
| 刷新分层（spec 75） | `src/poll.js` | 轻 7s / 中 60s / 折叠轻量 30s / 重扫描 TTL 10min + 游戏日期变化失效 |
| 窗口（spec 73） | `src/shell.js` | 置顶切换、折叠为 64px 条、位置与高度记忆 |

- [x] **Step 2: 结论**

无缺口 → 任务完成（产物为 Task 10 手测清单条目）；发现偏差 → 按「改动前说明文件/影响/风险」修复并单独提交。

---

### Task 9: 升 rev 演练（流程脚本化）

**Files:**
- Create: `scripts/check-rev.sh`
- Modify: `docs/superpowers/plans/2026-12-02-fm27-phase3-writeback-polish.md`（演练记录）

- [x] **Step 1: 创建一致性校验脚本**

```bash
#!/bin/sh
# 校验 src-tauri/Cargo.toml 与 scripts/build-bridge.sh 锁定的 fmlibre rev 一致。
set -eu
cd "$(dirname "$0")/.."
cargo_rev=$(sed -n 's/.*rev = "\([0-9a-f]\{40\}\)".*/\1/p' src-tauri/Cargo.toml | head -1)
bridge_rev=$(sed -n 's/^REV="\([0-9a-f]\{40\}\)".*/\1/p' scripts/build-bridge.sh | head -1)
if [ -z "$cargo_rev" ] || [ -z "$bridge_rev" ]; then
  echo "无法从 Cargo.toml 或 build-bridge.sh 解析 rev" >&2
  exit 1
fi
if [ "$cargo_rev" != "$bridge_rev" ]; then
  echo "rev 不一致：Cargo.toml=$cargo_rev build-bridge.sh=$bridge_rev" >&2
  exit 1
fi
echo "rev 一致：$cargo_rev"
```

`chmod +x scripts/check-rev.sh`，运行 Expected: `rev 一致：eec46c6e...`。

- [x] **Step 2: 演练**

```bash
git ls-remote https://github.com/tozmoz/FMLibreEditor.git HEAD
scripts/check-rev.sh
```

- 若上游 HEAD ≠ 当前 rev：按流程升级两处 rev → `cargo update -p fmlibre-core -p fmlibre-mem` → `scripts/build-bridge.sh` 重建桥接 → `cargo build` 修任何 API 变动 → `scripts/check-rev.sh` 复验 → 提交 `chore: 升级 fmlibre rev 至 <short>`，并在验收记录中注明。
- 若上游 HEAD = 当前 rev：演练退化为流程验证（脚本通过 + 文档记录升级/回滚步骤：改两处 rev、cargo update、重建桥接、重编译、check-rev 复验；回滚为 `git checkout` 两处文件 + 同样流程）。

演练记录（2026-12-02）：上游 HEAD = `eec46c6ec9e28960879d28cad23a58fe41b1e2f0` = 锁定 rev，演练退化为流程验证，`scripts/check-rev.sh` 输出「rev 一致」。升级/回滚步骤如上，与脚本提交一并生效。

- [x] **Step 3: 提交**

```bash
git add scripts/check-rev.sh
git commit -m "chore: 增加 fmlibre rev 一致性校验脚本"
```

---

### Task 10: 双平台手测与验收记录（用户参与）

**Files:**
- Modify: `docs/superpowers/plans/2026-12-02-fm27-phase3-writeback-polish.md`（验收记录节）

- [ ] **Step 1: macOS 手测清单（用户执行）**

含 Phase 2 遗留（四卡出数 / 受伤红警 ≤7s / 锁定 / 排序展开 / 扫描两组 / 设置持久化 / 复制 / 抽查 3 条 / 内存观察）+ Phase 3 新增：

1. 写回：应用 → 游戏界面一致 → 继续游戏观察 → 撤销恢复（若 spike 已覆盖可复用结论）
2. 写回禁用：不可撤销时按钮不出现；未知 build 时按钮禁用（如有条件）
3. 刷新分层：轻量 ~7s 更新、中量 ~60s、折叠后降频
4. 窗口：置顶切换、折叠/展开、位置与高度记忆（重启应用验证）
5. 设置项：修改阈值立即影响四卡、重载后保留

- [ ] **Step 2: Windows 手测清单（用户实机执行）**

历史 #17 + Phase 3：连接 → 四卡出数 → 刷新 → 写回（若保留）→ 撤销 → 窗口行为。AI 不代填、不声称已验证。

- [ ] **Step 3: 记录**

用户回报逐条结果，AI 填入验收记录节；失败项建修复任务，修完由用户复验对应条目。

---

### Task 11: 文档回写与收尾

**Files:**
- Modify: `docs/superpowers/plans/2026-12-02-fm27-phase3-writeback-polish.md`（勾选与收尾）

- [ ] **Step 1: 计划收尾**

勾选全部已完成步骤；补「验收记录」「风险与备注」节完整信息。

- [x] **Step 2: 文档漂移检查**

对照 spec 逐条核对代码：写回触发/范围/保护/废弃条款、设置项、刷新分层、窗口；发现缺口列出待补任务并与用户确认。

- [ ] **Step 3: 提交**

```bash
git add docs/superpowers/plans/2026-12-02-fm27-phase3-writeback-polish.md
git commit -m "docs: Phase 3 计划收尾与验收记录"
```

分支合并（等用户手测通过后执行）：`feature/phase2-rules-engine` 先合 develop，`feature/phase3-writeback` 随后合并；合并后删本地 + 远端 feature 分支。

---

## 验收记录

（执行中填写）

### 代码侧

| 项 | 结果 | 证据 |
|---|---|---|
| Task 1 写回模块骨架 | 通过（spec + 质量双审查） | 9a9999c（质量修复后 APPROVED） |
| Task 2 写回诊断 | 通过（双审查） | d56a711 + 8635204（保守容错修复后 APPROVED） |
| Task 3 apply/undo/state | 通过（双审查） | 899801a + c3a77dc（快照保留/读回回滚修复后 APPROVED）；计划同步 fae89a3 |
| Task 4 前端写回 UI | 通过（双审查） | af87dfd + 4432e53（防重入/缺位校验修复后 APPROVED）；计划同步 26c3b1d |
| Rust 门禁 | `cargo fmt --check`、`cargo clippy --all-targets` 零警告、`cargo test` 7 passed | 2026-12-02 |
| 前端门禁 | vitest 44 passed、Vite build 通过 | 2026-12-02 |
| fixture 冒烟 | 四卡正常；卡①仅 ⧉ 复制（无 ✓/↺、无 .card-actions）；无控制台错误 | 2026-12-02，tauri dev 重启后浏览器 `?fixture` |
| Task 8 设置项生效核查 | 无缺口：11 项阈值 + 排除位置均接入规则引擎/scout 参数；刷新分层与窗口行为符合 spec | 2026-12-02 |
| Task 9 rev 演练 | 上游 HEAD == 锁定 rev `eec46c6`；`scripts/check-rev.sh` 通过（流程验证） | 2026-12-02 |

### 写回 spike（真机，用户参与）

（待填：Task 6 模板）

### macOS 手测

（待用户回报后填）

### Windows 手测

（待用户实机回报后填；AI 不代填）

### 升 rev 演练

上游 HEAD（2026-12-02）= `eec46c6ec9e28960879d28cad23a58fe41b1e2f0` = 锁定 rev，无需升级；`scripts/check-rev.sh` 运行通过（输出「rev 一致」）。升级/回滚步骤见 Task 9。

### 文档漂移检查（2026-12-02）

| spec 条目 | 结论 |
|---|---|
| F7 触发（用户显式点击，绝不自动写） | 无缺口：唯一入口为卡①「✓」按钮 → `onApplyToGame` → `writeback_apply`；probe 同为显式按钮；轮询/启动路径无任何写调用 |
| F7 范围（首发 11 + 替补 9 槽位，多副本一致，不碰命名列表/属性/资金/合同/战术参数） | 无缺口：写入仅 selection 对象 26 槽块（前 11 槽替换为推荐，替补与空槽按原值回写）；全仓 `write_bytes` / `open_read_write` 只出现在 `writeback.rs` |
| F7 保护（写前快照 / 写后读回 / 一键撤销 / 仅己队 / 未知 build 禁用） | 无缺口：Applied 存 before/after 且写前校验当前值 == before；写后读回 != after 即回滚；undo 校验 club/loads 与全块 == after；`2*ours > filled` 归属过滤 + `check_request` 仅己队；`known_build` 前后端双闸 |
| F7 废弃条款 | 待 spike（Task 6）判定；Task 7 分支保留未执行 |
| 设置项（spec 卡④「全部阈值可设置」） | 已补齐（2026-12-02 用户确认，5f6ef2f）：①面板增加「身价下限」（`valueMin`，默认 1M；卡②卖标签与卡④卖人判定共用）；②「潜力股年龄上限」更名为「年轻替补年龄上限」并同步 `.qoder/rules/40`（口径不变：卡③年龄结构判定用；潜力股扫描按上游 Future purpose 固定 ≤21） |
| 刷新分层（轻 5–10s / 中 60s / 重手动 + 10min + 游戏日失效 / 折叠降频） | 无缺口：轻 7s、中 60s、折叠轻量 30s；scoutCache TTL 10min 且按游戏日键失效；俱乐部或游戏日变化清空扫描结果 |
| 窗口（无边框 / 置顶 / 折叠窄条含预警数 + 俱乐部 + 日期 / 位置记忆） | 无缺口：`decorations: false`、alwaysOnTop 默认开、折叠 64px 保留 statusbar（红警数/俱乐部/日期）、位置与高度存 localStorage |

### 最终集成审查（2026-12-02，develop..HEAD 58 提交，33 文件 +4646/−143）

Critical 无（写调用仅 writeback.rs、闭环完整、IPC 契约成立、锁序一致）；Important 3 项、Minor 6 项。

| 项 | 处置 | 证据/说明 |
|---|---|---|
| Important 1：卡④缺「工资与贡献倒挂」维度 | 用户确认按现状，spec 卡④判据修订 | ac87304：卖 = 年龄过线 + 边缘 + 身价下限；F4 措辞同步 92deed5 |
| Important 2：写回未用会话布局，`layout_for(27)` 使 `gap==0x18` 校验恒真 | 改用 `game.session.layout`（profile 解析后），保留差值校验 | f6cb3ab |
| Important 3：scoutCache 键缺俱乐部归属 | 键补 club uid | 21ff697 |
| Minor 4：`open_read_write` 失败按 failed 丢弃会话 | 映射 `rejected` 保留会话 | f6cb3ab |
| Minor 5：`writeback_state` 不校验 loads/club（读档后 canUndo 残留至点击撤销） | 登记，不修 | 撤销点击时会拒绝，无错写风险 |
| Minor 6：索引字节越界返回 None，异常存档会永久拒绝写回 | 登记，不修 | 仅诊断可见，保守方向安全 |
| Minor 7：隐式阈值未可设（0.85 主力线、transfer 老化复用 sellAge、轮换加权 8/6） | 登记，不修 | spec 未要求全部暴露 |
| Minor 8：测试缺口（卡② 28/27 卖线、卡③ 23/24 prospectAge 边界、锁定压红警；undo 读档失效仅手测） | 登记，不修 | 手测覆盖 |
| Minor 9：就绪度备注（lib.rs TODO 为既有项、poll.js search 死路径、HEAVY_TTL 双份已登记） | 登记 | 无调试残留；rev 锁定三处一致（eec46c6） |
| 复审（4 项修复） | 全通过 | session.layout 语义与上游一致、cacheKey 无副作用、rejected 映射正确、spec 与 contracts.js 逐条一致 |
| 复审残留 2 处 | 已修 | spec F4 措辞 92deed5、布局差值注释 88f761a（Windows 内置 0x1010/0x1028、macOS 内置 0x1000/0x1018、覆盖 0x1008/0x1020，差值均 0x18） |

## 风险与备注

- **写回行为未知**（spec 风险项）：多副本同步与游戏反向覆盖由 spike 闸门裁决；不通过即整体移除写回（Task 7）。
- **写回快照是进程内状态**：应用重启后不可撤销（可接受，登记）；读档/换队后撤销自动失效。
- **RTTI 扫描耗时数秒**：probe/apply 只在显式点击时执行；执行期间 `with_game` 持锁，轮询排队等待，属预期。
- **前端契约**：`writeback_apply` 参数为 camelCase（`starterUids`/`expectedUids`）；`starterUids` 含 null 时前端拦下。
- **窗口极小竞态**：读槽与写槽之间游戏若改动阵容（如比赛中换人），写前校验（当前值 == before）会拦下；写后校验失败自动回滚。
- **多战术同 11 人**：两个战术副本组 copies 相等时无法唯一确定，写回拒绝（保守）；spike 时观察真实存档的组分布。
- **fixture 模式**：无 Tauri 时写回按钮不渲染；诊断按钮点击报错可接受。
