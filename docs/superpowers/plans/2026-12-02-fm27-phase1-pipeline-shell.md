# FM27 AI 助教 Phase 1（管线与壳）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 建立常驻游戏会话与分层刷新数据管线（四卡所需全部快照命令），并把窗口改造成无边框、置顶、可折叠、位置记忆的悬浮窗壳，含断线与未读档等待态。

**Architecture:** Rust 侧新增 `Game` 常驻会话（Session + PlayerIndex + ClubIndex + 己队，读档计数侦测变化后整体重建），快照命令按轻量 / 中量 / 重量分层，全部经 `with_game` 持锁 + `spawn_blocking` 执行；失败以结构化 `SnapshotError`（noGame / noSave / failed）返回，前端进入等待态而非崩溃。前端 vanilla ES modules：`api.js`（IPC 封装）、`poll.js`（刷新调度：轻量 7s、折叠 30s、中量 60s、重量手动 + 10min 缓存 + 游戏日期失效）、`shell.js`（窗口控制与位置记忆）、`main.js`（组装与状态渲染）。四卡规则引擎不在本阶段（Phase 2）。

**Tech Stack:** Tauri 2（withGlobalTauri）、fmlibre-core git rev `eec46c6ec9e28960879d28cad23a58fe41b1e2f0`、serde/serde_json、vanilla ES modules、Vite 7。无新增依赖。

**基线分支：** `feature/phase1-pipeline-shell`，从 `feature/phase0-foundation` 切出（Phase 0 分支因 Windows 验收未完成尚未合并 develop，Phase 1 链式依赖它）。

**硬性约束（本阶段每个任务都必须遵守）：**

- 只读：仅调用 fmlibre-core 读接口（`club_teams` / `players` / `clubs` / `staff` / `company_details` / `fixtures` / `team_object` / `club_tactics` / `player_details` / `wage_room` / `loads`）；禁止任何写接口（transfer / selection 写入 / `vouch_for_save` / boost 等）。
- 不引入第二套依赖，无新增 npm / Cargo 依赖。
- 界面中文；只留数据与必要标签，不写解释性句子；文案不得加说明文字。
- 每条命令必须 `async` + `tauri::async_runtime::spawn_blocking`（v2 中非 async 命令跑主线程）。
- 禁止 `unwrap()` / `expect()` 用于可失败路径导致 panic；仅允许对「刚写入的 Some」做不失败断言。
- 提交前：Rust 侧 `cargo fmt --check` 通过、`cargo clippy -- -D warnings` 无警告；前端 `npm run build` 通过。构建/测试非交互后台运行；`tauri dev` 用显式长超时（≥7200000ms），等日志出现 `Running` 判定就绪后停止或保留。
- Windows 只能由用户实机验证，AI 不得代为声明通过。

---

## 文件结构总览

| 文件 | 动作 | 职责 |
|------|------|------|
| `src-tauri/src/game.rs` | 新建 | 常驻会话：连接 / 读档侦测 / 错误分类 / 断线丢弃 |
| `src-tauri/src/snapshot.rs` | 新建 | 五类快照命令与 DTO（轻 / 中 / 重） |
| `src-tauri/src/lib.rs` | 修改 | 注册模块、状态与命令；删除 Phase 0 的 `snapshot_preview` |
| `src-tauri/tauri.conf.json` | 修改 | 无边框、置顶、最小尺寸 |
| `src/api.js` | 新建 | invoke 封装 + 错误归一 |
| `src/poll.js` | 新建 | 分层刷新调度 + 读档检测 + 重量缓存 |
| `src/shell.js` | 新建 | 窗口控制：折叠 / 置顶 / 位置记忆 / 关闭 |
| `src/main.js` | 重写 | 壳 UI 组装、状态渲染、四卡占位、桥接设置 |
| `src/styles.css` | 重写 | 暗色看板样式与折叠态 |

---

### Task 0: 创建 Phase 1 功能分支

**Files:**
- 无代码改动

- [ ] **Step 1: 确认基线并切分支**

```bash
cd /Users/stephenzhuang/workspace/qoderWorkspace/FM27Trainer
git status              # 工作区干净（无未提交改动）
git switch feature/phase0-foundation
git switch -c feature/phase1-pipeline-shell
```

Expected: 处于 `feature/phase1-pipeline-shell`，起点为 Phase 0 最新提交（macOS 验收 + 规则回写之后）。

---

### Task 1: Rust 常驻会话层（game.rs）

**Files:**
- Create: `src-tauri/src/game.rs`
- Modify: `src-tauri/src/lib.rs:1-15`

**背景：** 上游 `Session` 连接一次后可长驻（官方 app 即 `Mutex<Option<Connection>>` 模式）。读档 / 换档会使已读索引失效，上游提供 `Session::loads() -> Option<u64>`（游戏启动以来已加载存档的计数）；计数变化即整体重建会话（重新 `Session::connect`，数秒）。读取失败即丢弃会话，下次命令自动重连或返回 noGame 等待态。

- [ ] **Step 1: 写 `src-tauri/src/game.rs`**

