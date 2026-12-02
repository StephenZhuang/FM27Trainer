# FM27 AI 助教 Phase 0（环境打通）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 打通 Tauri 2 + fmlibre-core + 真实 FM27 游戏的数据链路：双平台可编译、macOS 桥接可设置、只读命令能输出己队阵容 JSON（≥20 人，含属性/状态/合同）。

**Architecture:** Tauri 2 单应用（vanilla JS 前端 + Rust 后端）。Rust 后端经 fmlibre-core（git 锁定 rev）连接游戏内存，暴露一个只读快照命令 `snapshot_preview` 与 macOS 桥接命令 `bridge_status`/`bridge_setup_now`；前端 Phase 0 仅做开发预览页（按钮 + JSON 输出）。

**Tech Stack:** Tauri 2、Vite、fmlibre-core（git rev `eec46c6`）、fmlibre-mem、serde/serde_json。

**范围说明：** 本计划只覆盖 spec 的 Phase 0。Phase 1（快照管线 + 悬浮窗）、Phase 1.5（写回 spike）、Phase 2（规则引擎 + 四卡）、Phase 3（写回集成 + 打磨）各自在到达闸门后单独成计划。

**前置事实（已核实）：**
- 本机 macOS 已装 Xcode CLT（`/Applications/Xcode.app/Contents/Developer`），但**未装 Rust**（无 rustc/cargo）；Node v22.14.0、npm 10.9.2 可用。
- 上游 `fmlibre-core` 依赖 Rust `edition 2024` / `rust-version 1.90`；当前 stable 满足。
- 上游公开 API（用于本计划）：`find_game(None)`、`Process::open_read(pid)`、`Session::connect(process, ArraySource::ProfileFirst)`、`Session::players()`、`Session::staff()`（`StaffSummary.is_human`/`club_uid`）、`Session::clubs()`、`Session::club_teams(&club, &players)`、`Session::player_details(&summary)`、`Session::game_date()`、`Session::known_build()`。
- macOS 桥接：`fmlibre-core::bridge_setup`（`Places`/`status`/`set_up`/`BRIDGE_FILE`/`LAUNCHER_FILE`）；产物由 `fmlibre-bridge` crate 构建：`libfmlibre_bridge.dylib` + `fmlibre-launch`（launcher 需与 dylib 同目录）。
- Windows 无需桥接，直接读同用户进程。

## 文件结构总览

```
package.json                      # npm 脚本与依赖（vite、tauri cli）
vite.config.js                    # dev 端口 1420
index.html                        # 入口页
src/main.js                       # Phase 0 开发预览页（读取按钮 + 桥接面板）
src/styles.css                    # 深色极简样式
scripts/make-icon.mjs             # 生成占位 1024 源图（node 内置 zlib，无第三方依赖）
scripts/build-bridge.sh           # 构建 macOS 桥接产物到 src-tauri/resources/macos/
src-tauri/Cargo.toml              # Rust 依赖（tauri、fmlibre-core 锁定 rev）
src-tauri/build.rs                # tauri-build
src-tauri/tauri.conf.json         # 应用配置
src-tauri/capabilities/default.json
src-tauri/src/main.rs             # 入口，调 fm27trainer_lib::run()
src-tauri/src/lib.rs              # 命令：snapshot_preview、bridge_status、bridge_setup_now
src-tauri/resources/macos/        # 桥接产物（本地构建，gitignore）
.gitignore                        # 追加 .vendor/、resources 产物忽略
```

---

### Task 1: 安装 Rust 工具链

**Files:** 无（环境准备）

- [ ] **Step 1: 确认当前无 Rust**

Run: `command -v cargo || echo "cargo not found"`
Expected: `cargo not found`

- [ ] **Step 2: 安装 rustup + stable**

Run:
```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --default-toolchain stable --profile default
```
Expected: 输出 `Rust is installed now. Great!` 或类似成功信息。

- [ ] **Step 3: 验证版本**

Run: `source "$HOME/.cargo/env" && rustc --version && cargo --version`
Expected: 均输出版本号，且 rustc ≥ 1.90（上游要求 `rust-version 1.90`）。

- [ ] **Step 4: 后续所有 shell 命令先加载环境**

