# FM27Trainer（FM27 AI 助教）

为《Football Manager 27》提供的本地智能分析看板：游戏运行中实时读取内存，以纯本地规则输出选人与轮换、同位置人员评估、转会目标、卖人与续约四张决策卡；Windows + macOS 双端同一套应用，彻底不用 LLM、无联网。

- 技术栈：Tauri 2 + Rust（经 fmlibre-core 读取游戏内存）+ HTML/CSS/JS（原生，无前端框架；规则引擎为 JS 纯函数）
- 平台：Windows + macOS，游戏内悬浮窗看板（无边框、置顶、可折叠），界面中文，单机本地
- 需求规格（唯一需求事实源）：`docs/superpowers/specs/2026-12-02-fm27-ai-analyst-design.md`
- 旧修改器设计已废弃：`docs/superpowers/specs/2026-11-10-fm27-mac-trainer-design.md`（仅历史存档，不得作为开发依据）

## AI 协作规则索引

规则正文统一维护在 `.qoder/rules/`，按主题拆分：

| 文件 | 主题 |
|------|------|
| `.qoder/rules/00-project-overview.md` | 项目背景、技术栈约束、事实源约定 |
| `.qoder/rules/10-change-management.md` | 文档先行的变更管理流程 |
| `.qoder/rules/20-architecture.md` | Tauri 分层边界、只读边界与数据原则 |
| `.qoder/rules/30-coding-standards.md` | 编码规范与编辑后验证 |
| `.qoder/rules/40-analysis-rules.md` | 分析规则引擎口径（评分模型与四卡规则） |
| `.qoder/rules/50-testing-platform.md` | 测试要求与双平台验证 |