```rust
use std::sync::{Arc, Mutex, PoisonError};

use fmlibre_core::{ArraySource, ClubIndex, ClubSummary, FmDate, Fixtures, PlayerIndex, Session};
use fmlibre_mem::Process;
use serde::Serialize;

/// 结构化错误：前端据 kind 进入等待态（"noGame" 游戏未运行 / "noSave" 未读档或不支持 /
/// "failed" 读取失败）。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotError {
    pub kind: &'static str,
    pub message: String,
}

/// 读取失败类错误的 kind，`with_game` 以此判定丢弃会话。
const FAILED: &str = "failed";

impl SnapshotError {
    pub fn no_game(message: impl ToString) -> Self {
        Self { kind: "noGame", message: message.to_string() }
    }

    pub fn no_save(message: impl ToString) -> Self {
        Self { kind: "noSave", message: message.to_string() }
    }

    pub fn failed(message: impl ToString) -> Self {
        Self { kind: FAILED, message: message.to_string() }
    }
}

/// 常驻的游戏会话与索引缓存；游戏退出、读档或换档后整体重建。
pub struct Game {
    pub session: Session,
    pub players: PlayerIndex,
    pub club: ClubSummary,
    /// 连接时游戏已加载存档的计数，用于侦测读档 / 换档。
    loads: Option<u64>,
    /// 己队赛程按游戏日缓存：全库匹配扫描较慢，同一游戏日内复用。
    pub fixtures: Option<(FmDate, Option<Fixtures>)>,
}

impl Game {
    /// 连接游戏并读取全部索引；游戏未运行返回 noGame，未读档 / 版本不支持返回 noSave。
    pub fn connect() -> Result<Self, SnapshotError> {
        let pid = fmlibre_core::find_game(None).map_err(SnapshotError::no_game)?;
        let process = Process::open_read(pid).map_err(SnapshotError::failed)?;
        let session =
            Session::connect(process, ArraySource::ProfileFirst).map_err(SnapshotError::no_save)?;
        let list = session.players().map_err(SnapshotError::no_save)?;
        if list.is_empty() {
            return Err(SnapshotError::no_save("游戏尚未读档"));
        }
        let players = PlayerIndex::new(list);
        let clubs = ClubIndex::new(session.clubs().map_err(SnapshotError::no_save)?);
        let staff = session.staff().map_err(SnapshotError::no_save)?;
        let humans: Vec<u32> = staff
            .iter()
            .filter(|member| member.is_human)
            .filter_map(|member| member.club_uid)
            .collect();
        let club = humans
            .iter()
            .find_map(|uid| clubs.get(*uid))
            .cloned()
            .ok_or_else(|| SnapshotError::no_save("未读档或未找到人类主教练执教的俱乐部"))?;
        let loads = session.loads();
        Ok(Self { session, players, club, loads, fixtures: None })
    }

    pub fn loads(&self) -> Option<u64> {
        self.loads
    }

    /// 游戏是否已加载过新存档（读档 / 换档 / 开新档）。连接时布局不放置读档计数（None）
    /// 的版本，一旦计数变得可读就采纳它，不触发重建。
    fn stale(&mut self) -> bool {
        let Some(now) = self.session.loads() else {
            return false;
        };
        match self.loads {
            Some(before) => before != now,
            None => {
                self.loads = Some(now);
                false
            }
        }
    }
}

/// Tauri 状态：常驻会话挂在 Arc<Mutex<Option<Game>>> 中，命令经 `with_game` 串行访问。
#[derive(Default)]
pub struct AppState(pub Arc<Mutex<Option<Game>>>);

impl AppState {
    pub fn new() -> Self {
        Self::default()
    }
}

/// 持锁执行 `f`：无会话则连接，读档计数变化则重建；读取失败（failed）即丢弃会话，
/// 下一轮命令自动重连或返回 noGame / noSave 等待态。锁中毒时恢复内层数据继续
/// （会话只是缓存，恢复安全）。
pub fn with_game<T>(
    state: &Mutex<Option<Game>>,
    f: impl FnOnce(&mut Game) -> Result<T, SnapshotError>,
) -> Result<T, SnapshotError> {
    let mut guard = state.lock().unwrap_or_else(PoisonError::into_inner);
    if guard.is_none() {
        *guard = Some(Game::connect()?);
    }
    if guard.as_mut().is_some_and(Game::stale) {
        *guard = Some(Game::connect()?);
    }
    let Some(game) = guard.as_mut() else {
        return Err(SnapshotError::failed("会话不可用"));
    };
    match f(game) {
        Ok(value) => Ok(value),
        Err(err) => {
            if err.kind == FAILED {
                *guard = None;
            }
            Err(err)
        }
    }
}
```

注意：`use fmlibre_core::{ArraySource, ClubIndex, ClubSummary, FmDate, Fixtures, PlayerIndex, Session};` 中 `ClubIndex` 仅用于 `connect` 内的局部索引（找己队），不存入 `Game`。

- [ ] **Step 2: 修改 `src-tauri/src/lib.rs` 注册模块与状态**

只做三处增量修改，`generate_handler!` 与桥接代码保持原样（Task 2 再动）：

1. 文件头加模块声明（放在 `use` 之前）：

```rust
mod game;
mod snapshot;
```

2. `use` 区加：

```rust
use game::AppState;
```

3. `tauri::Builder::default()` 后加 `.manage(...)`，并创建 `src-tauri/src/snapshot.rs` 占位：

```rust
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
```

`src-tauri/src/snapshot.rs` 占位内容：

```rust
// 快照命令在 Task 2 起加入。
```

- [ ] **Step 3: 编译检查**

```bash
export PATH="$HOME/.cargo/bin:$PATH"
cd /Users/stephenzhuang/workspace/qoderWorkspace/FM27Trainer
cargo check --manifest-path src-tauri/Cargo.toml
```

Expected: `Finished`，无 error、无警告（`Game` / `with_game` / `AppState` 均为 pub 且已被 `manage` 或彼此引用）。

- [ ] **Step 4: 提交**

```bash
git add src-tauri/src/game.rs src-tauri/src/snapshot.rs src-tauri/src/lib.rs
git commit -m "feat: add persistent game session layer"
```

---

### Task 2: 轻量快照命令 snapshot_squad（替换 snapshot_preview）

**Files:**
- Modify: `src-tauri/src/snapshot.rs`（新建内容）
- Modify: `src-tauri/src/lib.rs:1-72`（删除 preview、注册新命令）

**契约：** `snapshot_squad()` → `SquadSnapshot`。静态字段（属性 / 位置评分 / CA / PA / 合同 / 身价）来自长驻 `PlayerIndex`；状态字段（体能 / 锐度 / 疲惫 / 士气 / 伤病 / 停赛）每次经 `club_teams` 重读。属性与位置评分序列化为键值 map（键取上游 `ATTRIBUTE_GROUPS` 展平顺序与 `POSITIONS` 顺序），消除前端隐式键序依赖。

- [ ] **Step 1: 写 `src-tauri/src/snapshot.rs`（Task 2 部分）**

```rust
use std::collections::BTreeMap;

use fmlibre_core::{ATTRIBUTE_GROUPS, FmDate, POSITIONS, PlayerSummary, SquadMember};
use serde::Serialize;
use tauri::State;

use crate::game::{AppState, Game, SnapshotError, with_game};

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
    let position_ratings = POSITIONS.iter().copied().zip(summary.position_ratings).collect();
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
        club: ClubRef { uid: game.club.uid, name: game.club.name.clone() },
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
            fmt_date(Some(FmDate { year: 2034, month: 8, day: 18 })).as_deref(),
            Some("2034-08-18")
        );
        assert_eq!(fmt_date(None), None);
    }
}
```

- [ ] **Step 2: 修改 `src-tauri/src/lib.rs`：删除 preview，注册新命令**

删除 `snapshot_preview` 与 `read_snapshot`（原 `lib.rs:17-72`）以及文件头不再需要的 `use fmlibre_core::{...}`、`use fmlibre_mem::Process;`、`use serde_json::{json, Value};`；`use serde::Serialize;` 保留（BridgeInfo 需要）。`generate_handler!` 改为：

```rust
.invoke_handler(tauri::generate_handler![
    snapshot::snapshot_squad,
    bridge_status,
    bridge_setup_now
])
```

- [ ] **Step 3: 编译、格式与 lint**

