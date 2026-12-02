---
trigger: glob
globs: "*.rs,*.js,*.html,*.css"
---

# 编码规范

## 通用

- 代码标识符（变量、函数、类型、文件名）一律英文
- 文档与注释一律中文
- 禁止提交调试代码（`console.log`、`dbg!`、临时 `println!` 调试输出）与任何密钥、口令、token
- 禁止手改 `Cargo.lock` 中 fmlibre-core 的 rev；依赖升级走单独提交并说明原因

## Rust（后端）

- 提交前 `cargo fmt` 与 `cargo clippy` 无警告
- 错误用 `Result` 向上传递，经 Tauri 命令序列化为明确错误信息；禁止 panic 导致应用崩溃
- 只读与写回代码路径分开模块，写回入口集中且带前置校验

## JS（前端）

- 原生 ES modules，不引入框架；规则引擎为纯函数、无 DOM 依赖，保证 fixture 可离线测试
- 阈值默认值集中定义（单一来源），禁止散落在各卡片逻辑中硬编码

## 编辑后验证（必须执行）

- **Rust 修改后**：`cargo check --manifest-path src-tauri/Cargo.toml`（在仓库根目录执行）
- **前端 UI 修改后**：`npm run build`
- **规则引擎修改后**：`npm test`（Phase 2 引入 vitest 后生效）
- 验证失败时，先定位原因并修复，再继续后续编辑
- 构建与测试一律以非交互方式在后台运行，不启动浏览器窗口或弹窗；`tauri dev` 须显式设置长超时并在确认启动后停止