本计划中所有 `cargo`/`rustc` 命令都在已 `source "$HOME/.cargo/env"` 的 shell 中执行（或使用 `~/.cargo/bin/cargo` 绝对路径）。

---

### Task 2: 创建功能分支

**Files:** 无（git 操作）

- [ ] **Step 1: 从 develop 切出功能分支**

Run:
```bash
git checkout develop && git pull origin develop && git checkout -b feature/phase0-foundation
```
Expected: `Switched to a new branch 'feature/phase0-foundation'`

---

### Task 3: 前端骨架（package.json / Vite / 入口页）

**Files:**
- Create: `package.json`
- Create: `vite.config.js`
- Create: `index.html`
- Create: `src/main.js`
- Create: `src/styles.css`

- [ ] **Step 1: 写 package.json**

```json
{
  "name": "fm27trainer",
  "private": true,
  "version": "0.1.0",
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "vite build",
    "preview": "vite preview",
    "tauri": "tauri"
  },
  "devDependencies": {
    "@tauri-apps/cli": "^2",
    "vite": "^7"
  }
}
```

- [ ] **Step 2: 写 vite.config.js**

```js
import { defineConfig } from "vite";

export default defineConfig({
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
  },
});
```

- [ ] **Step 3: 写 index.html**

```html
<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>FM27 助教</title>
    <link rel="stylesheet" href="/src/styles.css" />
  </head>
  <body>
    <main id="app"></main>
    <script type="module" src="/src/main.js"></script>
  </body>
</html>
```

- [ ] **Step 4: 写 src/main.js（占位）**

```js
const app = document.querySelector("#app");
app.innerHTML = `
  <header>
    <h1>FM27 助教</h1>
    <p class="hint">Phase 0 · 环境打通</p>
  </header>
  <p>骨架就绪。</p>
`;
```

- [ ] **Step 5: 写 src/styles.css**

```css
:root {
  color-scheme: dark;
}

* {
  box-sizing: border-box;
}

body {
  margin: 0;
  font-family: -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
  background: #16181d;
  color: #e7e9ee;
}

#app {
  padding: 16px;
}

header h1 {
  font-size: 16px;
  margin: 0;
}

.hint {
  color: #8b919c;
  font-size: 12px;
  margin: 4px 0 12px;
}

.actions {
  display: flex;
  gap: 12px;
  align-items: center;
  margin-bottom: 12px;
}

button {
  background: #2d6cdf;
  color: #fff;
  border: 0;
  border-radius: 6px;
  padding: 6px 14px;
  font-size: 13px;
  cursor: pointer;
}

button:disabled {
  opacity: 0.6;
  cursor: default;
}

#status {
  font-size: 12px;
  color: #8b919c;
}

pre {
  background: #1f2229;
  border-radius: 6px;
  padding: 12px;
  font-size: 11px;
  line-height: 1.5;
  overflow: auto;
  max-height: calc(100vh - 140px);
  white-space: pre-wrap;
  word-break: break-all;
}
```

- [ ] **Step 6: 安装 npm 依赖**

Run: `npm install`
Expected: 生成 `package-lock.json` 与 `node_modules/`，无报错。

- [ ] **Step 7: 提交**

```bash
git add package.json package-lock.json vite.config.js index.html src/main.js src/styles.css
git commit -m "feat: 前端骨架（vanilla JS + Vite）"
```

---

### Task 4: Tauri Rust 骨架 + 图标 + 空窗口验证

**Files:**
- Create: `src-tauri/Cargo.toml`
- Create: `src-tauri/build.rs`
- Create: `src-tauri/tauri.conf.json`
- Create: `src-tauri/capabilities/default.json`
- Create: `src-tauri/src/main.rs`
- Create: `src-tauri/src/lib.rs`
- Create: `scripts/make-icon.mjs`
- Generate: `src-tauri/icons/*`（由 `tauri icon` 生成）

- [ ] **Step 1: 写 src-tauri/Cargo.toml**

```toml
[package]
name = "fm27trainer"
version = "0.1.0"
description = "FM27 本地智能分析看板"
edition = "2021"

[lib]
name = "fm27trainer_lib"
crate-type = ["staticlib", "cdylib", "rlib"]

[build-dependencies]
tauri-build = { version = "2", features = [] }

[dependencies]
tauri = { version = "2", features = [] }
serde = { version = "1", features = ["derive"] }
serde_json = "1"

[features]
custom-protocol = ["tauri/custom-protocol"]
```