```bash
export PATH="$HOME/.cargo/bin:$PATH"
cd /Users/stephenzhuang/workspace/qoderWorkspace/FM27Trainer
cargo fmt --manifest-path src-tauri/Cargo.toml
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml fmt_date_pads_month_and_day
```

Expected: 全部通过；`fmt_date_pads_month_and_day` 测试 1 passed。若 `stale` 死代码警告出现，检查 Step 1 的 `with_game` 是否完整。

- [ ] **Step 4: 真机验证轻量命令**

前提：FM27 运行中且已读档（Mac 上桥接已设置）。将 `src/main.js` 的「读取阵容」按钮调用改为新命令以快速验证（Task 5 会整体重写前端，此处仅替换命令名）：

把 `src/main.js:30` 的
```js
const snapshot = await invoke("snapshot_preview");
```
改为
```js
const snapshot = await invoke("snapshot_squad");
```
并把 `src/main.js:31` 的
```js
status.textContent = `${snapshot.club.name} · ${snapshot.gameDate ?? "未知日期"} · ${snapshot.squad.length} 人`;
```
保持不变（字段名兼容）。

若旧的 `tauri dev` 后台任务仍在运行（Phase 0 遗留，含旧二进制），先停止旧任务再启动：

```bash
cd /Users/stephenzhuang/workspace/qoderWorkspace/FM27Trainer
npm run tauri dev > /tmp/fm27-phase1-dev.log 2>&1 &
```

等待日志出现 `Running`（后台运行，显式长超时）。在应用窗口点击「读取阵容」，Expected: 状态行 `约克城足球俱乐部 · <游戏日期> · 35 人`（与 Phase 0 验收一致）。若游戏未运行，界面显示错误文本（Task 5 起改为等待态）。

- [ ] **Step 5: 提交**

```bash
git add src-tauri/src/snapshot.rs src-tauri/src/lib.rs src/main.js
git commit -m "feat: replace preview with light squad snapshot command"
```

> 质量审查备注（2026-12-02）：`read_squad` 初版（fbb9ef2）用 `club_teams` 读取全部梯队，
> 轻量轮询下存在 U21/U18 读放大；审查后改为 `club_team_at(&club, 0, …)`（上文代码已更新），
> 该修正随 Task 3 的第一个提交落地。Task 3 的 `read_details` 同样直接采用单队读取。

---

### Task 3: 中量快照命令（战术 / 财政 / 赛程 / 球员详情）

**Files:**
- Modify: `src-tauri/src/snapshot.rs`（追加）
- Modify: `src-tauri/src/lib.rs`（注册四个命令）

**契约：**
- `snapshot_tactics()` → `{ gameDate, tactics: Vec<ClubTactic> }`，第一个元素是游戏在用的战术（上游按副本数降序）。
- `snapshot_finances()` → `{ finances: Finances | null, wageRoom: number | null }`。无全财务记录的俱乐部 finances 为 null。
- `snapshot_fixtures()` → `{ gameDate, available, days: [ "YYYY-MM-DD" ] }`，己队未来比赛日升序；读取失败时 `available:false`、`days:[]`（单卡降级）。
- `snapshot_details()` → `{ players: Vec<PlayerDetails> }`，己队全部球员详情（性格 8 项 / 隐藏 5 项 / traits / 伤病 / 停赛 / 合同明细）。上游 `PlayerDetails` 自带 Serialize（camelCase）。

- [ ] **Step 1: 在 `src-tauri/src/snapshot.rs` 追加命令**

顶部 `use` 增补（整行替换 Task 2 的 `use fmlibre_core::{...};`）：

```rust
use fmlibre_core::{
    ATTRIBUTE_GROUPS, Buyer, ClubTactic, Finances, FmDate, POSITIONS, PlayerDetails, PlayerSummary,
    SquadMember,
};
```

追加：

```rust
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
    Ok(TacticsSnapshot { game_date: fmt_date(game.session.game_date()), tactics })
}

#[tauri::command]
pub async fn snapshot_tactics(state: State<'_, AppState>) -> Result<TacticsSnapshot, SnapshotError> {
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
    let details = game.session.club_details(&game.club).map_err(SnapshotError::failed)?;
    let finances = details.and_then(|details| details.finances);
    let wage_room = finances.as_ref().and_then(|finances| {
        let buyer = Buyer {
            club: &game.club,
            transfer_budget: Some(i64::from(finances.transfer_budget)),
            wage_budget: Some(i64::from(finances.wage_budget)),
        };
        game.session.wage_room(&buyer, &game.players)
    });
    Ok(FinancesSnapshot { finances, wage_room })
}

#[tauri::command]
pub async fn snapshot_finances(state: State<'_, AppState>) -> Result<FinancesSnapshot, SnapshotError> {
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
    Ok(FixturesSnapshot { game_date: fmt_date(today), available, days })
}

#[tauri::command]
pub async fn snapshot_fixtures(state: State<'_, AppState>) -> Result<FixturesSnapshot, SnapshotError> {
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
            let details = game.session.player_details(summary).map_err(SnapshotError::failed)?;
            if let Some(details) = details {
                players.push(details);
            }
        }
    }
    Ok(DetailsSnapshot { players })
}

#[tauri::command]
pub async fn snapshot_details(state: State<'_, AppState>) -> Result<DetailsSnapshot, SnapshotError> {
    let state = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || with_game(&state, read_details))
        .await
        .map_err(SnapshotError::failed)?
}
```

说明：`PlayerDetails` 逐个读取只对己队球员（约 35 人，秒级）；字段缺失的球员跳过，不阻断其余。

- [ ] **Step 2: 注册新命令**

`src-tauri/src/lib.rs` 的 `generate_handler!` 改为：

```rust
.invoke_handler(tauri::generate_handler![
    snapshot::snapshot_squad,
    snapshot::snapshot_tactics,
    snapshot::snapshot_finances,
    snapshot::snapshot_fixtures,
    snapshot::snapshot_details,
    bridge_status,
    bridge_setup_now
])
```

- [ ] **Step 3: 编译与 lint**

```bash
export PATH="$HOME/.cargo/bin:$PATH"
cd /Users/stephenzhuang/workspace/qoderWorkspace/FM27Trainer
cargo fmt --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings
```

Expected: 通过。

- [ ] **Step 4: 真机验证四个命令**

dev 运行中（若未运行按 Task 2 Step 4 启动）。在 WebView 开发者控制台（右键检查 / Cmd+Opt+I）依次执行：

```js
await window.__TAURI__.core.invoke("snapshot_tactics")   // tactics[0].slots.length === 11
await window.__TAURI__.core.invoke("snapshot_finances")  // finances 或 null；wageRoom 数字或 null
await window.__TAURI__.core.invoke("snapshot_fixtures")  // available:true；days 升序
await window.__TAURI__.core.invoke("snapshot_details")   // players.length === 35；每人有 personality
```

