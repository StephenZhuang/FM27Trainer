# FM27Trainer 设计文档（Mac 自用修改器）

- 日期：2026-11-10
- 状态：已批准
- 目标游戏：Football Manager 27（Steam Mac 版，arm64，Unity IL2CPP）
- 用途：自用，单机生涯模式

## 背景与可行性证据（本机实测）

- FM27 为 Unity IL2CPP 构建：`GameAssembly.dylib`（202MB）+ 未加密 `global-metadata.dat`（魔数 AF1BB1FA，v39）。
- `GameAssembly.dylib` 导出 241 个 `il2cpp_*` 运行时 API，含按名字查类/查字段/读写字段值所需的全部函数。
- fm.app 签名含 `allow-dyld-environment-variables` 与 `disable-library-validation`，允许 `DYLD_INSERT_LIBRARIES` 注入，无需关闭 SIP。
- 外部进程读写内存被系统拦截（hardened runtime、无 get-task-allow、SIP 开启，实测 task_for_pid 失败），故不采用外部内存修改路线。
- BepInEx IL2CPP 官方不支持 macOS，UnityExplorer 等现成插件框架不可用，故自研注入 dylib。

## 目标

- F1. 资金修改：俱乐部余额、转会预算、工资预算，可在面板中查看当前值并改为指定值。
- F2. 球员属性修改：查看当前俱乐部阵容列表，对选中球员修改基础属性值；CA/PA 在 Phase 1 确认字段可直达后纳入，否则明确列入后续版本。
- F3. 网页面板：浏览器访问 localhost 页面完成上述操作，无需游戏内覆盖 UI。
- F4. 修改即时生效（游戏 UI 可见），经游戏正常存档后持久化。

## 非目标

- 不做比赛结果/比分修改、转会合同操作（本期范围外）。
- 不做游戏内 ImGui 菜单、不做 macOS 原生 App 前端。
- 不支持多人模式（Shuffle Draft 等），仅单机生涯。
- 不做分发/发布工程（自用工具，无安装器、无签名公证）。
- 不关闭 SIP，不修改游戏原文件与签名。

## 约束

- macOS arm64，SIP 保持开启。
- 游戏目录仅新增启动脚本；删除脚本与注入物后游戏完全恢复原样。
- HTTP 服务仅绑定 127.0.0.1。
- 类/字段按名字定位，不硬编码内存偏移，以抵抗游戏小版本更新。
- 定位失败只记日志并禁用对应功能，不得导致游戏崩溃。
- 使用前备份存档目录（`~/Library/Application Support/Sports Interactive/Football Manager 27/games`）。

## 架构概览

1. 注入层：启动脚本设置 `DYLD_INSERT_LIBRARIES` 后 exec 游戏真实二进制，经 Steam 启动选项挂载。
2. trainer dylib（C/ObjC）：附加 IL2CPP 域；类/字段按名定位与读写；内嵌 dumper（枚举类名/字段名导出 JSON 供逆向）；仅绑定 127.0.0.1 的极简 HTTP 服务。
3. 网页面板：单 HTML，资金面板 + 阵容/球员属性编辑。

数据流：浏览器 → localhost HTTP → dylib → IL2CPP API 读写游戏对象 → 游戏 UI 可见 → 正常存档持久化。

## 阶段与验收标准

- Phase 0（注入 spike）：最小 dylib 注入后游戏正常启动，日志输出 IL2CPP 类总数；确认类名未混淆。**失败则路线重议，不写后续代码。**
- Phase 1（逆向定位）：导出类列表，定位财务类与球员属性类；验收：改预算后游戏 UI 数值立即变化，存档读档后保持。
- Phase 2（面板）：资金修改页 + 阵容属性编辑页可用；验收：测试存档上完整走通"改钱→改属性→存档→读档"。
- Phase 3（打磨）：常用修改数值与 HTTP 端口可在配置文件调整；启动时检测并提醒备份存档。

## 风险

- FM27 类名可能混淆（FM26 未混淆；Phase 0 验证，若混淆则重议路线）。
- 游戏更新可能改类结构：按名定位降低风险，更新后需重新验证。
- Steam 成就是否受注入影响未知：Phase 0 顺带观察。
- 注入与 Steam 启动链的集成细节：Phase 0 首要验证项。