- [ ] **Step 2: 写 src-tauri/build.rs**

```rust
fn main() {
    tauri_build::build()
}
```

- [ ] **Step 3: 写 src-tauri/tauri.conf.json**

```json
{
  "$schema": "https://schema.tauri.app/config/2",
  "productName": "FM27Trainer",
  "version": "0.1.0",
  "identifier": "com.stephenzhuang.fm27trainer",
  "build": {
    "beforeDevCommand": "npm run dev",
    "devUrl": "http://localhost:1420",
    "beforeBuildCommand": "npm run build",
    "frontendDist": "../dist"
  },
  "app": {
    "withGlobalTauri": true,
    "windows": [
      {
        "label": "main",
        "title": "FM27 助教",
        "width": 480,
        "height": 720
      }
    ],
    "security": {
      "csp": null
    }
  },
  "bundle": {
    "active": true,
    "targets": "all",
    "icon": [
      "icons/32x32.png",
      "icons/128x128.png",
      "icons/128x128@2x.png",
      "icons/icon.icns",
      "icons/icon.ico"
    ]
  }
}
```

- [ ] **Step 4: 写 src-tauri/capabilities/default.json**

```json
{
  "$schema": "../gen/schemas/desktop-schema.json",
  "identifier": "default",
  "description": "主窗口默认能力",
  "windows": ["main"],
  "permissions": ["core:default"]
}
```

- [ ] **Step 5: 写 src-tauri/src/main.rs**

```rust
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    fm27trainer_lib::run()
}
```

- [ ] **Step 6: 写 src-tauri/src/lib.rs（空壳）**

```rust
pub fn run() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
```

- [ ] **Step 7: 写 scripts/make-icon.mjs（生成占位图标源图）**

```js
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";

const SIZE = 1024;
const pixels = Buffer.alloc(SIZE * SIZE * 4);
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    const i = (y * SIZE + x) * 4;
    const accent = x > 256 && x < 768 && y > 256 && y < 768;
    pixels[i] = accent ? 0x2d : 0x16;
    pixels[i + 1] = accent ? 0x6c : 0x18;
    pixels[i + 2] = accent ? 0xdf : 0x1d;
    pixels[i + 3] = 0xff;
  }
}

const crcTable = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

const header = Buffer.alloc(13);
header.writeUInt32BE(SIZE, 0);
header.writeUInt32BE(SIZE, 4);
header[8] = 8;
header[9] = 6;

const raw = Buffer.alloc(SIZE * (SIZE * 4 + 1));
for (let y = 0; y < SIZE; y++) {
  raw[y * (SIZE * 4 + 1)] = 0;
  pixels.copy(raw, y * (SIZE * 4 + 1) + 1, y * SIZE * 4, (y + 1) * SIZE * 4);
}

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", header),
  chunk("IDAT", deflateSync(raw)),
  chunk("IEND", Buffer.alloc(0)),
]);

mkdirSync(new URL("../src-tauri/icons/", import.meta.url), { recursive: true });
writeFileSync(new URL("../src-tauri/icons/source.png", import.meta.url), png);
console.log("wrote src-tauri/icons/source.png");
```

- [ ] **Step 8: 生成图标集**

Run:
```bash
node scripts/make-icon.mjs && npx tauri icon src-tauri/icons/source.png
```
Expected: `src-tauri/icons/` 下生成 `icon.icns`、`icon.ico`、`32x32.png`、`128x128.png`、`128x128@2x.png` 等文件。

- [ ] **Step 9: 编译检查**

Run: `cargo check --manifest-path src-tauri/Cargo.toml`
Expected: `Finished` 无错误（首次运行需下载 tauri 依赖，可能数分钟；后台运行）。

- [ ] **Step 10: 启动空窗口验证**

Run（后台，`timeout` 7200000）:
```bash
npm run tauri dev
```
Expected: 日志出现 `Running ... target/debug/fm27trainer`，弹出标题「FM27 助教」的窗口，页面显示「骨架就绪。」。确认后停止该 dev 进程。

- [ ] **Step 11: 提交**