Expected: 战术槽位 11 个且 `tactics[0].copies` 最大；财政含 `transferBudget`/`wageBudget`；赛程为未来日期；详情 35 人且 `personality` 有 8 个键、`retirementKnown` 等字段存在。

- [ ] **Step 5: 提交**

```bash
git add src-tauri/src/snapshot.rs src-tauri/src/lib.rs
git commit -m "feat: add mid-tier snapshot commands for tactics, finances, fixtures and details"
```

> 质量审查备注（2026-12-02）：`read_fixtures` 的 `available` 与 `wage_room` 字段注释已补
> （available=false 表示单卡降级、days 为空；wage_room 任一侧读不到为 null）。
> `read_details` 中 `player_details` 单点失败保持整体失败（`failed` → 丢弃会话重连），
> 不做逐人跳过——语义简单且与 with_game 的失败处理一致，单卡降级由 available /
> Option 字段承担。

---

### Task 4: 重量命令 search_players（转会全库搜索）

**Files:**
- Modify: `src-tauri/src/snapshot.rs`（追加）
- Modify: `src-tauri/src/lib.rs`（注册命令）

**契约：** `search_players(filter?, order?, limit?)` → `{ total, players: Vec<SearchPlayer> }`。`filter` 为上游 `PlayerFilter`（camelCase，字段均可选），`order` 为上游 `PlayerOrder`（`{ by, ascending }`，默认 CA 降序），`limit` 默认 200。搜索在长驻 `PlayerIndex` 缓存上进行（不重读全库）；重量语义由前端 10 分钟缓存 + 手动触发承担。10 分钟窗口内球员俱乐部变化不反映，属预期（spec 重量层缓存 10min）。

- [ ] **Step 1: 在 `src-tauri/src/snapshot.rs` 追加**

顶部 `use` 增补：

```rust
use fmlibre_core::{PlayerFilter, PlayerOrder, sort_players};
```

追加：

```rust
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
    let mut matched: Vec<&PlayerSummary> =
        game.players.iter().filter(|player| filter.matches(player)).collect();
    let total = matched.len();
    sort_players(&mut matched, order);
    let players = matched.iter().take(limit).map(|summary| search_player(summary)).collect();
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
    tauri::async_runtime::spawn_blocking(move || with_game(&state, |game| read_search(game, filter, order, limit)))
        .await
        .map_err(SnapshotError::failed)?
}
```

说明：`PlayerFilter::matches` 与 `sort_players` 为上游公开 API；`PlayerIndex::iter()` 返回 `impl Iterator<Item = &PlayerSummary>`。若 `iter()` 不存在，用 `players.all()` 或直接遍历（以 `cargo check` 提示为准，上游 `index.rs` 以 `iter` 命名）。

- [ ] **Step 2: 注册命令**

`generate_handler!` 在 `snapshot::snapshot_details` 后追加一行：

```rust
    snapshot::search_players,
```

- [ ] **Step 3: 编译与 lint**

```bash
export PATH="$HOME/.cargo/bin:$PATH"
cd /Users/stephenzhuang/workspace/qoderWorkspace/FM27Trainer
cargo fmt --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings
```

Expected: 通过。

- [ ] **Step 4: 真机验证搜索**

在开发者控制台执行：

```js
await window.__TAURI__.core.invoke("search_players", {
  filter: { maxAge: 23, minPotentialAbility: 140, position: "st" },
  order: { by: "potentialAbility", ascending: false },
  limit: 10,
})
```

Expected: `total > 0`；`players.length === 10`；全部年龄 ≤23、PA ≥140、可打 ST（`positions` 含 `"st"`），按 PA 降序。再验证空过滤：

```js
const all = await window.__TAURI__.core.invoke("search_players", { filter: {}, order: {}, limit: 1 })
```

Expected: `total` 等于全库球员数（数万级，具体值以当前存档为准），`players.length === 1`。

- [ ] **Step 5: 提交**

```bash
git add src-tauri/src/snapshot.rs src-tauri/src/lib.rs
git commit -m "feat: add player search command"
```

---

### Task 5: 前端数据层（api.js / poll.js / main.js 状态渲染）

**Files:**
- Create: `src/api.js`
- Create: `src/poll.js`
- Rewrite: `src/main.js`（不含窗口壳按钮，Task 6 再加）
- Modify: `index.html`（无需改动，确认即可）

**刷新分层（spec）：** 轻量 5–10s（取 7s；折叠时 30s 降频）：`snapshot_squad`；中量 60s：`snapshot_details` + `snapshot_finances` + `snapshot_fixtures` + `snapshot_tactics`（`Promise.allSettled`，单命令失败不拖垮其他）；重量手动 + 缓存 10min + 游戏日期变化失效：`search_players`。读档检测：轻量返回的 `loads` 或 `gameDate` 与上次不同 → 清重量缓存 + 立即中量刷新。请求防重叠：同一层级同一时刻仅一个在途。

- [ ] **Step 1: 写 `src/api.js`**

```js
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
  bridgeStatus: () => call("bridge_status"),
  bridgeSetup: () => call("bridge_setup_now"),
};
```

- [ ] **Step 2: 写 `src/poll.js`**

