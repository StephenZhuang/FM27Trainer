use std::sync::{Arc, Mutex, PoisonError};

use fmlibre_core::{ArraySource, ClubIndex, ClubSummary, Fixtures, FmDate, PlayerIndex, Session};
use fmlibre_mem::Process;
use serde::Serialize;

/// 结构化错误：前端据 kind 进入等待态（"noGame" 游戏未运行 / "noSave" 未读档或不支持 /
/// "failed" 读取失败（丢弃会话）/ "rejected" 请求或游戏状态不满足（保留会话））。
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
        Self {
            kind: "noGame",
            message: message.to_string(),
        }
    }

    pub fn no_save(message: impl ToString) -> Self {
        Self {
            kind: "noSave",
            message: message.to_string(),
        }
    }

    pub fn failed(message: impl ToString) -> Self {
        Self {
            kind: FAILED,
            message: message.to_string(),
        }
    }

    pub fn rejected(message: impl ToString) -> Self {
        Self {
            kind: "rejected",
            message: message.to_string(),
        }
    }
}

/// 常驻的游戏会话与索引缓存；游戏退出、读档或换档后整体重建。
pub struct Game {
    /// 游戏进程 pid；写回模块另开读写句柄时使用。
    pub pid: u32,
    pub session: Session,
    pub players: PlayerIndex,
    pub club: ClubSummary,
    /// 俱乐部索引，转会 scout 用来解析球场 / 球员所属俱乐部。
    pub clubs: ClubIndex,
    /// 人类主教练执教的俱乐部；scout 据此排除其他人类玩家的球队。
    pub human_clubs: Vec<u32>,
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
        let human_clubs: Vec<u32> = staff
            .iter()
            .filter(|member| member.is_human)
            .filter_map(|member| member.club_uid)
            .collect();
        let club = human_clubs
            .iter()
            .find_map(|uid| clubs.get(*uid))
            .cloned()
            .ok_or_else(|| SnapshotError::no_save("未读档或未找到人类主教练执教的俱乐部"))?;
        let loads = session.loads();
        Ok(Self {
            pid,
            session,
            players,
            club,
            clubs,
            human_clubs,
            loads,
            fixtures: None,
        })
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