```bash
git add src-tauri/Cargo.toml src-tauri/Cargo.lock src-tauri/build.rs src-tauri/tauri.conf.json src-tauri/capabilities/default.json src-tauri/src/main.rs src-tauri/src/lib.rs scripts/make-icon.mjs src-tauri/icons/
git commit -m "feat: Tauri 2 Rust 骨架与占位图标"
```

---

### Task 5: 引入 fmlibre-core 与只读快照命令

**Files:**
- Modify: `src-tauri/Cargo.toml`（追加 fmlibre 依赖）
- Modify: `src-tauri/src/lib.rs`（完整替换）
- Modify: `src/main.js`（完整替换）

- [ ] **Step 1: 修改 src-tauri/Cargo.toml，在 `[dependencies]` 追加**

```toml
fmlibre-core = { git = "https://github.com/tozmoz/FMLibreEditor.git", rev = "eec46c6ec9e28960879d28cad23a58fe41b1e2f0" }
fmlibre-mem = { git = "https://github.com/tozmoz/FMLibreEditor.git", rev = "eec46c6ec9e28960879d28cad23a58fe41b1e2f0" }
```

最终 `[dependencies]` 段为：

```toml
[dependencies]
tauri = { version = "2", features = [] }
serde = { version = "1", features = ["derive"] }
serde_json = "1"
fmlibre-core = { git = "https://github.com/tozmoz/FMLibreEditor.git", rev = "eec46c6ec9e28960879d28cad23a58fe41b1e2f0" }
fmlibre-mem = { git = "https://github.com/tozmoz/FMLibreEditor.git", rev = "eec46c6ec9e28960879d28cad23a58fe41b1e2f0" }
```

- [ ] **Step 2: 完整替换 src-tauri/src/lib.rs**

```rust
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
    let session = Session::connect(process, ArraySource::ProfileFirst).map_err(|err| err.to_string())?;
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
        let details = session.player_details(summary).map_err(|err| err.to_string())?;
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
```

- [ ] **Step 3: 完整替换 src/main.js**

```js
const invoke = window.__TAURI__.core.invoke;

const app = document.querySelector("#app");
app.innerHTML = `
  <header>
    <h1>FM27 助教</h1>
    <p class="hint">Phase 0 · 只读预览</p>
  </header>
  <section class="actions">
    <button id="read">读取阵容</button>
    <span id="status"></span>
  </section>
  <pre id="output"></pre>
`;

const status = document.querySelector("#status");
const output = document.querySelector("#output");
const button = document.querySelector("#read");

button.addEventListener("click", async () => {
  status.textContent = "读取中…";
  button.disabled = true;
  try {
    const snapshot = await invoke("snapshot_preview");
    status.textContent = `${snapshot.club.name} · ${snapshot.gameDate ?? "未知日期"} · ${snapshot.squad.length} 人`;
    output.textContent = JSON.stringify(snapshot, null, 2);
  } catch (error) {
    status.textContent = "";
    output.textContent = String(error);
  } finally {
    button.disabled = false;
  }
});
```

- [ ] **Step 4: 编译检查**

Run: `cargo check --manifest-path src-tauri/Cargo.toml`
Expected: `Finished` 无错误（首次会 clone 并编译 fmlibre 依赖，数分钟；后台运行）。

- [ ] **Step 5: 前端构建检查**

Run: `npm run build`
Expected: `dist/` 生成，无错误。

- [ ] **Step 6: 提交**

```bash
git add src-tauri/Cargo.toml src-tauri/Cargo.lock src-tauri/src/lib.rs src/main.js
git commit -m "feat: 只读阵容快照命令 snapshot_preview（fmlibre-core 锁定 rev eec46c6）"
```

---

### Task 6: macOS 桥接构建脚本与设置命令

**Files:**
- Modify: `.gitignore`（追加桥接产物忽略）
- Create: `scripts/build-bridge.sh`
- Create: `src-tauri/resources/macos/.gitkeep`
- Modify: `src-tauri/src/lib.rs`（完整替换）
- Modify: `src/main.js`（完整替换）

- [ ] **Step 1: 追加 .gitignore 条目**

在 `.gitignore` 末尾追加：

```gitignore

# 本地构建的 macOS 桥接产物（脚本生成，不提交）
.vendor/
src-tauri/resources/macos/*
!src-tauri/resources/macos/.gitkeep
```