```js
import { api } from "./api.js";

const LIGHT_MS = 7000;
const LIGHT_COLLAPSED_MS = 30000;
const MID_MS = 60000;
const HEAVY_TTL_MS = 10 * 60 * 1000;

export class Poller {
  constructor() {
    this.lightTimer = 0;
    this.midTimer = 0;
    this.collapsed = false;
    this.stopped = false;
    this.lightBusy = false;
    this.midBusy = false;
    this.midPending = false;
    this.heavy = null;
    this.loads = null;
    this.gameDate = null;
    this.listeners = new Set();
    this.state = { status: "waiting", message: "", squad: null, mid: null };
  }

  on(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit() {
    for (const listener of this.listeners) {
      try {
        listener(this.state);
      } catch (error) {
        console.error(error);
      }
    }
  }

  start() {
    this.stopped = false;
    this.scheduleLight();
    this.scheduleMid();
    void this.refreshLight();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.lightTimer);
    clearTimeout(this.midTimer);
  }

  setCollapsed(collapsed) {
    if (this.collapsed === collapsed) return;
    this.collapsed = collapsed;
    this.scheduleLight();
  }

  scheduleLight(delay) {
    clearTimeout(this.lightTimer);
    if (this.stopped) return;
    this.lightTimer = setTimeout(async () => {
      try {
        await this.refreshLight();
      } finally {
        if (!this.stopped) this.scheduleLight();
      }
    }, delay ?? (this.collapsed ? LIGHT_COLLAPSED_MS : LIGHT_MS));
  }

  scheduleMid() {
    clearTimeout(this.midTimer);
    if (this.stopped) return;
    this.midTimer = setTimeout(async () => {
      try {
        await this.refreshMid();
      } finally {
        if (!this.stopped) this.scheduleMid();
      }
    }, MID_MS);
  }

  async refreshLight() {
    if (this.lightBusy) return;
    this.lightBusy = true;
    try {
      const result = await api.squad();
      if (!result.ok) {
        this.state = { ...this.state, status: result.kind, message: result.message, squad: null };
        this.emit();
        return;
      }
      const data = result.data;
      const saveChanged =
        (this.loads !== null && data.loads !== null && data.loads !== this.loads) ||
        (this.gameDate !== null && data.gameDate !== null && data.gameDate !== this.gameDate);
      this.loads = data.loads ?? this.loads;
      this.gameDate = data.gameDate ?? this.gameDate;
      this.state = { ...this.state, status: "ready", message: "", squad: data };
      this.emit();
      if (saveChanged) {
        this.heavy = null;
        void this.refreshMid();
      }
    } finally {
      this.lightBusy = false;
    }
  }

  async refreshMid() {
    if (this.midBusy) {
      this.midPending = true;
      return;
    }
    this.midBusy = true;
    try {
      const [tactics, finances, fixtures, details] = await Promise.allSettled([
        api.tactics(),
        api.finances(),
        api.fixtures(),
        api.details(),
      ]);
      this.state = { ...this.state, mid: { tactics, finances, fixtures, details } };
      this.emit();
    } finally {
      this.midBusy = false;
      if (this.midPending) {
        this.midPending = false;
        void this.refreshMid();
      }
    }
  }

  async search(filter = {}, order = {}, limit) {
    const key = JSON.stringify([filter, order, limit]);
    if (
      this.heavy &&
      Date.now() - this.heavy.at < HEAVY_TTL_MS &&
      this.heavy.gameDate === this.gameDate &&
      this.heavy.key === key
    ) {
      return { ok: true, data: this.heavy.data };
    }
    const result = await api.search(filter, order, limit);
    if (result.ok) {
      this.heavy = { at: Date.now(), gameDate: this.gameDate, key, data: result.data };
    }
    return result;
  }
}
```

- [ ] **Step 3: 重写 `src/main.js`（本任务版本：状态行 + 四卡占位 + 桥接设置）**

```js
import { api } from "./api.js";
import { Poller } from "./poll.js";

const app = document.querySelector("#app");
app.innerHTML = `
  <header class="titlebar">
    <span class="dot" id="dot"></span>
    <h1>FM27 助教</h1>
  </header>
  <section class="statusbar">
    <span id="status">等待游戏</span>
  </section>
  <main class="cards">
    <article class="card"><h2>选人与轮换</h2><p class="pending">Phase 2</p></article>
    <article class="card"><h2>同位置人员评估</h2><p class="pending">Phase 2</p></article>
    <article class="card"><h2>转会目标清单</h2><p class="pending">Phase 2</p></article>
    <article class="card"><h2>卖人与续约建议</h2><p class="pending">Phase 2</p></article>
  </main>
  <details class="settings">
    <summary>桥接设置</summary>
    <div class="actions">
      <button id="bridge-check">桥接状态</button>
      <button id="bridge-setup">设置桥接（需先退出 Steam）</button>
      <span id="bridge-status"></span>
    </div>
  </details>
`;

const dot = document.querySelector("#dot");
const statusEl = document.querySelector("#status");
const bridgeStatusEl = document.querySelector("#bridge-status");

const STATUS_TEXT = {
  waiting: "等待游戏",
  noGame: "游戏未运行",
  noSave: "等待读档",
  failed: "读取失败",
};

const poller = new Poller();
poller.on((state) => {
  dot.dataset.level =
    state.status === "ready" ? "ok" : state.status === "waiting" ? "idle" : "error";
  if (state.status === "ready" && state.squad) {
    const squad = state.squad;
    const version = squad.knownBuild ? "" : " · 未验证版本";
    statusEl.textContent = `${squad.club.name} · ${squad.gameDate ?? "未知日期"} · ${squad.squad.length} 人${version}`;
  } else {
    statusEl.textContent = STATUS_TEXT[state.status] ?? "读取失败";
  }
});
poller.start();

document.querySelector("#bridge-check").addEventListener("click", async () => {
  bridgeStatusEl.textContent = "检查中…";
  const result = await api.bridgeStatus();
  if (!result.ok) {
    bridgeStatusEl.textContent = result.message;
    return;
  }
  const info = result.data;
  if (info === null) {
    bridgeStatusEl.textContent = "Windows 无需桥接";
  } else if (info.ready) {
    bridgeStatusEl.textContent = "已就绪";
  } else if (info.installed) {
    bridgeStatusEl.textContent = "文件已安装，但启动选项未生效";
  } else {
    bridgeStatusEl.textContent = "未安装";
  }
});

document.querySelector("#bridge-setup").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  bridgeStatusEl.textContent = "设置中…";
  try {
    const result = await api.bridgeSetup();
    if (!result.ok) {
      bridgeStatusEl.textContent = result.message;
      return;
    }
    const info = result.data;
    if (info === null) {
      bridgeStatusEl.textContent = "Windows 无需桥接";
    } else if (info.ready) {
      bridgeStatusEl.textContent = "已就绪";
    } else {
      bridgeStatusEl.textContent = `未就绪：${info.launchOption}`;
    }
  } finally {
    button.disabled = false;
  }
});
```

- [ ] **Step 4: 更新 `src/styles.css`（本任务版本，Task 6 再加折叠态）**

```css
:root {
  color-scheme: dark;
}

* {
  box-sizing: border-box;
}

html,
body {
  margin: 0;
  height: 100%;
  background: #1b1e21;
  color: #e8eaed;
  font: 13px/1.5 -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
}

body {
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.titlebar {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 36px;
  padding: 0 12px;
  background: #24282c;
  user-select: none;
}

.titlebar h1 {
  flex: 1;
  margin: 0;
  font-size: 13px;
  font-weight: 600;
}

.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #9aa0a6;
}

.dot[data-level="ok"] {
  background: #34c759;
}

.dot[data-level="error"] {
  background: #ff453a;
}

.dot[data-level="idle"] {
  background: #ffd60a;
}

.statusbar {
  padding: 6px 12px;
  color: #b6bcc2;
  border-bottom: 1px solid #2e3338;
}

.cards {
  flex: 1;
  overflow-y: auto;
  padding: 10px 12px;
  display: grid;
  gap: 8px;
}

.card {
  background: #24282c;
  border: 1px solid #2e3338;
  border-radius: 8px;
  padding: 10px 12px;
}

.card h2 {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
}

.pending {
  margin: 4px 0 0;
  color: #6f7680;
  font-size: 12px;
}

.settings {
  border-top: 1px solid #2e3338;
  padding: 6px 12px;
}

.settings summary {
  color: #b6bcc2;
  cursor: pointer;
}

.actions {
  display: flex;
  gap: 8px;
  align-items: center;
  padding-top: 6px;
}

button {
  background: #2e3338;
  color: #e8eaed;
  border: 1px solid #3c4248;
  border-radius: 6px;
  padding: 4px 10px;
  font-size: 12px;
  cursor: pointer;
}

button:hover {
  background: #383e44;
}
```

