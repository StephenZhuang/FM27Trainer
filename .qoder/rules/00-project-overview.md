---
trigger: always_on
---

# 项目概览

## 系统定位

FM27Trainer（FM27 AI 助教）是《Football Manager 27》的本地智能分析看板。游戏运行中实时读取内存（含未保存进度），以纯本地规则输出四张决策卡：

1. 选人与轮换：推荐首发 XI，含轮换档位、位置锁定、体能/伤病/赛程预警、选人对照卡
2. 同位置人员评估：位置组深度排序，标注 留 / 卖 / 租
3. 转会目标清单：自动短板分析，输出即战力 + 潜力股两组
4. 卖人与续约建议：给出 续 / 卖 / 放 标签

数据链路：游戏内存（game_plugin 原生模块）→ fmlibre-core → Rust 快照命令 → JS 规则引擎 → 悬浮窗看板。

## 技术栈约束

- Tauri 2 单应用，Windows + macOS 双端同一套代码
- Rust 后端依赖 fmlibre-core（GPL-3.0，git 锁定 rev），只经其公开 API 访问游戏内存
- 前端 HTML/CSS/JS 原生实现，不引入 React 等框架；业务规则全部在 JS 规则引擎（纯函数）
- 界面中文；悬浮窗无边框、置顶、可折叠；游戏需窗口化运行
- 依赖选型已登记：Tauri 2、Vite 7、前端 vanilla ES modules（无框架）；数据层 fmlibre-core + fmlibre-mem（git 锁定 rev eec46c6ec9e28960879d28cad23a58fe41b1e2f0）；JS 测试框架 vitest 于 Phase 2 引入
- macOS 桥接产物由 scripts/build-bridge.sh 本地构建到 src-tauri/resources/macos/（不提交）；Windows 无需桥接
- 同类依赖禁止引入第二套
- 明确禁止：LLM / 对话 / 联网 / 任何网络监听端口 / 其他 UI 框架

## 事实源约定

- 需求规格 `docs/superpowers/specs/2026-12-02-fm27-ai-analyst-design.md` 是唯一需求事实源；需求变更必须先改 spec 并获用户确认（见 10-change-management）
- 旧文档 `2026-11-10-fm27-mac-trainer-design.md` 已废弃，仅历史存档，不得作为开发依据
- 评分口径与四卡规则以 spec「规则引擎」节为准，禁止在代码中私自调整（见 40-analysis-rules）

## 团队事实

- 单人开发 + AI 助手辅助
- 本规则体系的受众：开发者本人与 AI 编程助手