- [ ] **Step 2: 写 scripts/build-bridge.sh**

```bash
#!/usr/bin/env bash
set -euo pipefail

REV="eec46c6ec9e28960879d28cad23a58fe41b1e2f0"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VENDOR="$ROOT/.vendor/FMLibreEditor"
OUT="$ROOT/src-tauri/resources/macos"

if [ ! -d "$VENDOR/.git" ]; then
  git clone https://github.com/tozmoz/FMLibreEditor.git "$VENDOR"
fi

git -C "$VENDOR" fetch origin "$REV"
git -C "$VENDOR" checkout --detach "$REV"

(cd "$VENDOR" && cargo build -p fmlibre-bridge)

mkdir -p "$OUT"
cp "$VENDOR/target/debug/libfmlibre_bridge.dylib" "$OUT/"
cp "$VENDOR/target/debug/fmlibre-launch" "$OUT/"
echo "桥接产物已就位：$OUT"
```

- [ ] **Step 3: 写空占位文件 src-tauri/resources/macos/.gitkeep**

（内容为空）

- [ ] **Step 4: 完整替换 src-tauri/src/lib.rs**

```rust
use fmlibre_core::{find_game, ArraySource, PlayerIndex, Session};
use fmlibre_mem::Process;
use serde::Serialize;
use serde_json::{json, Value};

pub fn run() {
    tauri::Builder::default()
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
    let session = Session::connect(process, ArraySource::ProfileFirst).map_err(|err| err.to_string())?;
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
        let details = session.player_details(summary).map_err(|err| err.to_string())?;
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
        let status = bridge_setup::set_up(&places()?, &files_dir()).map_err(|err| err.to_string())?;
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
```

- [ ] **Step 5: 完整替换 src/main.js（加桥接面板）**

```js
const invoke = window.__TAURI__.core.invoke;

const app = document.querySelector("#app");
app.innerHTML = `
  <header>
    <h1>FM27 助教</h1>
    <p class="hint">Phase 0 · 只读预览</p>
  </header>
  <section class="actions">
    <button id="read">读取阵容</button>
    <span id="status"></span>
  </section>
  <section class="actions">
    <button id="bridge-check">桥接状态</button>
    <button id="bridge-setup">设置桥接（需先退出 Steam）</button>
    <span id="bridge-status"></span>
  </section>
  <pre id="output"></pre>
`;

const status = document.querySelector("#status");
const output = document.querySelector("#output");
const button = document.querySelector("#read");
const bridgeStatusEl = document.querySelector("#bridge-status");

button.addEventListener("click", async () => {
  status.textContent = "读取中…";
  button.disabled = true;
  try {
    const snapshot = await invoke("snapshot_preview");
    status.textContent = `${snapshot.club.name} · ${snapshot.gameDate ?? "未知日期"} · ${snapshot.squad.length} 人`;
    output.textContent = JSON.stringify(snapshot, null, 2);
  } catch (error) {
    status.textContent = "";
    output.textContent = String(error);
  } finally {
    button.disabled = false;
  }
});

document.querySelector("#bridge-check").addEventListener("click", async () => {
  bridgeStatusEl.textContent = "检查中…";
  try {
    const info = await invoke("bridge_status");
    if (info === null) {
      bridgeStatusEl.textContent = "Windows 无需桥接";
    } else if (info.ready) {
      bridgeStatusEl.textContent = "已就绪";
    } else if (info.installed) {
      bridgeStatusEl.textContent = "文件已安装，但启动选项未生效";
    } else {
      bridgeStatusEl.textContent = "未安装";
    }
  } catch (error) {
    bridgeStatusEl.textContent = String(error);
  }
});

document.querySelector("#bridge-setup").addEventListener("click", async () => {
  bridgeStatusEl.textContent = "设置中…";
  try {
    const info = await invoke("bridge_setup_now");
    if (info === null) {
      bridgeStatusEl.textContent = "Windows 无需桥接";
    } else if (info.ready) {
      bridgeStatusEl.textContent = "已就绪";
    } else {
      bridgeStatusEl.textContent = `未就绪：${info.launchOption}`;
    }
  } catch (error) {
    bridgeStatusEl.textContent = String(error);
  }
});
```

- [ ] **Step 6: 构建桥接产物（后台，约数分钟）**