- [ ] **Step 5: 前端构建**

```bash
cd /Users/stephenzhuang/workspace/qoderWorkspace/FM27Trainer
npm run build
```

Expected: `vite build` 成功，无报错。

- [ ] **Step 6: 真机验证刷新管线**

dev 运行中。Expected：

1. 启动后约 1s 内状态行变为 `约克城足球俱乐部 · <日期> · 35 人`；
2. 游戏内推进一天（或存档读档），≤7s 后状态行日期更新；
3. 退出游戏后，≤30s 内状态行变为 `读取失败`/`游戏未运行`（先 failed 后 noGame 属预期）；
4. 重新启动游戏并读档，≤15s 内自动恢复数据（无需点击任何按钮）。

- [ ] **Step 7: 提交**

```bash
git add src/api.js src/poll.js src/main.js src/styles.css
git commit -m "feat: add frontend data layer with tiered refresh scheduling"
```

> 质量审查备注（2026-12-02）：初版（8d41a6c）经审查后补强——`stop()` 置 stopped 标志防
> 定时器重排泄漏、`emit` 隔离单监听器异常、`refreshMid` 用 midPending 补跑被丢失的立即刷新、
> `search` 缓存键含 filter/order/limit 且命中统一返回 `{ok,data}` 形态；`styles.css` 补回
> `color-scheme: dark`；桥接设置按钮执行中禁用防重复写入。`refreshMid` 的 allSettled 结果
> 暂保持双层包装 `{status, value:{ok,…}}`，Phase 2 消费时再决定是否展平。

---

### Task 6: 悬浮窗壳（无边框 / 置顶 / 折叠 / 位置记忆）

**Files:**
- Modify: `src-tauri/tauri.conf.json:12-25`
- Modify: `src-tauri/capabilities/default.json`（窗口写命令权限）
- Create: `src/shell.js`
- Modify: `src/main.js`（加窗口按钮与 Shell 接线）
- Modify: `src/styles.css`（折叠态与标题栏按钮）

**窗口行为：** 无边框（`decorations: false`）、置顶（`alwaysOnTop: true`）、可调整大小；自绘标题栏（`data-tauri-drag-region` 拖拽）含折叠 / 置顶切换 / 关闭按钮。折叠 = 窗口高度缩为 64px（标题栏 36 + 状态条 28）并隐藏卡片区，展开恢复上次高度（默认 720）。位置与展开高度存 `localStorage`（键 `fm27.shell`），启动时恢复。折叠时轻量轮询降频为 30s（经 `poller.setCollapsed`）。

- [ ] **Step 1: 修改 `src-tauri/tauri.conf.json` 窗口配置**

`app.windows[0]` 改为：

```json
{
  "label": "main",
  "title": "FM27 助教",
  "width": 480,
  "height": 720,
  "decorations": false,
  "alwaysOnTop": true,
  "resizable": true
}
```

说明：不设 `minHeight`——折叠高度 64px 会低于常见最小值导致折叠失败。

- [ ] **Step 1b: 补窗口写命令权限（`src-tauri/capabilities/default.json`）**

`core:default` 只含窗口读取类命令；`setSize` / `setPosition` / `setAlwaysOnTop` / `close` / `startDragging`（drag-region 拖动）均需显式 ACL 授权（tauri 2.13 的 `permissions/window` 清单可证）。改为：

```json
{
  "$schema": "../gen/schemas/desktop-schema.json",
  "identifier": "default",
  "description": "主窗口默认能力",
  "windows": ["main"],
  "permissions": [
    "core:default",
    "core:window:allow-set-size",
    "core:window:allow-set-position",
    "core:window:allow-set-always-on-top",
    "core:window:allow-close",
    "core:window:allow-start-dragging"
  ]
}
```

- [ ] **Step 2: 写 `src/shell.js`**

```js
const STORE_KEY = "fm27.shell";
const COLLAPSED_HEIGHT = 64;
const DEFAULT = { x: null, y: null, height: 720, alwaysOnTop: true };

export class Shell {
  constructor() {
    this.win = window.__TAURI__.window.getCurrentWindow();
    let saved = {};
    try {
      saved = JSON.parse(localStorage.getItem(STORE_KEY) ?? "null") ?? {};
    } catch {
      saved = {};
    }
    this.stored = { ...DEFAULT, ...saved };
    if (!Number.isFinite(this.stored.height) || this.stored.height < 200) {
      this.stored.height = DEFAULT.height;
    }
    this.collapsed = false;
    this.busy = false;
    this.expandedHeight = this.stored.height;
    this.saveTimer = 0;
    this.onCollapse = null;
  }

  async init({ onCollapse }) {
    this.onCollapse = onCollapse;
    const scale = await this.win.scaleFactor();
    const size = await this.win.innerSize();
    await this.win.setSize(
      new window.__TAURI__.dpi.LogicalSize(size.width / scale, this.stored.height),
    );
    if (this.stored.x !== null && this.stored.y !== null) {
      await this.win.setPosition(
        new window.__TAURI__.dpi.LogicalPosition(this.stored.x, this.stored.y),
      );
    }
    await this.win.setAlwaysOnTop(this.stored.alwaysOnTop);
    await this.win.onMoved(() => this.persistSoon());
    await this.win.onResized(() => this.persistSoon());
    return this.stored.alwaysOnTop;
  }

  async toggleCollapsed() {
    if (this.busy) return this.collapsed;
    this.busy = true;
    try {
      const scale = await this.win.scaleFactor();
      const size = await this.win.innerSize();
      const width = size.width / scale;
      if (!this.collapsed) {
        this.expandedHeight = size.height / scale;
        await this.win.setSize(new window.__TAURI__.dpi.LogicalSize(width, COLLAPSED_HEIGHT));
        this.collapsed = true;
      } else {
        await this.win.setSize(new window.__TAURI__.dpi.LogicalSize(width, this.expandedHeight));
        this.collapsed = false;
      }
      document.body.classList.toggle("collapsed", this.collapsed);
      this.persistSoon();
      this.onCollapse?.(this.collapsed);
      return this.collapsed;
    } finally {
      this.busy = false;
    }
  }

  async toggleAlwaysOnTop() {
    this.stored.alwaysOnTop = !this.stored.alwaysOnTop;
    await this.win.setAlwaysOnTop(this.stored.alwaysOnTop);
    this.persistSoon();
    return this.stored.alwaysOnTop;
  }

  close() {
    void this.win.close();
  }

  persistSoon() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.persist(), 600);
  }

  async persist() {
    try {
      const scale = await this.win.scaleFactor();
      const position = await this.win.outerPosition();
      const size = await this.win.innerSize();
      this.stored = {
        x: position.x / scale,
        y: position.y / scale,
        height: this.collapsed ? this.expandedHeight : size.height / scale,
        alwaysOnTop: this.stored.alwaysOnTop,
      };
      localStorage.setItem(STORE_KEY, JSON.stringify(this.stored));
    } catch {
      // 窗口关闭过程中读取失败可忽略，下次移动/缩放会重试。
    }
  }
}
```