Run: `bash scripts/build-bridge.sh`
Expected: 输出 `桥接产物已就位：.../src-tauri/resources/macos`；`ls src-tauri/resources/macos` 含 `libfmlibre_bridge.dylib` 与 `fmlibre-launch`。

- [ ] **Step 7: 编译检查**

Run: `cargo check --manifest-path src-tauri/Cargo.toml`
Expected: `Finished` 无错误。

- [ ] **Step 8: 提交**

```bash
git add .gitignore scripts/build-bridge.sh src-tauri/resources/macos/.gitkeep src-tauri/src/lib.rs src/main.js
git commit -m "feat: macOS 桥接构建脚本与桥接设置命令"
```

---

### Task 7: macOS 端到端验收（需用户参与）

**Files:** 无（运行与验收）

- [x] **Step 1: 推送功能分支**

```bash
git push -u origin feature/phase0-foundation
```

- [x] **Step 2: 退出 Steam**

```bash
osascript -e 'quit app "Steam"'
sleep 3
pgrep -x steam_osx && echo "仍在运行" || echo "Steam 已退出"
```
Expected: `Steam 已退出`。（若仍在运行，请用户手动退出。）

- [x] **Step 3: 启动开发应用**

Run（后台，`timeout` 7200000）: `npm run tauri dev`
Expected: 窗口出现「FM27 助教」。

- [x] **Step 4: 设置桥接**

在应用内点击「设置桥接（需先退出 Steam）」。
Expected: 状态显示「已就绪」；若显示 `Steam is running ...`，退出 Steam 后重试；若显示 `NoLibrary`，确认 Step 6（Task 6）产物存在。

- [x] **Step 5: 启动游戏并读档**

用户在 Steam 中启动 FM27，加载生涯存档（庄 龙-约克城），进入游戏主界面。

- [x] **Step 6: 读取阵容**

在应用内点击「读取阵容」。
Expected:
- 状态行显示「俱乐部名 · 游戏日期 · N 人」，N ≥ 20；
- JSON 中每人 `details` 含属性（`attributes`）、状态（`condition`/`matchSharpness`/`morale`）、合同（`contract`）。

macOS 验收：2026-12-02 · 约克城足球俱乐部 · 35 人 · 游戏日期 2034-08-18

- [x] **Step 7: 记录验收结果**

在本计划文件勾选本任务各步骤，并在 Step 6 后追加一行记录：
```
macOS 验收：<日期> · <俱乐部> · <N 人> · 游戏日期 <日期>
```

- [x] **Step 8: 提交验收记录**

```bash
git add docs/superpowers/plans/2026-12-02-fm27-phase0-foundation.md
git commit -m "docs: Phase 0 macOS 验收通过"
git push
```

**若验收失败（连接不上/阵容为空）：** 停止后续任务，记录错误原文（命令返回的 `String` 错误），按 spec「Phase 0 失败则路线重议」与用户讨论，不改代码硬撑。

---

### Task 8: Windows 端到端验收（用户实机，AI 不代填结论）

**Files:** 无（用户操作）

- [ ] **Step 1: Windows 安装工具链**

在 Windows 机器（管理员 PowerShell）：
```powershell
winget install --id Rustlang.Rustup -e
winget install --id OpenJS.NodeJS.LTS -e
winget install --id Microsoft.VisualStudio.2022.BuildTools -e --override "--wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
```
新开终端后：
```powershell
rustup default stable
rustc --version
node --version
```
Expected: rustc ≥ 1.90、node ≥ 20。

- [ ] **Step 2: 拉取分支并安装依赖**

```powershell
git clone git@github.com:StephenZhuang/FM27Trainer.git
cd FM27Trainer
git checkout feature/phase0-foundation
npm install
```

- [ ] **Step 3: 编译检查**

```powershell
cargo check --manifest-path src-tauri/Cargo.toml
```
Expected: `Finished` 无错误。

- [ ] **Step 4: 启动应用并读取阵容**

- 先启动 FM27 并加载生涯（Windows 无需桥接，直接读同用户进程）；
- `npm run tauri dev`；
- 点击「读取阵容」。
Expected: 状态行显示俱乐部、日期、N ≥ 20；JSON 含属性/状态/合同。

- [ ] **Step 5: 用户回报结果**

用户回报：通过 / 失败（附错误原文）。AI 只记录用户结论，不声称「Windows 已验证」（见规则 50）。

- [ ] **Step 6: 记录验收结果**

在计划文件追加：
```
Windows 验收：<日期> · 用户实机 · <俱乐部> · <N> 人
```
提交：
```bash
git add docs/superpowers/plans/2026-12-02-fm27-phase0-foundation.md
git commit -m "docs: Phase 0 Windows 用户实机验收记录"
git push
```

---

### Task 9: 回写规则文件（选型与验证命令）

**Files:**
- Modify: `.qoder/rules/00-project-overview.md`
- Modify: `.qoder/rules/30-coding-standards.md`

- [ ] **Step 1: 更新 00-project-overview.md 的计划选型段**

把该段：

```
- 依赖选型在 Phase 0 脚手架初始化时确定并回写本文件；同类依赖禁止引入第二套
- 计划选型（Phase 0 确认后回写）：JS 测试框架 vitest（规则引擎 fixture 单测）
```

替换为：

```
- 依赖选型已登记：Tauri 2、Vite 7、前端 vanilla ES modules（无框架）；数据层 fmlibre-core + fmlibre-mem（git 锁定 rev eec46c6ec9e28960879d28cad23a58fe41b1e2f0）；JS 测试框架 vitest 于 Phase 2 引入
- macOS 桥接产物由 scripts/build-bridge.sh 本地构建到 src-tauri/resources/macos/（不提交）；Windows 无需桥接
- 同类依赖禁止引入第二套
```

- [ ] **Step 2: 更新 30-coding-standards.md 的验证段**

把「编辑后验证（必须执行）」整段替换为：

```
## 编辑后验证（必须执行）

- **Rust 修改后**：`cargo check --manifest-path src-tauri/Cargo.toml`（在仓库根目录执行）
- **前端 UI 修改后**：`npm run build`
- **规则引擎修改后**：`npm test`（Phase 2 引入 vitest 后生效）
- 验证失败时，先定位原因并修复，再继续后续编辑
- 构建与测试一律以非交互方式在后台运行，不启动浏览器窗口或弹窗；`tauri dev` 须显式设置长超时并在确认启动后停止
```

- [ ] **Step 3: 提交**

```bash
git add .qoder/rules/00-project-overview.md .qoder/rules/30-coding-standards.md
git commit -m "docs: 回写 Phase 0 技术选型与验证命令"
git push
```

---

### Task 10: 合并回 develop 并清理分支（双平台验收通过后才执行）

**Files:** 无（git 操作）

- [ ] **Step 1: 确认双平台验收**

确认 Task 7（macOS）与 Task 8（Windows）均已通过；任一未通过则**停止，不合并**。

- [ ] **Step 2: 合并并推送**

```bash
git checkout develop
git pull origin develop
git merge --no-ff feature/phase0-foundation
git push origin develop
```
Expected: 合并成功。

- [ ] **Step 3: 删除功能分支（本地 + 远端）**

```bash
git branch -d feature/phase0-foundation
git push origin --delete feature/phase0-foundation
```

---

## Phase 0 验收清单（对照 spec）

- [ ] Tauri 2 脚手架可启动（macOS 本机验证）
- [ ] fmlibre-core 双平台编译（macOS 本机 + Windows 用户实机）
- [ ] 连接真实游戏，输出己队阵容 JSON ≥20 人，含属性/状态/合同（双平台）
- [ ] macOS bridge 设置流程走通（设置→启动游戏→读取成功）
- [ ] 若失败：记录错误原文并回到用户讨论路线，不进入 Phase 1

## 风险与预案

- **fmlibre-core 编译失败**（工具链过旧）：升级 rustup stable；仍失败则记录完整错误与用户讨论。
- **桥接注入失败**（游戏读不到/无权限）：确认从 Steam 启动且启动选项含 `fmlibre-launch %command%`；确认 `~/Library/Application Support/FM27Trainer/` 下两个文件存在。
- **游戏更新导致版本未知**：`knownBuild: false` 属预期，只读仍可用；写回相关能力不在本阶段。
- **Windows 编译问题（MSVC/WebView2）**：安装 VS Build Tools C++ 工作负载；Win10/11 自带 WebView2。