- [ ] **Step 3: 用最终版重写 `src/main.js`（含窗口按钮与 Shell 接线）**

```js
import { api } from "./api.js";
import { Poller } from "./poll.js";
import { Shell } from "./shell.js";

const app = document.querySelector("#app");
app.innerHTML = `
  <header class="titlebar" data-tauri-drag-region>
    <span class="dot" id="dot"></span>
    <h1 data-tauri-drag-region>FM27 助教</h1>
    <div class="titlebar-buttons">
      <button id="pin" title="置顶">置顶</button>
      <button id="fold" title="折叠">折叠</button>
      <button id="close" title="关闭">✕</button>
    </div>
  </header>
  <section class="statusbar">
    <span id="status">等待游戏</span>
  </section>
  <main class="cards">
    <article class="card"><h2>选人与轮换</h2><p class="pending">Phase 2</p></article>
    <article class="card"><h2>同位置人员评估</h2><p class="pending">Phase 2</p></article>
    <article class="card"><h2>转会目标清单</h2><p class="pending">Phase 2</p></article>
    <article class="card"><h2>卖人与续约建议</h2><p class="pending">Phase 2</p></article>
  </main>
  <details class="settings">
    <summary>桥接设置</summary>
    <div class="actions">
      <button id="bridge-check">桥接状态</button>
      <button id="bridge-setup">设置桥接（需先退出 Steam）</button>
      <span id="bridge-status"></span>
    </div>
  </details>
`;

const dot = document.querySelector("#dot");
const statusEl = document.querySelector("#status");
const bridgeStatusEl = document.querySelector("#bridge-status");

const STATUS_TEXT = {
  waiting: "等待游戏",
  noGame: "游戏未运行",
  noSave: "等待读档",
  failed: "读取失败",
};

const poller = new Poller();
poller.on((state) => {
  dot.dataset.level =
    state.status === "ready" ? "ok" : state.status === "waiting" ? "idle" : "error";
  if (state.status === "ready" && state.squad) {
    const squad = state.squad;
    const version = squad.knownBuild ? "" : " · 未验证版本";
    statusEl.textContent = `${squad.club.name} · ${squad.gameDate ?? "未知日期"} · ${squad.squad.length} 人${version}`;
  } else {
    statusEl.textContent = STATUS_TEXT[state.status] ?? "读取失败";
  }
});
poller.start();

const shell = new Shell();
const pinButton = document.querySelector("#pin");
const foldButton = document.querySelector("#fold");

async function initShell() {
  const alwaysOnTop = await shell.init({ onCollapse: (collapsed) => poller.setCollapsed(collapsed) });
  pinButton.dataset.active = String(alwaysOnTop);
}
initShell().catch((error) => console.error(error));

foldButton.addEventListener("click", async () => {
  const collapsed = await shell.toggleCollapsed();
  foldButton.textContent = collapsed ? "展开" : "折叠";
});

pinButton.addEventListener("click", async () => {
  const alwaysOnTop = await shell.toggleAlwaysOnTop();
  pinButton.dataset.active = String(alwaysOnTop);
});

document.querySelector("#close").addEventListener("click", () => shell.close());

document.querySelector("#bridge-check").addEventListener("click", async () => {
  bridgeStatusEl.textContent = "检查中…";
  const result = await api.bridgeStatus();
  if (!result.ok) {
    bridgeStatusEl.textContent = result.message;
    return;
  }
  const info = result.data;
  if (info === null) {
    bridgeStatusEl.textContent = "Windows 无需桥接";
  } else if (info.ready) {
    bridgeStatusEl.textContent = "已就绪";
  } else if (info.installed) {
    bridgeStatusEl.textContent = "文件已安装，但启动选项未生效";
  } else {
    bridgeStatusEl.textContent = "未安装";
  }
});

document.querySelector("#bridge-setup").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  bridgeStatusEl.textContent = "设置中…";
  try {
    const result = await api.bridgeSetup();
    if (!result.ok) {
      bridgeStatusEl.textContent = result.message;
      return;
    }
    const info = result.data;
    if (info === null) {
      bridgeStatusEl.textContent = "Windows 无需桥接";
    } else if (info.ready) {
      bridgeStatusEl.textContent = "已就绪";
    } else {
      bridgeStatusEl.textContent = `未就绪：${info.launchOption}`;
    }
  } finally {
    button.disabled = false;
  }
});
```

- [ ] **Step 4: 修改 `src/styles.css` 增加标题栏按钮与折叠态**

```css
.titlebar-buttons {
  display: flex;
  gap: 4px;
}

.titlebar-buttons button {
  padding: 2px 8px;
  font-size: 12px;
}

#pin[data-active="true"] {
  background: #3d5afe33;
  border-color: #5c7cfa;
}

body.collapsed .cards,
body.collapsed .settings {
  display: none;
}

body.collapsed .statusbar {
  border-bottom: none;
}
```

- [ ] **Step 5: 构建与 lint**

```bash
cd /Users/stephenzhuang/workspace/qoderWorkspace/FM27Trainer
npm run build
export PATH="$HOME/.cargo/bin:$PATH"
cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings
```

Expected: 均通过。

- [ ] **Step 6: 真机验证壳行为**

dev 运行中。Expected：

1. 窗口无系统标题栏；拖动标题栏空白处可移动窗口；
2. 双击标题栏空白处会最大化（Tauri drag-region 默认行为，macOS 在 mouseup 触发）——浮窗场景记为观察项，是否禁用留待 Phase 2 决定；
3. 「折叠」→ 窗口缩为 64px 窄条（标题 + 状态行可见，卡片与设置隐藏），按钮变为「展开」；再点恢复原高度；
4. 拖动窗口到新位置 → 退出应用（关闭按钮）→ 重新 `tauri dev` 启动 → 窗口出现在上次位置且保持上次折叠/置顶之外的尺寸；
5. 「置顶」切换后窗口是否总在最前随游戏窗口切换（macOS 用游戏窗口覆盖场景验证）；
6. 折叠状态下推进游戏日期，状态行 ≤30s 更新（轻量降频 30s 内应观察到）。

- [ ] **Step 7: 提交**

```bash
git add src-tauri/tauri.conf.json src-tauri/capabilities/default.json src/shell.js src/main.js src/styles.css
git commit -m "feat: frameless floating shell with fold and position memory"
```

> 质量审查备注（2026-12-02）：初版（571963e）缺 `capabilities` 窗口写命令权限——`core:default`
> 仅含读取类与 `internal-toggle-maximize`（见 tauri 2.13 `permissions/window` 清单），
> `setSize/setPosition/setAlwaysOnTop/close/startDragging` 会被 ACL 拒绝，已补 Step 1b；
> shell.js 补 busy 竞态守卫、localStorage 解析兜底与高度校验、init 恢复上次展开高度；
> main.js 的 initShell 增加 catch。

---

### Task 7: 端到端手动验收与文档回写

**Files:**
- Modify: `docs/superpowers/plans/2026-12-02-fm27-phase1-pipeline-shell.md`（勾选与验收记录）

- [ ] **Step 1: macOS 端到端验收（AI + 用户配合）**

前置：游戏运行中且已读档；桥接已就绪（设置面板显示「已就绪」）。依次验证并勾选：

- [ ] 启动应用 → ≤2s 状态行出数（俱乐部 · 日期 · 人数）
- [ ] 控制台 `snapshot_tactics` 返回 11 槽位战术；`snapshot_finances` 返回预算；`snapshot_fixtures` 返回未来比赛日；`snapshot_details` 返回 35 人详情
- [ ] `search_players` 过滤与排序正确（Task 4 Step 4 用例）
- [ ] 游戏内推进一天 → 状态行 ≤7s 更新日期
- [ ] 游戏内存档后读回 → 状态行自动刷新（loads 变化触发，无需操作）
- [ ] 退出游戏 → ≤30s 进入「游戏未运行」等待态，窗口不崩溃
- [ ] 重新启动游戏并读档 → ≤15s 自动恢复
- [ ] 折叠/展开、位置记忆、置顶、拖拽全部符合 Task 6 Step 6
- [ ] 折叠态轻量降频生效（状态行日期更新间隔约 30s）

- [x] **Step 2: 记录验收结果**

在计划末尾追加「验收记录」小节，写入：日期、macOS 结果（逐条）、Windows 状态（挂起，待用户实机）。**不得代填 Windows 结论。**

> 执行备注（2026-12-02）：用户指示「没什么好测的，先继续推进」，跳过应用内 UI 手测；
> 数据面改由临时探针 example 直连游戏进程实证（详见验收记录，探针文件已删除）。
> Step 1 各 UI 检查项保持未勾选。

- [x] **Step 3: 提交（`docs: record Phase 1 manual acceptance`）**

```bash
git add docs/superpowers/plans/2026-12-02-fm27-phase1-pipeline-shell.md
git commit -m "docs: record Phase 1 manual acceptance"
```

- [ ] **Step 4: Windows 验收与合并（挂起，等 Phase 0 同步完成）**

Windows 端到端验收由用户在实机执行（Windows 无桥接，直接读进程）；通过后 Phase 0 与 Phase 1 两个 feature 分支按顺序合并 develop 并删除本地 + 远端分支（Phase 0 计划 Task 10 与本节一并执行）。**双平台验收通过前不得合并，AI 不得代填 Windows 结论。**

---

## 验收记录

**日期：** 2026-12-02　**分支：** feature/phase1-pipeline-shell

### macOS

- **数据面（探针直连实证，通过）：** 临时 example（已删除）不经 Tauri、直连游戏进程复现 Task 2-4 读取路径：
  俱乐部「约克城足球俱乐部」uid 744，游戏日期 2034-08-18，known_build=true，loads=1；一线队 35 人；
  战术 1 套 / 11 槽位 / 3 副本；财政转会预算 1,402,140,077、周薪预算 5,939,670；
  赛程未来 5 场 08-26 → 09-23 升序；球员详情 35/35 成功；搜索索引 55,673 人，默认 CA 降序首位 Lamine Yamal CA=195。
- **UI 手测（用户选择跳过，未执行）：** 状态行出数、推进一天、存档读回、退出与重开游戏、
  折叠降频、壳交互（折叠/位置记忆/置顶/拖拽/双击最大化）均未在应用内逐项确认；
  IPC 通路（前端 invoke → 命令）未单独验证。`tauri dev` 启动编译运行正常，日志无 panic 与命令错误。
- **过滤条件搜索用例（Task 4 Step 4）：** 未执行（探针仅验证默认排序路径）。

### Windows

挂起，待用户实机验收（Windows 机器暂不可用）。本记录不含任何 Windows 结论。

---

## 风险与备注

- **无边框窗口跨平台差异：** macOS 拖拽 / 边缘缩放由 Tauri / tao 处理；Windows 上无边框窗口拖拽依赖 `data-tauri-drag-region`，需 Task 6 手测覆盖。若 Windows 折叠尺寸异常，调整 `COLLAPSED_HEIGHT` 与 `minHeight`。
- **drag-region 双击最大化：** Tauri 注入脚本在 drag 区域双击调 `internal_toggle_maximize`（该命令在 `core:default` 中，无需额外权限），macOS 于 mouseup 触发；浮窗被最大化属默认行为。若不可接受，Phase 2 改为手动 `startDragging` 并去掉 `data-tauri-drag-region`。
- **窗口写命令的 ACL：** `core:default` 不含窗口写命令；`setSize/setPosition/setAlwaysOnTop/close/startDragging` 需在 `src-tauri/capabilities/default.json` 显式授权，新增窗口 API 调用时同步补权限。
- **`window.__TAURI__.dpi` 全局可用性：** withGlobalTauri 下 `__TAURI__` 含 `core` / `window` / `dpi` 模块；若特定版本缺 `dpi`，以启动时控制台报错为准，改用 `window.__TAURI__.window` 上的同名导出或 `tauri::command` 自实现窗口控制（不在本计划内预置）。
- **锁竞争：** 全部命令经同一 `Mutex<Option<Game>>` 串行；前端 `poll.js` 已按层级防重叠。重量搜索基于缓存索引，耗时 <100ms，不会长时间堵塞轻量轮询。
- **读档检测窗口：** `Session::loads()` 不可读的版本（None）无法侦测读档——此类版本通常同时是未知 build，状态行标注「未验证版本」；重启应用可强制重读。
- **搜索新鲜度：** `search_players` 使用连接时缓存索引，10 分钟窗口内不反映中转会等变化（spec 重量缓存语义）。
- **Phase 0 的 `snapshot_preview` 命令在本阶段被移除**，不保留兼容层；前端是唯一消费方且同步更新。
