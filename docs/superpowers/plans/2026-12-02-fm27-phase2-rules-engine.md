# FM27 助教 Phase 2 实施计划：规则引擎与四卡看板

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 Phase 1 已落地的快照管线与悬浮窗壳之上，实现纯 JS 规则引擎（复用上游 fmlibre-core scouting 原语）与四张决策卡的 UI，vitest fixture 单测通过，真实存档人工抽查结果正确。

**Architecture:** 角色权重表（ROLES / SCOUT_POSITIONS）经后端新命令 `role_catalog` 从上游静态表导出一次，前端按上游同公式（scouting.rs eec46c6 的 weights/role_rating/position_factor/fit）计算角色适配分；四卡规则全部为 `src/rules/` 下的 JS 纯函数（fixture 可离线测试）；卡③转会目标的候选搜索经后端新命令 `scout_position` 包装 `Session::scout`（重量层，手动触发 + 10 分钟缓存）；UI 在 `src/cards.js` 渲染四卡，`main.js` 接线。

**Tech Stack:** Tauri 2.13 + fmlibre-core（rev `eec46c6ec9e28960879d28cad23a58fe41b1e2f0`）；前端原生 ES modules；测试 vitest（本阶段引入）；界面中文、数据与标签为主。

**口径事实源：** `docs/superpowers/specs/2026-12-02-fm27-ai-analyst-design.md`「规则引擎」节 + `.qoder/rules/40-analysis-rules.md`。排序主依据 = 关键属性加权角色分（fit）；位置适配是门槛与加成；性格/隐藏属性是修正与风险信号；CA/PA 辅助；状态仅用于选人卡单场修正。禁止自造与上游冲突的属性权重表。

**上游公式对应关系（rev eec46c6，`crates/fmlibre-core/src/scouting.rs`）：**

| 上游 | 位置 | 本计划复刻 |
|---|---|---|
| `weights(role, places)` :1196 | 关键属性权重 3.0、其他 1.0 | `roleWeightList()` Task 3 |
| `role_rating(attributes, weights)` :1203 | Σ(w·a)/Σw，缺属性 → None | `roleRating()` Task 3 |
| `position_factor(rating)` :1215 | ≥18→1.0 / 15–17→0.97 / 13–14→0.88 / 10–12→0.75 / <10→0 | `positionFactor()` Task 3 |
| `Measure::of` :1269 | ip/oop 各取位置内角色最优；both=0.6ip+0.4oop；fit=(both−5)/12·100·factor，clamp 0–100 | `fitFor()` Task 3 |
| `LOWEST_RATING` :1226 | 位置评分门槛 10 | `thresholds.minRating = 10` |
| `Session::scout` :1337 | 全库扫描候选 + 加入概率 + 费用/工资预估 | 后端命令 `scout_position` Task 7 |

**共享模块边界：**

| 文件 | 职责 |
|---|---|
| `src/rules/thresholds.js` | 全部默认阈值集中定义 + 设置合并（唯一阈值来源） |
| `src/rules/primitives.js` | fit 计算、可用性四态与红黄警、位置深度图 |
| `src/rules/contracts.js` | 卡④ 卖人与续约建议 |
| `src/rules/positions.js` | 卡② 同位置人员评估（深度排序 + 留/卖/租） |
| `src/rules/selection.js` | 卡① 选人与轮换（三轮分配/锁定/轮换档/预警/对照卡文本） |
| `src/rules/transfers.js` | 卡③ 短板判定（转会候选由后端 scout 供给） |
| `src/catalog.js` | 启动时取一次角色目录（静态缓存） |
| `src/cards.js` | 四卡 DOM 渲染（数据与标签为主，不写解释句） |
| `src/settings.js` | 设置持久化（阈值/轮换档/排除位置/置顶等） |

---

## Task 1: 后端 `role_catalog` 命令（角色权重表导出）

**Files:**
- Modify: `src-tauri/src/snapshot.rs`（追加）
- Modify: `src-tauri/src/lib.rs`（注册命令）
- Modify: `src/api.js`（加 catalog 方法）

**契约：** `role_catalog()` → `{ positions, personality, attributeGroups, roles, scoutPositions }`。纯静态表导出，与游戏会话无关；不依赖 with_game（游戏不在也能取）。

- [x] **Step 1: 在 `src-tauri/src/snapshot.rs` 顶部 `use` 增补**

```rust
use fmlibre_core::{Role, ScoutPosition, ROLES, SCOUT_POSITIONS};
```

- [x] **Step 2: 追加命令实现**

```rust
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogSnapshot {
    pub positions: Vec<&'static str>,
    pub personality: Vec<&'static str>,
    pub attribute_groups: Vec<(&'static str, Vec<&'static str>)>,
    pub roles: Vec<&'static Role>,
    pub scout_positions: Vec<&'static ScoutPosition>,
}

fn read_catalog() -> CatalogSnapshot {
    CatalogSnapshot {
        positions: POSITIONS.to_vec(),
        personality: PERSONALITY.to_vec(),
        attribute_groups: ATTRIBUTE_GROUPS
            .iter()
            .map(|(group, keys)| (*group, keys.to_vec()))
            .collect(),
        roles: ROLES.iter().collect(),
        scout_positions: SCOUT_POSITIONS.iter().collect(),
    }
}

#[tauri::command]
pub async fn role_catalog() -> Result<CatalogSnapshot, SnapshotError> {
    tauri::async_runtime::spawn_blocking(read_catalog)
        .await
        .map_err(SnapshotError::failed)
}
```

`Role`/`ScoutPosition` 均已 `Serialize`（camelCase，`Role.mask` 已 `#[serde(skip)]`）；`POSITIONS`/`PERSONALITY`/`ATTRIBUTE_GROUPS` 已在现有 `use` 中。

- [x] **Step 3: 在 `src-tauri/src/lib.rs` 注册**

```rust
snapshot::role_catalog,
```

- [x] **Step 4: 验证编译**

```bash
cd /Users/stephenzhuang/workspace/qoderWorkspace/FM27Trainer
export PATH="$HOME/.cargo/bin:$PATH"
cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings
```

Expected: 通过。

- [x] **Step 5: `src/api.js` 加方法**

```js
  catalog: () => call("role_catalog"),
```

- [x] **Step 6: 真机验证**

dev 运行中，WebView 控制台：

```js
await window.__TAURI__.core.invoke("role_catalog")
// roles.length 应 ≥40（两阶段共约 50）；scoutPositions.length === 14；positions.length === 15；personality.length === 8
```

- [x] **Step 7: 提交**

```bash
git add src-tauri/src/snapshot.rs src-tauri/src/lib.rs src/api.js
git commit -m "feat: add role_catalog command exporting upstream role weight tables"
```

---

## Task 2: vitest 引入 + 阈值模块 + 测试基建

**Files:**
- Modify: `package.json`（devDependencies + scripts）
- Create: `src/rules/thresholds.js`
- Create: `tests/fixtures/players.json`（精简样例：3 名球员，字段与 SquadSnapshot 一致）
- Test: `tests/rules/thresholds.test.js`

**约定：** 默认阈值集中在此文件；设置面板与规则函数一律从 `mergedThresholds(settings)` 取，禁止散落魔法数。

- [x] **Step 1: 安装 vitest 并加 scripts**

```bash
cd /Users/stephenzhuang/workspace/qoderWorkspace/FM27Trainer
npm install -D vitest
```

`package.json` scripts 增加：

```json
    "test": "vitest run",
    "test:watch": "vitest"
```

- [x] **Step 2: 写失败测试 `tests/rules/thresholds.test.js`**

```js
import { describe, expect, it } from "vitest";
import { DEFAULTS, mergedThresholds } from "../../src/rules/thresholds.js";

describe("thresholds", () => {
  it("默认值符合 spec 口径", () => {
    expect(DEFAULTS.wonderAge).toBe(21);
    expect(DEFAULTS.wonderGap).toBe(10);
    expect(DEFAULTS.contractWarnMonths).toBe(12);
    expect(DEFAULTS.contractReleaseMonths).toBe(6);
    expect(DEFAULTS.sellAge).toBe(30);
    expect(DEFAULTS.prospectAge).toBe(23);
    expect(DEFAULTS.budgetShare).toBe(0.4);
    expect(DEFAULTS.minRating).toBe(10);
  });

  it("设置覆盖默认值，未知键忽略", () => {
    const merged = mergedThresholds({ sellAge: 32, unknown: 1 });
    expect(merged.sellAge).toBe(32);
    expect(merged.wonderAge).toBe(21);
    expect("unknown" in merged).toBe(false);
  });

  it("非法数值忽略，保留默认", () => {
    const merged = mergedThresholds({ sellAge: Number.NaN, wonderAge: "x" });
    expect(merged.sellAge).toBe(30);
    expect(merged.wonderAge).toBe(21);
  });
});
```

- [x] **Step 3: 跑测试确认失败**

```bash
npx vitest run tests/rules/thresholds.test.js
```

Expected: FAIL（模块不存在）。

- [x] **Step 4: 实现 `src/rules/thresholds.js`**

```js
// 全部默认阈值集中定义；口径见 spec「规则引擎」节与 .qoder/rules/40-analysis-rules.md。
// 单位：体能/锐度为 0–100（原始值 0–10000 /100）；士气 1–20；jadedness 原始值。
export const DEFAULTS = Object.freeze({
  // 小妖口径
  wonderAge: 21,
  wonderGap: 10,
  // 预警线（选人卡）
  fitnessWarn: 60,
  sharpWarn: 60,
  moraleLow: 6,
  jadedHigh: 300,
  // 合同（月）
  contractWarnMonths: 12,
  contractReleaseMonths: 6,
  // 年龄
  sellAge: 30,
  prospectAge: 23,
  // 转会
  budgetShare: 0.4,
  valueMin: 1_000_000,
  // 位置与适配
  minRating: 10,        // 上游 LOWEST_RATING
  naturalRating: 15,    // 上游 accomplished 门槛
  depthCount: 2,        // 数量缺口：可用人数 < 2
  qualityGap: 10,       // 质量缺口：最佳 fit 低于阵容基准 10 分
  // 赛程
  congestDays: 7,       // 未来 N 天 ≥2 场视为密集
  congestMatches: 3,    // 或 N 天内 ≥3 场
  // 轮换档（0 争胜 ↔ 100 培养）
  rotation: 50,
});


export function mergedThresholds(settings = {}) {
  const merged = {};
  for (const [key, fallback] of Object.entries(DEFAULTS)) {
    const value = settings?.[key];
    merged[key] = typeof value === "number" && Number.isFinite(value) ? value : fallback;
  }
  return merged;
}
```


- [x] **Step 5: `tests/fixtures/players.json`（供后续任务复用）**

结构与 `snapshot_squad` 返回的 `squad[]` 元素一致（节选字段）：

```json
[
  {
    "uid": 101,
    "name": "前锋甲",
    "age": 24,
    "nation": "England",
    "positions": ["st", "amc"],
    "currentAbility": 140,
    "potentialAbility": 150,
    "contractExpires": "2036-06-30",
    "squadStatus": 3,
    "transferValue": 25000000,
    "transferListed": false,
    "loanListed": false,
    "positionRatings": { "gk": 1, "sw": 2, "dl": 1, "dc": 4, "dr": 1, "dm": 5, "ml": 8, "mc": 10, "mr": 8, "aml": 12, "amc": 15, "amr": 12, "st": 18, "wbl": 1, "wbr": 1 },
    "attributes": { "finishing": 16, "off_the_ball": 15, "anticipation": 14, "composure": 13, "technique": 14, "first_touch": 14, "acceleration": 15, "pace": 15, "consistency": 14 },
    "member": { "uid": 101, "playsHere": true, "loan": null, "condition": 8500, "matchSharpness": 7500, "jadedness": 50, "morale": 15, "injuries": 0, "bans": 0 }
  },
  {
    "uid": 102,
    "name": "中场乙",
    "age": 20,
    "nation": "Spain",
    "positions": ["mc", "dm"],
    "currentAbility": 120,
    "potentialAbility": 150,
    "contractExpires": "2035-07-31",
    "squadStatus": 10,
    "transferValue": 12000000,
    "transferListed": false,
    "loanListed": false,
    "positionRatings": { "gk": 1, "sw": 2, "dl": 2, "dc": 5, "dr": 2, "dm": 16, "ml": 6, "mc": 17, "mr": 6, "aml": 4, "amc": 12, "amr": 4, "st": 2, "wbl": 2, "wbr": 2 },
    "attributes": { "passing": 15, "tackling": 12, "vision": 14, "decisions": 13, "technique": 14, "work_rate": 15, "stamina": 14, "consistency": 12 },
    "member": { "uid": 102, "playsHere": true, "loan": null, "condition": 5500, "matchSharpness": 4000, "jadedness": 400, "morale": 12, "injuries": 0, "bans": 0 }
  },
  {
    "uid": 103,
    "name": "后卫丙",
    "age": 33,
    "nation": "England",
    "positions": ["dc"],
    "currentAbility": 130,
    "potentialAbility": 130,
    "contractExpires": "2034-01-31",
    "squadStatus": 7,
    "transferValue": 800000,
    "transferListed": false,
    "loanListed": false,
    "positionRatings": { "gk": 1, "sw": 10, "dl": 8, "dc": 16, "dr": 8, "dm": 8, "ml": 2, "mc": 5, "mr": 2, "aml": 1, "amc": 1, "amr": 1, "st": 1, "wbl": 2, "wbr": 2 },
    "attributes": { "marking": 15, "tackling": 15, "heading": 14, "positioning": 15, "jumping_reach": 13, "strength": 14, "concentration": 13, "anticipation": 14, "composure": 12, "decisions": 13, "bravery": 14, "pace": 9 },
    "member": { "uid": 103, "playsHere": true, "loan": null, "condition": 7000, "matchSharpness": 6000, "jadedness": 100, "morale": 10, "injuries": 1, "bans": 0 }
  }
]
```

（`squadStatus` 为游戏合同状态码：1/2/15 关键、3 常规首发、4/5/7/9/14/16/17/20/21 边缘、10/11/13 新星、22 冗员；测试日 2034-08-18。）

- [x] **Step 6: 跑测试确认通过**

```bash
npx vitest run
```

Expected: PASS（3 个用例）。

- [x] **Step 7: 提交**

```bash
git add package.json package-lock.json src/rules/thresholds.js tests/
git commit -m "test: introduce vitest with centralized thresholds module"
```

---

## Task 3: 规则引擎原语（fit / 可用性 / 深度图）

**Files:**
- Create: `src/rules/primitives.js`
- Create: `tests/fixtures/catalog.json`（从 Task 1 命令输出截取：完整 roles/scoutPositions/positions/personality 的**精简版**——仅保留计划内测试用到的键，但结构完全一致）

> 实现说明：`tests/fixtures/catalog.json` 不在仓库里手写全量上游权重表（太长且易漂移）；测试用**最小目录**：见 Step 1 内容。真实运行时目录永远来自后端命令。

- [x] **Step 1: 写 `tests/fixtures/catalog.json`（最小可用目录）**

```json
{
  "positions": ["gk", "sw", "dl", "dc", "dr", "dm", "ml", "mc", "mr", "aml", "amc", "amr", "st", "wbl", "wbr"],
  "personality": ["adaptability", "ambition", "loyalty", "pressure", "professionalism", "sportsmanship", "temperament", "controversy"],
  "attributeGroups": [["hidden", ["consistency", "dirtiness", "important_matches", "injury_proneness", "versatility"]]],
  "roles": [
    { "key": "cf", "phase": "inPossession", "line": "striker", "keyAttributes": ["finishing", "off_the_ball", "anticipation", "composure"], "otherAttributes": ["technique", "first_touch", "acceleration"] },
    { "key": "af", "phase": "inPossession", "line": "striker", "keyAttributes": ["finishing", "acceleration", "off_the_ball"], "otherAttributes": ["composure", "technique", "pace"] },
    { "key": "dlp", "phase": "inPossession", "line": "centralMidfield", "keyAttributes": ["passing", "vision", "decisions", "technique"], "otherAttributes": ["composure", "work_rate", "stamina"] },
    { "key": "cm", "phase": "inPossession", "line": "centralMidfield", "keyAttributes": ["passing", "tackling", "work_rate", "decisions"], "otherAttributes": ["vision", "stamina", "technique"] },
    { "key": "bpd", "phase": "inPossession", "line": "centreBack", "keyAttributes": ["marking", "tackling", "heading", "positioning", "jumping_reach", "strength"], "otherAttributes": ["concentration", "anticipation", "composure", "decisions", "bravery", "pace"] },
    { "key": "s", "phase": "outOfPossession", "line": "striker", "keyAttributes": ["off_the_ball", "anticipation", "acceleration"], "otherAttributes": ["finishing", "composure", "pace"] },
    { "key": "bwm", "phase": "outOfPossession", "line": "centralMidfield", "keyAttributes": ["tackling", "work_rate", "stamina"], "otherAttributes": ["anticipation", "decisions", "aggression"] },
    { "key": "dc", "phase": "outOfPossession", "line": "centreBack", "keyAttributes": ["marking", "tackling", "positioning", "concentration"], "otherAttributes": ["heading", "strength", "anticipation", "bravery"] }
  ],
  "scoutPositions": [
    { "key": "dc", "lines": ["centreBack"] },
    { "key": "mc", "lines": ["centralMidfield", "attackingMidfield", "defensiveMidfield"] },
    { "key": "st", "lines": ["striker"] }
  ]
}
```

- [x] **Step 2: 写失败测试 `tests/rules/primitives.test.js`**

```js
import { describe, expect, it } from "vitest";
import catalog from "../fixtures/catalog.json" with { type: "json" };
import players from "../fixtures/players.json" with { type: "json" };
import { DEFAULTS, mergedThresholds } from "../../src/rules/thresholds.js";
import {
  availability,
  fitFor,
  positionFactor,
  positionDepth,
  roleRating,
} from "../../src/rules/primitives.js";

describe("positionFactor（上游 scouting.rs:1215 同值）", () => {
  it("分段与上游一致", () => {
    expect(positionFactor(18)).toBe(1.0);
    expect(positionFactor(20)).toBe(1.0);
    expect(positionFactor(15)).toBe(0.97);
    expect(positionFactor(13)).toBe(0.88);
    expect(positionFactor(10)).toBe(0.75);
    expect(positionFactor(9)).toBe(0);
  });
});

describe("roleRating（上游 scouting.rs:1203 同公式）", () => {
  it("关键属性 3.0 / 其他 1.0 加权平均", () => {
    const attributes = { finishing: 16, off_the_ball: 15, anticipation: 14, composure: 13, technique: 14, first_touch: 14, acceleration: 15 };
    const roles = catalog.roles.find((role) => role.key === "cf");
    // (3*(16+15+14+13) + (14+14+15)) / (4*3+3) = (174+43)/15 = 14.466...
    const rating = roleRating(attributes, roles);
    expect(rating).toBeCloseTo(217 / 15, 4);
  });

  it("缺属性返回 null", () => {
    expect(roleRating({ finishing: 16 }, catalog.roles.find((r) => r.key === "cf"))).toBeNull();
  });
});

describe("fitFor（上游 Measure::of 同公式）", () => {
  it("前锋甲打 ST：fit 落在 0–100 且位置系数生效", () => {
    const striker = players[0];
    const fit = fitFor(striker, "st", catalog);
    // 手算：ip 角色 cf/af 取高者，oop 角色 s；both=0.6ip+0.4oop；rating=18 → factor=1.0
    expect(fit).toBeGreaterThan(40);
    expect(fit).toBeLessThanOrEqual(100);
  });

  it("非 scoutPosition 位置返回 null", () => {
    expect(fitFor(players[0], "gk", catalog)).toBeNull();
  });

  it("无角色可评估时返回 null（上游 (None,None) => None）", () => {
    expect(fitFor(players[1], "st", catalog)).toBeNull();
  });

  it("位置评分低于门槛的球员 fit 为 0", () => {
    const lowRated = {
      ...players[0],
      positionRatings: { ...players[0].positionRatings, st: 2 },
    };
    expect(fitFor(lowRated, "st", catalog)).toBe(0);
  });
});

describe("availability（红黄警）", () => {
  const t = mergedThresholds();
  it("健康主力为 ok 无警", () => {
    expect(availability(players[0].member, t)).toEqual({ state: "ok", red: false, yellow: false });
  });
  it("体能低于预警线 → 红警", () => {
    const result = availability(players[1].member, t);
    expect(result.red).toBe(true);
    expect(result.state).toBe("tired");
  });
  it("伤病优先于疲劳", () => {
    const result = availability(players[2].member, t);
    expect(result.state).toBe("injury");
    expect(result.red).toBe(true);
  });
});

describe("positionDepth（位置深度图）", () => {
  it("过滤不可打与无 fit 者，按 fit 降序、并列按能力降序", () => {
    const squad = [
      { uid: 2, currentAbility: 140, positionRatings: { st: 15 }, fit: { st: 60 } },
      { uid: 1, currentAbility: 150, positionRatings: { st: 18 }, fit: { st: 60 } },
      { uid: 3, currentAbility: 160, positionRatings: { st: 12 }, fit: { st: 30 } },
      { uid: 4, currentAbility: 170, positionRatings: { st: 9 }, fit: { st: 90 } },
      { uid: 5, currentAbility: 180, positionRatings: { st: 16 }, fit: { st: null } },
    ];
    const depth = positionDepth(squad, "st");
    expect(depth.map((player) => player.uid)).toEqual([1, 2, 3]);
  });
});
```

- [x] **Step 3: 跑测试确认失败**

```bash
npx vitest run tests/rules/primitives.test.js
```

Expected: FAIL（模块不存在）。

- [x] **Step 4: 实现 `src/rules/primitives.js`**

```js
import { DEFAULTS } from "./thresholds.js";

// 上游 scouting.rs（rev eec46c6）position_factor 的分段，见计划头部对照表。
export function positionFactor(rating) {
  if (rating >= 18) return 1.0;
  if (rating >= 15) return 0.97;
  if (rating >= 13) return 0.88;
  if (rating >= 10) return 0.75;
  return 0;
}

// 上游 weights/role_rating：关键属性权重 3.0、其他 1.0 的加权平均；缺任一属性返回 null。
export function roleRating(attributes, role) {
  let sum = 0;
  let total = 0;
  for (const key of role.keyAttributes) {
    const value = attributes[key];
    if (value === undefined) return null;
    sum += 3.0 * value;
    total += 3.0;
  }
  for (const key of role.otherAttributes) {
    const value = attributes[key];
    if (value === undefined) return null;
    sum += 1.0 * value;
    total += 1.0;
  }
  return total > 0 ? sum / total : null;
}

function rolesForPosition(position, phase, catalog) {
  const scout = catalog.scoutPositions.find((entry) => entry.key === position);
  if (!scout) return [];
  return catalog.roles.filter((role) => role.phase === phase && scout.lines.includes(role.line));
}

// 上游 Measure::of / fit 合成：ip/oop 各取位置内角色最优；both=0.6ip+0.4oop；
// fit = clamp(round((both-5)/12*100*position_factor(rating)), 0, 100)。
export function fitFor(player, position, catalog) {
  const rating = player.positionRatings?.[position] ?? 0;
  const best = (phase) => {
    let top = null;
    for (const role of rolesForPosition(position, phase, catalog)) {
      const value = roleRating(player.attributes ?? {}, role);
      if (value !== null && (top === null || value > top)) top = value;
    }
    return top;
  };
  const ip = best("inPossession");
  const oop = best("outOfPossession");
  if (ip === null && oop === null) return null;
  const both = ip !== null && oop !== null ? 0.6 * ip + 0.4 * oop : (ip ?? oop);
  return Math.max(0, Math.min(100, Math.round(((both - 5) / 12) * 100 * positionFactor(rating))));
}

// 单场可用性：红警 = 伤病 / 停赛 / 体能低于预警线 / 高疲惫；黄警 = 锐度不足 / 士气低。
export function availability(member, thresholds = DEFAULTS) {
  if (member.injuries > 0) return { state: "injury", red: true, yellow: false };
  if (member.bans > 0) return { state: "ban", red: true, yellow: false };
  if (member.condition / 100 < thresholds.fitnessWarn || member.jadedness > thresholds.jadedHigh) {
    return { state: "tired", red: true, yellow: false };
  }
  const yellow =
    member.matchSharpness / 100 < thresholds.sharpWarn || member.morale < thresholds.moraleLow;
  return { state: "ok", red: false, yellow };
}

// 位置深度图：可打该位置（位置评分 ≥ minRating）的球员按 fit 降序。
// 入参 squad 元素需带 fit 对象（{position: fit}，见 calculateFits）。
export function positionDepth(squad, position, thresholds = DEFAULTS) {
  return squad
    .filter((player) => (player.positionRatings?.[position] ?? 0) >= thresholds.minRating)
    .filter((player) => player.fit?.[position] !== null && player.fit?.[position] !== undefined)
    .sort((a, b) => b.fit[position] - a.fit[position] || b.currentAbility - a.currentAbility);
}

// 为整队计算全部 scout 位置的 fit（一次 O(球员×位置×角色)）。
export function calculateFits(squad, catalog) {
  return squad.map((player) => ({
    ...player,
    fit: Object.fromEntries(
      catalog.scoutPositions.map((position) => [position.key, fitFor(player, position.key, catalog)]),
    ),
  }));
}
```

- [x] **Step 5: 跑测试确认通过**

```bash
npx vitest run
```

Expected: 全部 PASS。

- [x] **Step 6: 提交**

```bash
git add src/rules/primitives.js tests/rules/primitives.test.js tests/fixtures/catalog.json
git commit -m "feat: add rule engine primitives mirroring upstream scouting formulas"
```

---

## Task 4: 卡④ 卖人与续约建议

**Files:**
- Create: `src/rules/contracts.js`
- Test: `tests/rules/contracts.test.js`

**口径（spec 卡 4 + 规则 40）：**
- 续约：合同 ≤ 预警月数（默认 12）且（主力适配 或 年轻高潜）。
- 卖出：年龄 ≥ 卖出线（默认 30）且（适配不足 / 贡献低于工资档 / 位置饱和有更优者）且身价 ≥ 下限 → 卖。
- 不续约（放）：合同 ≤ 6 个月且边缘球员。

- [x] **Step 1: 写失败测试 `tests/rules/contracts.test.js`**

```js
import { describe, expect, it } from "vitest";
import catalog from "../fixtures/catalog.json" with { type: "json" };
import players from "../fixtures/players.json" with { type: "json" };
import { mergedThresholds } from "../../src/rules/thresholds.js";
import { calculateFits } from "../../src/rules/primitives.js";
import { contractAdvice, monthsBetween } from "../../src/rules/contracts.js";

const withBestFit = (rows) =>
  rows.map((row) => ({
    ...row,
    bestFit: Math.max(...Object.values(row.fit).filter((value) => value !== null), 0),
  }));
const squad = withBestFit(calculateFits(players, catalog));
const t = mergedThresholds();
const today = "2034-08-18";

describe("monthsBetween", () => {
  it("整月差与尾月", () => {
    expect(monthsBetween(today, "2035-07-31")).toBe(11);
    expect(monthsBetween(today, "2036-06-30")).toBe(22);
    expect(monthsBetween(today, "2034-01-31")).toBe(-7);
    expect(monthsBetween(today, null)).toBeNull();
  });

  it("缺少 today（游戏日期未知）返回 null", () => {
    expect(monthsBetween(null, "2035-07-31")).toBeNull();
  });
});

describe("contractAdvice", () => {
  it("年轻高潜（合同 11 个月）→ 续", () => {
    const advice = contractAdvice(squad, { today, thresholds: t });
    const entry = advice.find((row) => row.uid === 102);
    expect(entry.tag).toBe("renew");
    expect(entry.monthsLeft).toBe(11);
  });

  it("33 岁、边缘（合同已过期）→ 放", () => {
    const advice = contractAdvice(squad, { today, thresholds: t });
    expect(advice.find((row) => row.uid === 103).tag).toBe("release");
  });

  it("合同充足的主力 → 不出现在建议中（hold 被过滤）", () => {
    const advice = contractAdvice(squad, { today, thresholds: t });
    expect(advice.some((row) => row.uid === 101)).toBe(false);
  });

  it("阈值可调：预警月数调到 3 则 102 不再续约", () => {
    const strict = mergedThresholds({ contractWarnMonths: 3 });
    const advice = contractAdvice(squad, { today, thresholds: strict });
    expect(advice.some((row) => row.uid === 102)).toBe(false);
  });

  it("34 岁边缘且身价可观（合同 10 个月）→ 卖", () => {
    const saleCandidate = {
      ...squad[0],
      uid: 201,
      age: 34,
      squadStatus: 5,
      transferValue: 2_000_000,
      contractExpires: "2035-06-30",
    };
    const advice = contractAdvice([...squad, saleCandidate], { today, thresholds: t });
    expect(advice.find((row) => row.uid === 201).tag).toBe("sell");
  });

  it("续约月数边界：恰好 12 个月可续，13 个月不出现", () => {
    const onLine = { ...squad[0], uid: 202, age: 28, squadStatus: 3, contractExpires: "2035-08-31" };
    const offLine = { ...squad[0], uid: 203, age: 28, squadStatus: 3, contractExpires: "2035-09-30" };
    const advice = contractAdvice([onLine, offLine], { today, thresholds: t });
    expect(advice.find((row) => row.uid === 202).tag).toBe("renew");
    expect(advice.some((row) => row.uid === 203)).toBe(false);
  });
});
```

- [x] **Step 2: 跑测试确认失败**

```bash
npx vitest run tests/rules/contracts.test.js
```

Expected: FAIL（模块不存在）。

- [x] **Step 3: 实现 `src/rules/contracts.js`**

```js
import { DEFAULTS } from "./thresholds.js";

// 合同状态码分组（上游 Standing 同口径）：关键/常规首发见上，边缘与新星分列。
const KEY_STATUS = new Set([1, 2, 3, 15]);
const FRINGE_STATUS = new Set([4, 5, 7, 9, 14, 16, 17, 20, 21, 22]);

// 标签：renew 续 / sell 卖 / release 放；hold 不出现在结果中。
// 判定顺序：放 → 卖 → 续。口径见 spec 卡 4。
export function contractAdvice(squad, { today, thresholds = DEFAULTS } = {}) {
  const squadBest = Math.max(...squad.map((player) => player.bestFit ?? 0), 1);
  return squad
    .map((player) => {
      const monthsLeft = monthsBetween(today, player.contractExpires);
      const youngHighPotential =
        player.age !== null &&
        player.age <= thresholds.wonderAge &&
        player.potentialAbility - player.currentAbility >= thresholds.wonderGap;
      const key = player.squadStatus != null
        ? KEY_STATUS.has(player.squadStatus)
        : (player.bestFit ?? 0) >= squadBest * 0.85;
      const fringe = player.squadStatus != null
        ? FRINGE_STATUS.has(player.squadStatus)
        : !key && !youngHighPotential;
      const valuable = (player.transferValue ?? 0) >= thresholds.valueMin;
      let tag = "hold";
      if (monthsLeft !== null && monthsLeft <= thresholds.contractReleaseMonths && fringe) {
        tag = "release";
      } else if (
        player.age !== null &&
        player.age >= thresholds.sellAge &&
        fringe &&
        valuable
      ) {
        tag = "sell";
      } else if (
        monthsLeft !== null &&
        monthsLeft >= 0 &&
        monthsLeft <= thresholds.contractWarnMonths &&
        (key || youngHighPotential)
      ) {
        tag = "renew";
      }
      return {
        uid: player.uid,
        name: player.name,
        tag,
        monthsLeft,
        age: player.age,
        bestFit: player.bestFit ?? null,
        value: player.transferValue,
      };
    })
    .filter((row) => row.tag !== "hold");
}

// 合同到期距 today 的整月数；today 或到期不明为 null。
export function monthsBetween(today, expires) {
  if (!today || !expires) return null;
  const [ty, tm, td] = today.split("-").map(Number);
  const [ey, em, ed] = expires.split("-").map(Number);
  let months = (ey - ty) * 12 + (em - tm);
  if (ed < td) months -= 1;
  return months;
}
```

**说明：** `squadStatus` 与 `bestFit` 由派生层合并提供（Task 8：`squadStatus` 来自 details 的 `contract.squadStatus`，`bestFit` = 该球员全部位置 fit 最大值）。无详情数据时按 bestFit 相对基准回退。

- [x] **Step 4: 跑测试确认通过**

```bash
npx vitest run
```

Expected: 全部 PASS。

- [x] **Step 5: 提交**

```bash
git add src/rules/contracts.js tests/rules/contracts.test.js
git commit -m "feat: add contract renewal and sale advice rules (card 4)"
```

---

## Task 5: 卡② 同位置人员评估

**Files:**
- Create: `src/rules/positions.js`
- Test: `tests/rules/positions.test.js`

**口径（spec 卡 2）：** 按位置组深度排序；字段：适配分、CA/PA、年龄、性格 8 项、隐藏 5 项、合同剩余、身价、周薪；支持按 适配/潜力/性格 切换排序；自动标签 留/卖/租（年轻且位置饱和 → 租）。

- [x] **Step 1: 写失败测试 `tests/rules/positions.test.js`**

```js
import { describe, expect, it } from "vitest";
import catalog from "../fixtures/catalog.json" with { type: "json" };
import players from "../fixtures/players.json" with { type: "json" };
import { calculateFits } from "../../src/rules/primitives.js";
import { mergedThresholds } from "../../src/rules/thresholds.js";
import { positionGroups } from "../../src/rules/positions.js";

const squad = calculateFits(players, catalog);
const t = mergedThresholds();

// 合成行：只带 positionTag / sortRows 所需字段（mc 单位置组）。
const mcRow = (overrides) => ({
  uid: 1,
  name: "x",
  age: 24,
  currentAbility: 120,
  potentialAbility: 130,
  transferValue: 0,
  positionRatings: { mc: 15 },
  fit: { mc: 50 },
  personality: null,
  ...overrides,
});

describe("positionGroups", () => {
  it("每个有人的位置一个组，组内按 fit 降序", () => {
    const groups = positionGroups(squad, { thresholds: t, sortBy: "fit" });
    const st = groups.find((group) => group.position === "st");
    expect(st.players.length).toBeGreaterThan(0);
    expect(st.players[0].uid).toBe(101);
    const mc = groups.find((group) => group.position === "mc");
    expect(mc.players.some((player) => player.uid === 102)).toBe(true);
  });

  it("年轻高潜且位置饱和（组内第 3+）→ 租", () => {
    const rows = [
      mcRow({ uid: 11, fit: { mc: 70 } }),
      mcRow({ uid: 12, fit: { mc: 60 } }),
      mcRow({ uid: 13, fit: { mc: 50 }, age: 20, currentAbility: 100, potentialAbility: 130 }),
    ];
    const mc = positionGroups(rows, { thresholds: t, sortBy: "fit" })[0];
    expect(mc.players.find((player) => player.uid === 13).tag).toBe("loan");
    expect(mc.players.find((player) => player.uid === 11).tag).toBe("keep");
  });

  it("组仅 2 人时年轻高潜不租", () => {
    const rows = [
      mcRow({ uid: 21, fit: { mc: 70 } }),
      mcRow({ uid: 22, fit: { mc: 60 }, age: 20, currentAbility: 100, potentialAbility: 130 }),
    ];
    const mc = positionGroups(rows, { thresholds: t, sortBy: "fit" })[0];
    expect(mc.players.find((player) => player.uid === 22).tag).toBe("keep");
  });

  it("边缘（组内第 3+）且身价可观 → 卖", () => {
    const rows = [
      mcRow({ uid: 31, fit: { mc: 70 } }),
      mcRow({ uid: 32, fit: { mc: 60 } }),
      mcRow({ uid: 33, fit: { mc: 50 }, age: 30, transferValue: 2_000_000 }),
    ];
    const mc = positionGroups(rows, { thresholds: t, sortBy: "fit" })[0];
    expect(mc.players.find((player) => player.uid === 33).tag).toBe("sell");
  });

  it("按潜力排序可用", () => {
    const rows = [
      mcRow({ uid: 41, fit: { mc: 70 }, potentialAbility: 120 }),
      mcRow({ uid: 42, fit: { mc: 60 }, potentialAbility: 150 }),
    ];
    const mc = positionGroups(rows, { thresholds: t, sortBy: "potential" })[0];
    expect(mc.players.map((player) => player.uid)).toEqual([42, 41]);
  });

  it("按性格排序：职业素养优先，缺失按 0", () => {
    const rows = [
      mcRow({ uid: 51, fit: { mc: 70 }, personality: { professionalism: 8 } }),
      mcRow({ uid: 52, fit: { mc: 60 }, personality: { professionalism: 15 } }),
      mcRow({ uid: 53, fit: { mc: 50 }, personality: null }),
    ];
    const mc = positionGroups(rows, { thresholds: t, sortBy: "personality" })[0];
    expect(mc.players.map((player) => player.uid)).toEqual([52, 51, 53]);
  });
});
```

- [x] **Step 2: 跑测试确认失败**

```bash
npx vitest run tests/rules/positions.test.js
```

Expected: FAIL（模块不存在）。

- [x] **Step 3: 实现 `src/rules/positions.js`**

```js
import { DEFAULTS } from "./thresholds.js";
import { positionDepth } from "./primitives.js";

// sortBy: fit 适配 / potential 潜力 / personality 性格（职业素养优先）。
export function positionGroups(squad, { thresholds = DEFAULTS, sortBy = "fit" } = {}) {
  const groups = [];
  for (const position of squad[0]?.fit ? Object.keys(squad[0].fit) : []) {
    const depth = positionDepth(squad, position, thresholds);
    if (depth.length === 0) continue;
    const rows = depth.map((player) => ({
      ...player,
      tag: positionTag(player, depth, thresholds),
    }));
    sortRows(rows, position, sortBy);
    groups.push({ position, players: rows });
  }
  return groups;
}

// 留/卖/租：年轻且位置饱和 → 租；边缘且身价可观 → 卖；其余留。
function positionTag(player, depth, thresholds) {
  const rank = depth.findIndex((row) => row.uid === player.uid);
  const saturated = depth.length >= 3;
  const young =
    player.age !== null &&
    player.age <= thresholds.wonderAge &&
    player.potentialAbility - player.currentAbility >= thresholds.wonderGap;
  if (young && saturated && rank >= 2) return "loan";
  const fringe = rank >= 2 && !young;
  const valuable = (player.transferValue ?? 0) >= thresholds.valueMin;
  if (fringe && valuable && player.age !== null && player.age >= thresholds.sellAge - 2) {
    return "sell";
  }
  return "keep";
}

function sortRows(rows, position, sortBy) {
  if (sortBy === "potential") {
    rows.sort((a, b) => b.potentialAbility - a.potentialAbility || b.fit[position] - a.fit[position]);
    return;
  }
  if (sortBy === "personality") {
    const professionalism = (row) => row.personality?.professionalism ?? 0;
    rows.sort((a, b) => professionalism(b) - professionalism(a) || b.fit[position] - a.fit[position]);
    return;
  }
  // fit：positionDepth 已按 fit 排好，无需重排。
}
```

**说明：** 性格 8 项来自详情数据（`PlayerDetails.personality`），派生层按 uid 合并到 `player.personality`；缺失时按 0 处理保持稳定排序。

- [x] **Step 4: 跑测试确认通过**

```bash
npx vitest run
```

Expected: 全部 PASS。

- [x] **Step 5: 提交**

```bash
git add src/rules/positions.js tests/rules/positions.test.js
git commit -m "feat: add position group depth ranking rules (card 2)"
```

---

## Task 6: 卡① 选人与轮换

**Files:**
- Create: `src/rules/selection.js`
- Test: `tests/rules/selection.test.js`

**口径（spec 卡 1 + 规则 40）：**
- 三轮分配：① 自然位/玩家锁定（该槽位置是球员最佳位置且评分 ≥ naturalRating）→ ② 次选位置（任意位置评分 ≥ naturalRating）→ ③ 全场兜底。
- 每槽 1 名首发 + 1–2 名替补；红警球员不得首发（无替补时标注）；黄警照常但标记。
- 轮换档 0–100：培养档对 年轻高潜 与 锐度偏低者 上场加权；主力体能保护始终优先（红警排除优先于任何加权）。
- 多位置球员被锁定后不参与其他位置分配。
- 赛程密集（未来 congestDays 天内 ≥congestMatches 场）→ 整体轮换建议标记。
- 对照卡：按槽位顺序输出 XI + 替补文本。

- [x] **Step 1: 写失败测试 `tests/rules/selection.test.js`**

```js
import { describe, expect, it } from "vitest";
import catalog from "../fixtures/catalog.json" with { type: "json" };
import players from "../fixtures/players.json" with { type: "json" };
import { calculateFits } from "../../src/rules/primitives.js";
import { mergedThresholds } from "../../src/rules/thresholds.js";
import { pickXI, lineupText } from "../../src/rules/selection.js";

const squad = calculateFits(players, catalog);
const t = mergedThresholds();
const slots = [
  { index: 0, position: "dc", side: null, player: null },
  { index: 1, position: "mc", side: null, player: null },
  { index: 2, position: "mc", side: null, player: null },
  { index: 3, position: "st", side: null, player: null },
];

// 合成行：只带 pickXI 所需字段（st 单位置）。
const stRow = (overrides) => ({
  uid: 900,
  name: "x",
  age: 24,
  currentAbility: 120,
  potentialAbility: 120,
  transferValue: 0,
  positionRatings: { st: 18 },
  fit: { st: 80 },
  member: {
    playsHere: true,
    loan: false,
    condition: 9000,
    matchSharpness: 8000,
    jadedness: 0,
    morale: 15,
    injuries: 0,
    bans: 0,
  },
  ...overrides,
});

describe("pickXI", () => {
  it("自然位优先：ST 槽给前锋甲", () => {
    const result = pickXI({ slots, squad, thresholds: t, locks: {}, rotation: 0 });
    const st = result.assignments.find((row) => row.slot.index === 3);
    expect(st.starter.uid).toBe(101);
  });

  it("红警球员不得首发：后卫丙（伤病）不进首发", () => {
    const result = pickXI({ slots, squad, thresholds: t, locks: {}, rotation: 0 });
    const dc = result.assignments.find((row) => row.slot.index === 0);
    expect(dc.starter?.uid).not.toBe(103);
  });

  it("红警排除优先于加权：健康球员优先于红警高 fit 球员", () => {
    const healthy = stRow({ uid: 911, fit: { st: 70 } });
    const redStar = stRow({ uid: 912, fit: { st: 95 }, member: { ...healthy.member, injuries: 1 } });
    const oneSlot = [{ index: 0, position: "st", side: null, player: null }];
    const result = pickXI({ slots: oneSlot, squad: [redStar, healthy], thresholds: t, rotation: 100 });
    expect(result.assignments[0].starter.uid).toBe(911);
  });

  it("次选位置轮：最佳位是 st、mc 评分 ≥15 的球员可填 mc 槽", () => {
    const versatile = stRow({ uid: 921, positionRatings: { st: 18, mc: 16 }, fit: { st: 80, mc: 60 } });
    const pureSt = stRow({ uid: 922, positionRatings: { st: 17 }, fit: { st: 70 } });
    const mcSlot = [{ index: 0, position: "mc", side: null, player: null }];
    const result = pickXI({ slots: mcSlot, squad: [versatile, pureSt], thresholds: t, rotation: 0 });
    expect(result.assignments[0].starter.uid).toBe(921);
  });

  it("兜底轮：位置评分低于 naturalRating 仍可按 fit 补位", () => {
    const squadLow = [stRow({ uid: 931, positionRatings: { st: 10 }, fit: { st: 50 } })];
    const oneSlot = [{ index: 0, position: "st", side: null, player: null }];
    const result = pickXI({ slots: oneSlot, squad: squadLow, thresholds: t, rotation: 0 });
    expect(result.assignments[0].starter.uid).toBe(931);
  });

  it("锁定生效：锁定 102 到 mc 后不进入其他槽", () => {
    const locks = { 102: "mc" };
    const result = pickXI({ slots, squad, thresholds: t, locks, rotation: 0 });
    const mcSlots = result.assignments.filter((row) => row.slot.position === "mc");
    expect(mcSlots.some((row) => row.starter?.uid === 102)).toBe(true);
    const usedTwice = result.assignments.filter((row) => row.starter?.uid === 102);
    expect(usedTwice.length).toBe(1);
  });

  it("轮换档加权：培养档让年轻高潜+低锐度球员上位", () => {
    const veteran = stRow({ uid: 901, fit: { st: 80 } });
    const prospect = stRow({
      uid: 902,
      age: 20,
      currentAbility: 100,
      potentialAbility: 130,
      fit: { st: 73 },
      member: { ...veteran.member, matchSharpness: 5000 },
    });
    const oneSlot = [{ index: 0, position: "st", side: null, player: null }];
    const zero = pickXI({ slots: oneSlot, squad: [veteran, prospect], thresholds: t, rotation: 0 });
    expect(zero.assignments[0].starter.uid).toBe(901);
    const full = pickXI({ slots: oneSlot, squad: [veteran, prospect], thresholds: t, rotation: 100 });
    expect(full.assignments[0].starter.uid).toBe(902);
    expect(full.assignments[0].warnings).toContain("sharp");
  });

  it("赛程密集标记", () => {
    const dense = pickXI({ slots, squad, thresholds: t, fixtureDays: 3 });
    expect(dense.congested).toBe(true);
    const calm = pickXI({ slots, squad, thresholds: t, fixtureDays: 2 });
    expect(calm.congested).toBe(false);
  });

  it("对照卡文本按槽位顺序且含替补", () => {
    const result = pickXI({ slots, squad, thresholds: t, locks: {}, rotation: 0 });
    const text = lineupText(result, squad);
    expect(text.split("\n").length).toBe(4);
    expect(text).toContain("前锋甲");
  });
});
```

- [x] **Step 2: 跑测试确认失败**

```bash
npx vitest run tests/rules/selection.test.js
```

Expected: FAIL（模块不存在）。

- [x] **Step 3: 实现 `src/rules/selection.js`**

```js
import { DEFAULTS } from "./thresholds.js";
import { availability } from "./primitives.js";

// slots: tactics[0].slots（含 position/side）；locks: {uid: position}；rotation: 0–100。
// 返回 assignments: [{slot, starter, backups: [..], warnings: []}] 与整队提示。
export function pickXI({ slots, squad, thresholds = DEFAULTS, locks = {}, rotation = DEFAULTS.rotation, fixtureDays = null }) {
  const byUid = new Map(squad.map((player) => [player.uid, player]));
  const state = new Map(
    squad.map((player) => [player.uid, availability(player.member, thresholds)]),
  );
  const used = new Set();
  const lockedTo = (uid) => locks[uid] ?? null;
  const fitAt = (player, position) => player.fit?.[position] ?? null;
  const score = (player, position) => {
    const fit = fitAt(player, position);
    if (fit === null) return -Infinity;
    return fit + rotationBonus(player, thresholds, rotation);
  };
  const rank = (position) =>
    squad
      .filter((player) => !state.get(player.uid).red)
      .filter((player) => fitAt(player, position) !== null)
      .sort((a, b) => score(b, position) - score(a, position));

  const assignments = slots.map((slot) => ({ slot, starter: null, backups: [], warnings: [] }));

  // 第零轮：玩家锁定优先落位（锁定即使红警也生效——玩家显式决定，不被自动规则覆盖）。
  for (const [rawUid, position] of Object.entries(locks)) {
    const uid = Number(rawUid);
    const player = byUid.get(uid);
    if (!player) continue;
    const row = assignments.find(
      (entry) => entry.slot.position === position && entry.starter === null,
    );
    if (row) {
      row.starter = player;
      used.add(uid);
    }
  }
  // 第一轮：自然位（该槽位置是球员最佳位置之一且评分 ≥ naturalRating），未锁定他处。
  assign(assignments, used, (player, slot) => {
    const rating = player.positionRatings?.[slot.position] ?? 0;
    const best = Math.max(...Object.values(player.positionRatings ?? {}));
    return rating >= thresholds.naturalRating && rating >= best && lockedTo(player.uid) === null;
  }, rank);
  // 第二轮：次选位置（评分 ≥ naturalRating），未锁定他处。
  assign(assignments, used, (player, slot) => {
    const rating = player.positionRatings?.[slot.position] ?? 0;
    return rating >= thresholds.naturalRating && lockedTo(player.uid) === null;
  }, rank, true);
  // 第三轮：兜底（任意未锁定且未用球员，按该槽 fit 排序）。
  assign(assignments, used, (player) => lockedTo(player.uid) === null, rank, true);

  // 替补：每槽深度里未首发的下一个（含黄警，1–2 人）。
  for (const row of assignments) {
    if (row.starter === null) continue;
    const avail = state.get(row.starter.uid);
    if (avail.yellow) row.warnings.push("sharp");
    row.backups = rank(row.slot.position)
      .filter((player) => !used.has(player.uid))
      .slice(0, 2);
  }
  const congested = fixtureDays !== null && fixtureDays >= thresholds.congestMatches;
  return { assignments, congested };
}

function rotationBonus(player, thresholds, rotation) {
  const t = rotation / 100;
  if (t <= 0) return 0;
  let bonus = 0;
  const youngHighPotential =
    player.age !== null && player.age <= thresholds.wonderAge &&
    player.potentialAbility - player.currentAbility >= thresholds.wonderGap;
  if (youngHighPotential) bonus += 8 * t;
  if (player.member.matchSharpness / 100 < thresholds.sharpWarn) bonus += 6 * t;
  return Math.min(8, bonus);
}

function assign(rows, used, eligible, rank, skipFilled = false) {
  for (const row of rows) {
    if (skipFilled && row.starter !== null) continue;
    row.starter ??= rank(row.slot.position).find((player) => !used.has(player.uid) && eligible(player, row.slot)) ?? null;
    if (row.starter) used.add(row.starter.uid);
  }
}

// 对照卡：槽位顺序 位置 首发（替补：X、Y）。
export function lineupText(result, squad) {
  const byUid = new Map(squad.map((player) => [player.uid, player]));
  return result.assignments
    .map((row) => {
      const starter = row.starter ? byUid.get(row.starter.uid)?.name ?? "?" : "空缺";
      const backups = row.backups.map((player) => player.name).join("、");
      return `${row.slot.position.toUpperCase()} ${starter}${backups ? `（替补：${backups}）` : ""}`;
    })
    .join("\n");
}
```

**说明：** `assign` 的三轮职责边界在质量审查时允许微调（保证：红警不首发、锁定不重复、槽位填满优先自然位）；测试断言为行为契约，实现细节可优化。

- [x] **Step 4: 跑测试确认通过**

```bash
npx vitest run
```

Expected: 全部 PASS。

- [x] **Step 5: 提交**

```bash
git add src/rules/selection.js tests/rules/selection.test.js
git commit -m "feat: add starting XI selection and rotation rules (card 1)"
```

---

## Task 7: 卡③ 转会目标（后端 scout 命令 + 短板判定）

**Files:**
- Modify: `src-tauri/src/game.rs`（Game 增 `clubs: ClubIndex`、`human_clubs: Vec<u32>`）
- Modify: `src-tauri/src/snapshot.rs`（`scout_position` 命令 + `read_scout`）
- Modify: `src-tauri/src/lib.rs`（注册）
- Create: `src/rules/transfers.js`
- Test: `tests/rules/transfers.test.js`

**契约：** `scout_position(request)` → `Scouted`（上游序列化：suggestions/squad/transferBudget/wageRoom/examined/candidates/eligible）。`request` 为上游 `ScoutRequest`（camelCase，全字段可选默认）：`{ position, inPossession?, outOfPossession?, purpose, minAge?, maxAge?, maxFee?, minProbability?, noFreeAgents, order, limit }`。买入方预算取当前财政（transferBudget + wageBudget）。

- [x] **Step 1: `src-tauri/src/game.rs` 改造**

`SnapshotError` 增加 `rejected` 构造（请求 / 游戏状态类错误，保留会话不重建），并把 kind 注释更新为四种：

```rust
/// 结构化错误：前端据 kind 进入等待态（"noGame" 游戏未运行 / "noSave" 未读档或不支持 /
/// "failed" 读取失败（丢弃会话）/ "rejected" 请求或游戏状态不满足（保留会话））。
```

```rust
    pub fn rejected(message: impl ToString) -> Self {
        Self {
            kind: "rejected",
            message: message.to_string(),
        }
    }
```

`use` 增补 `ClubIndex` 已存在；`Game` 增加两个字段：

```rust
pub struct Game {
    pub session: Session,
    pub players: PlayerIndex,
    pub club: ClubSummary,
    pub clubs: ClubIndex,
    pub human_clubs: Vec<u32>,
    loads: Option<u64>,
    pub fixtures: Option<(FmDate, Option<Fixtures>)>,
}
```

`connect()` 中相应保存（现有 `humans` 变量已过滤出人类主教练俱乐部 uid，保留全列表）：

```rust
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
            session,
            players,
            club,
            clubs,
            human_clubs,
            loads,
            fixtures: None,
        })
```

- [x] **Step 2: `src-tauri/src/snapshot.rs` 追加 scout 命令**

顶部 `use` 增补：

```rust
use fmlibre_core::{ScoutError, ScoutRequest, Scouted};
```

追加：

```rust
fn read_scout(game: &mut Game, request: &ScoutRequest) -> Result<Scouted, SnapshotError> {
    let buyer = {
        let details = game.session.club_details(&game.club).map_err(SnapshotError::failed)?;
        let finances = details.and_then(|details| details.finances);
        Buyer {
            club: &game.club,
            transfer_budget: finances.as_ref().map(|f| i64::from(f.transfer_budget)),
            wage_budget: finances.as_ref().map(|f| i64::from(f.wage_budget)),
        }
    };
    game.session
        .scout(request, &buyer, &game.players, &game.clubs, &game.human_clubs)
        .map_err(|err| match err {
            // Memory 类错误说明会话可能已失效，丢会话下次重建；其余（无战术 / 请求校验）
            // 是逻辑错误，重建也无效，保留会话。
            ScoutError::Memory(_) => SnapshotError::failed(err.to_string()),
            _ => SnapshotError::rejected(err.to_string()),
        })
}

#[tauri::command]
pub async fn scout_position(
    state: State<'_, AppState>,
    request: ScoutRequest,
) -> Result<Scouted, SnapshotError> {
    let state = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || with_game(&state, |game| read_scout(game, &request)))
        .await
        .map_err(SnapshotError::failed)?
}
```

- [x] **Step 3: `src-tauri/src/lib.rs` 注册 `snapshot::scout_position`**

- [x] **Step 4: 验证编译 + 真机验证**

```bash
cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings
```

WebView 控制台：

```js
await window.__TAURI__.core.invoke("scout_position", { request: { position: "st", purpose: "firstTeam", limit: 5 } })
// suggestions.length ≤ 5；每人有 fit/probability/fee/wage/score；examined > 50000
```

- [x] **Step 5: 写失败测试 `tests/rules/transfers.test.js`**

```js
import { describe, expect, it } from "vitest";
import catalog from "../fixtures/catalog.json" with { type: "json" };
import players from "../fixtures/players.json" with { type: "json" };
import { calculateFits } from "../../src/rules/primitives.js";
import { mergedThresholds } from "../../src/rules/thresholds.js";
import { findShortfalls } from "../../src/rules/transfers.js";

const squad = calculateFits(players, catalog);
const t = mergedThresholds();

describe("findShortfalls", () => {
  it("人数不足（可打者 < 2）→ 数量缺口", () => {
    const shortfalls = findShortfalls({ squad, thresholds: t });
    const st = shortfalls.find((row) => row.position === "st");
    expect(st.reasons).toContain("count"); // 仅 1 人可打 ST
  });

  it("0 人可打位置仍报数量缺口（best 为空）", () => {
    const noDc = squad.filter((player) => player.uid !== 103);
    const rows = findShortfalls({ squad: noDc, thresholds: t });
    const dc = rows.find((row) => row.position === "dc");
    expect(dc.reasons).toEqual(["count"]);
    expect(dc.best).toBeNull();
    expect(dc.count).toBe(0);
  });

  it("年龄结构（最佳者 ≥ sellAge 且无年轻高潜替补）→ 年龄缺口", () => {
    const shortfalls = findShortfalls({ squad, thresholds: t });
    const dc = shortfalls.find((row) => row.position === "dc");
    // dc 仅 103（33 岁，后腰组无年轻人）→ 同时命中 count 与 age；quality 视基准而定，不锁全量。
    expect(dc.reasons).toEqual(expect.arrayContaining(["count", "age"]));
    expect(dc.best.age).toBe(33);
  });

  it("最佳 fit 低于阵容基准 → 质量缺口", () => {
    // 合成：st 最佳拉高到 100、mc 最佳 80、dc 最佳压到 0 → 中位 80，dc 缺口 80 > qualityGap。
    const weak = squad.map((player) => {
      if (player.uid === 101) return { ...player, fit: { ...player.fit, st: 100 } };
      if (player.uid === 102) return { ...player, fit: { ...player.fit, mc: 80 } };
      if (player.uid === 103) return { ...player, fit: { ...player.fit, dc: 0 } };
      return player;
    });
    const rows = findShortfalls({ squad: weak, thresholds: t });
    const dc = rows.find((row) => row.position === "dc");
    expect(dc.reasons).toContain("quality");
  });
});
```

- [x] **Step 6: 跑测试确认失败 → 实现 `src/rules/transfers.js`**

```js
import { DEFAULTS } from "./thresholds.js";
import { positionDepth } from "./primitives.js";

// 短板三类：count 数量（可打人数 < depthCount，含 0 人位置）/ quality 质量（最佳 fit 低于阵容基准
// qualityGap；基准 = 各位置最佳 fit 排序后的上中位）/ age 年龄结构（最佳者 ≥ sellAge 且无年轻高潜
// 替补：age ≤ prospectAge 且 PA−CA ≥ wonderGap）。
export function findShortfalls({ squad, thresholds = DEFAULTS } = {}) {
  const positions = squad[0]?.fit ? Object.keys(squad[0].fit) : [];
  const benchmarks = positions
    .map((position) => positionDepth(squad, position, thresholds)[0]?.fit[position] ?? null)
    .filter((value) => value !== null)
    .sort((a, b) => a - b);
  const median = benchmarks.length > 0 ? benchmarks[Math.floor(benchmarks.length / 2)] : 0;
  const shortfalls = [];
  for (const position of positions) {
    const depth = positionDepth(squad, position, thresholds);
    const reasons = [];
    if (depth.length < thresholds.depthCount) reasons.push("count");
    const best = depth[0];
    if (best && median - best.fit[position] > thresholds.qualityGap) reasons.push("quality");
    if (best) {
      const youngBackup = depth.some(
        (player) =>
          player.uid !== best.uid &&
          player.age !== null &&
          player.age <= thresholds.prospectAge &&
          player.potentialAbility - player.currentAbility >= thresholds.wonderGap,
      );
      if (best.age !== null && best.age >= thresholds.sellAge && !youngBackup) reasons.push("age");
    }
    if (reasons.length > 0) {
      shortfalls.push({
        position,
        reasons,
        best: best ? { uid: best.uid, name: best.name, fit: best.fit[position], age: best.age } : null,
        count: depth.length,
      });
    }
  }
  return shortfalls;
}
```

- [x] **Step 7: 跑测试确认通过**

```bash
npx vitest run
```

Expected: 全部 PASS。

- [x] **Step 8: 提交**

```bash
git add src-tauri/src/game.rs src-tauri/src/snapshot.rs src-tauri/src/lib.rs src/rules/transfers.js tests/rules/transfers.test.js
git commit -m "feat: add scout_position command and transfer shortfall rules (card 3)"
```

---

## Task 8: 四卡 UI 上线 + 离线 fixture 模式

**Files:**
- Create: `src/catalog.js`
- Create: `src/cards.js`
- Create: `src/settings.js`（本任务先落 `loadSettings` / `saveSettings`；设置面板在 Task 9 扩展）
- Create: `src/fixtures/offline.json`（离线样例：复用 Task 2 的三名球员，构造四命令返回形态）
- Modify: `src/api.js`（加 `scout`）
- Modify: `src/main.js`（接线：派生数据 + 四卡 + 扫描 + 离线模式）
- Modify: `src/shell.js`（`__TAURI__` 缺失时窗口操作守卫，供浏览器直接打开 fixture 预览）
- Modify: `src/styles.css`（卡片样式）

**UI 约定（用户偏好）：** 无解释性句子；卡片标题保留四卡名；数据行 + 标签；卡片内操作按钮贴右下角、纯图标。

- [x] **Step 1: `src/catalog.js`**

```js
import { api } from "./api.js";

let cached = null;

export async function loadCatalog() {
  if (cached) return cached;
  const result = await api.catalog();
  if (!result.ok) throw new Error(result.message);
  cached = result.data;
  return cached;
}
```

- [x] **Step 2: `src/cards.js` 渲染实现**

```js
import { availability } from "./rules/primitives.js";
import { contractAdvice } from "./rules/contracts.js";
import { positionGroups } from "./rules/positions.js";
import { pickXI, lineupText } from "./rules/selection.js";
import { findShortfalls } from "./rules/transfers.js";
import { mergedThresholds } from "./rules/thresholds.js";

const TAG_TEXT = { renew: "续", sell: "卖", release: "放", keep: "留", loan: "租" };
const PERSONALITY_TEXT = {
  adaptability: "适应",
  ambition: "雄心",
  loyalty: "忠诚",
  pressure: "抗压",
  professionalism: "职业",
  sportsmanship: "体育",
  temperament: "情绪",
  controversy: "争议",
};
const HIDDEN_TEXT = {
  consistency: "稳定",
  dirtiness: "肮脏",
  important_matches: "大赛",
  injury_proneness: "伤倾",
  versatility: "多面",
};
const SORT_OPTIONS = [
  { key: "fit", label: "适配" },
  { key: "potential", label: "潜力" },
  { key: "personality", label: "性格" },
];

// 卡② 展开行与卡① 滑块拖动：轮询全量重绘时保持交互状态。
const expandedRows = new Set();
let draggingSlider = false;

// state 由 main.js 派生：{ today, squad, tactics, finances, fixtures, fixtureDays,
// detailsByUid, fits, redCount, catalog, scoutResults, scanError }。
export function renderCards(root, state, settings, handlers) {
  if (!state?.fits || state.fits.length === 0) return;
  const thresholds = mergedThresholds(settings);
  renderSelection(root, state, thresholds, settings, handlers);
  renderPositions(root, state, thresholds, settings, handlers);
  renderTransfers(root, state, thresholds, settings, handlers);
  renderContracts(root, state.fits, thresholds, state.today);
}

function renderSelection(root, state, thresholds, settings, handlers) {
  const body = root.querySelector("#card-selection .body");
  if (draggingSlider) return;
  const tactics = state.tactics?.tactics ?? [];
  if (tactics.length === 0) {
    body.innerHTML = `<p class="pending">无战术</p>`;
    return;
  }
  const rotation = settings.rotation ?? thresholds.rotation;
  const result = pickXI({
    slots: tactics[0].slots,
    squad: state.fits,
    thresholds,
    locks: settings.locks ?? {},
    rotation,
    fixtureDays: state.fixtureDays,
  });
  const byUid = new Map(state.fits.map((player) => [player.uid, player]));
  const rows = result.assignments.map((row) => {
    const position = row.slot.position ? row.slot.position.toUpperCase() : "—";
    let starter = `<span class="warn">空缺</span>`;
    let lock = "";
    if (row.starter) {
      const player = byUid.get(row.starter.uid);
      starter = `${row.starter.name}${yellowMark(player, thresholds)}`;
      const locked = settings.locks?.[row.starter.uid] === row.slot.position;
      lock = `<button class="mini-lock${locked ? " active" : ""}" data-uid="${row.starter.uid}" data-position="${row.slot.position ?? ""}" title="锁定">锁</button>`;
    }
    const backups = row.backups.map((player) => player.name).join("、") || "—";
    return `<tr><td>${position}</td><td>${starter}</td><td class="dim">${backups}</td><td>${lock}</td></tr>`;
  });
  body.innerHTML = `
    <div class="rotation">
      <input type="range" id="rotation" min="0" max="100" step="5" value="${rotation}">
      <span id="rotation-label">${rotation}</span>
    </div>
    ${result.congested ? `<p class="warn">赛程密集</p>` : ""}
    <table>${rows.join("")}</table>
    <button class="copy" id="copy-lineup" title="复制对照卡">⧉</button>
  `;
  const slider = body.querySelector("#rotation");
  slider.addEventListener("pointerdown", () => {
    draggingSlider = true;
    window.addEventListener(
      "pointerup",
      () => {
        draggingSlider = false;
      },
      { once: true },
    );
  });
  slider.addEventListener("input", () => {
    body.querySelector("#rotation-label").textContent = slider.value;
  });
  slider.addEventListener("change", () => {
    settings.rotation = Number(slider.value);
    handlers.onSettingsChange();
  });
  body.querySelector("#copy-lineup").addEventListener("click", () => {
    navigator.clipboard.writeText(lineupText(result, state.fits)).catch(() => {});
  });
  body.querySelectorAll(".mini-lock").forEach((button) => {
    button.addEventListener("click", () => {
      const uid = Number(button.dataset.uid);
      const position = button.dataset.position;
      settings.locks = settings.locks ?? {};
      if (settings.locks[uid] === position) delete settings.locks[uid];
      else settings.locks[uid] = position;
      handlers.onSettingsChange();
    });
  });
}

function yellowMark(player, thresholds) {
  if (!player?.member) return "";
  return availability(player.member, thresholds).yellow ? `<span class="warn">锐</span>` : "";
}

function renderPositions(root, state, thresholds, settings, handlers) {
  const body = root.querySelector("#card-positions .body");
  const sortBy = settings.positionSort ?? "fit";
  const groups = positionGroups(state.fits, { thresholds, sortBy });
  const active = settings.positionGroup ?? groups[0]?.position;
  const group = groups.find((row) => row.position === active) ?? groups[0];
  if (!group) {
    body.innerHTML = `<p class="pending">无数据</p>`;
    return;
  }
  const groupChips = groups
    .map(
      (row) =>
        `<button class="chip${row.position === group.position ? " active" : ""}" data-group="${row.position}">${row.position.toUpperCase()}</button>`,
    )
    .join("");
  const sortChips = SORT_OPTIONS.map(
    (option) =>
      `<button class="chip${sortBy === option.key ? " active" : ""}" data-sort="${option.key}">${option.label}</button>`,
  ).join("");
  const personalityKeys = state.catalog.personality;
  const hiddenKeys = state.catalog.attributeGroups.find(([name]) => name === "hidden")?.[1] ?? [];
  const rows = group.players.map((player) => {
    const tag = `<span class="tag tag-${player.tag}">${TAG_TEXT[player.tag] ?? "—"}</span>`;
    const main = `<tr class="player" data-uid="${player.uid}"><td>${player.name}</td><td>${player.fit[group.position] ?? "—"}</td><td>${player.currentAbility}/${player.potentialAbility}</td><td>${player.age ?? "—"}</td><td>${player.personality?.professionalism ?? "—"}</td><td>${player.contractExpires ?? "—"}</td><td>${formatValue(player.transferValue)}</td><td>${tag}</td></tr>`;
    const personality = personalityKeys
      .map((key) => `${PERSONALITY_TEXT[key] ?? key} ${player.personality?.[key] ?? "—"}`)
      .join(" · ");
    const hidden = hiddenKeys
      .map((key) => `${HIDDEN_TEXT[key] ?? key} ${player.hidden?.[key] ?? "—"}`)
      .join(" · ");
    const wage =
      player.wage !== null && player.wage !== undefined ? `周薪 ${formatValue(player.wage)}` : "周薪 —";
    const detail = `<tr class="detail" data-detail="${player.uid}"${expandedRows.has(player.uid) ? "" : " hidden"}><td colspan="8"><div>${personality}</div><div>${hidden}</div><div>${wage}</div></td></tr>`;
    return main + detail;
  });
  body.innerHTML = `
    <div class="chips">${groupChips}</div>
    <div class="chips">${sortChips}</div>
    <table>${rows.join("")}</table>
  `;
  body.querySelectorAll("[data-group]").forEach((chip) => {
    chip.addEventListener("click", () => {
      settings.positionGroup = chip.dataset.group;
      handlers.onSettingsChange();
    });
  });
  body.querySelectorAll("[data-sort]").forEach((chip) => {
    chip.addEventListener("click", () => {
      settings.positionSort = chip.dataset.sort;
      handlers.onSettingsChange();
    });
  });
  body.querySelectorAll("tr.player").forEach((row) => {
    row.addEventListener("click", () => {
      const detail = body.querySelector(`[data-detail="${row.dataset.uid}"]`);
      if (!detail) return;
      const uid = Number(row.dataset.uid);
      if (expandedRows.has(uid)) expandedRows.delete(uid);
      else expandedRows.add(uid);
      detail.hidden = !expandedRows.has(uid);
    });
  });
}

function renderTransfers(root, state, thresholds, settings, handlers) {
  const body = root.querySelector("#card-transfers .body");
  const excluded = new Set(settings.excludePositions ?? []);
  const shortfalls = findShortfalls({ squad: state.fits, thresholds }).filter(
    (row) => !excluded.has(row.position),
  );
  if (shortfalls.length === 0) {
    body.innerHTML = `<p class="pending">无短板</p>`;
    return;
  }
  const results = state.scoutResults ?? {};
  const rows = shortfalls.map(
    (row) =>
      `<tr><td>${row.position.toUpperCase()}</td><td>${row.reasons.map(reasonText).join(" ")}</td><td>${row.best?.name ?? "—"}</td><td>${row.best?.fit ?? "—"}</td></tr>`,
  );
  const groups = shortfalls
    .filter((row) => results[row.position])
    .map((row) => {
      const result = results[row.position];
      return `<h3>${row.position.toUpperCase()}</h3>${suggestionTable("即战力", result.first)}${suggestionTable("潜力股", result.future)}`;
    })
    .join("");
  body.innerHTML = `
    <table>${rows.join("")}</table>
    ${state.scanError ? `<p class="warn">${state.scanError}</p>` : ""}
    ${groups}
    <button class="copy" id="scan-transfers" title="扫描"${state.scanning ? " disabled" : ""}>⟳</button>
  `;
  body.querySelector("#scan-transfers").addEventListener("click", () => {
    handlers.onScan(shortfalls);
  });
}

function suggestionTable(label, scouted) {
  const suggestions = scouted?.suggestions ?? [];
  if (suggestions.length === 0) return `<p class="pending">${label} 无</p>`;
  const rows = suggestions.map(
    (row) =>
      `<tr><td>${row.player.name}</td><td>${row.player.age ?? "—"}</td><td>${row.fit}</td><td>${row.probability}</td><td>${formatValue(row.fee)}</td><td>${formatValue(row.wage)}</td></tr>`,
  );
  return `<p class="dim">${label}</p><table>${rows.join("")}</table>`;
}

function renderContracts(root, fits, thresholds, today) {
  const body = root.querySelector("#card-contracts .body");
  if (!today) {
    body.innerHTML = `<p class="pending">无日期</p>`;
    return;
  }
  const advice = contractAdvice(fits, { today, thresholds });
  if (advice.length === 0) {
    body.innerHTML = `<p class="pending">无操作</p>`;
    return;
  }
  const rows = advice.map(
    (row) =>
      `<tr><td>${row.name}</td><td>${row.age ?? "—"}</td><td>${row.monthsLeft ?? "—"}</td><td>${formatValue(row.value)}</td><td class="tag tag-${row.tag}">${TAG_TEXT[row.tag]}</td></tr>`,
  );
  body.innerHTML = `<table>${rows.join("")}</table>`;
}

function reasonText(reason) {
  return { count: "人少", quality: "质弱", age: "老化" }[reason] ?? reason;
}

function formatValue(value) {
  if (value === null || value === undefined) return "—";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${Math.round(value / 1_000)}K`;
  return String(value);
}
```

**说明：** 卡② 主行展示 适配/CA-PA/年龄/职业素养/合同/身价/标签；点击行展开 性格 8 项、隐藏 5 项与周薪。位置组与排序（适配/潜力/性格）chips 状态持久化在 settings。卡① 每槽「锁」按钮把首发锁定到该槽位置（锁定后该球员不参与其他槽分配，红警也不再排除——玩家显式决定）。扫描结果按短板位置分组展示「即战力 / 潜力股」，含适配/概率/费用/工资。

- [x] **Step 3: `src/main.js` 接线（完整）**

新增 import 与四卡容器；完整文件如下（保留原有壳层 / 桥接逻辑；`settings.js` 在本任务 Step 4 创建，本步骤先落 main.js，构建验证放在 Step 8）：

```js
import { api } from "./api.js";
import { Poller } from "./poll.js";
import { Shell } from "./shell.js";
import { loadCatalog } from "./catalog.js";
import { availability, calculateFits } from "./rules/primitives.js";
import { mergedThresholds } from "./rules/thresholds.js";
import { renderCards } from "./cards.js";
import { loadSettings, saveSettings } from "./settings.js";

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
    <article class="card" id="card-selection"><h2>选人与轮换</h2><div class="body"><p class="pending">等待游戏</p></div></article>
    <article class="card" id="card-positions"><h2>同位置人员评估</h2><div class="body"><p class="pending">等待游戏</p></div></article>
    <article class="card" id="card-transfers"><h2>转会目标清单</h2><div class="body"><p class="pending">等待游戏</p></div></article>
    <article class="card" id="card-contracts"><h2>卖人与续约建议</h2><div class="body"><p class="pending">等待游戏</p></div></article>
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
const cardsRoot = document.querySelector(".cards");

const STATUS_TEXT = {
  waiting: "等待游戏",
  noGame: "游戏未运行",
  noSave: "等待读档",
  failed: "读取失败",
};

const poller = new Poller();
let catalog = null;
let settings = loadSettings();
let derived = null;
let lastStatus = "waiting";
let scoutResults = {};
let scanError = "";
let scanning = false;

const handlers = {
  onSettingsChange() {
    saveSettings(settings);
    renderAll();
  },
  onScan: scanTransfers,
};

function renderAll() {
  if (!derived) return;
  renderCards(cardsRoot, { ...derived, scoutResults, scanError, scanning }, settings, handlers);
  updateStatus();
}

function updateStatus() {
  if (derived) {
    const squad = derived.squad;
    const version = squad.knownBuild ? "" : " · 未验证版本";
    const red = derived.redCount > 0 ? ` · 红警 ${derived.redCount}` : "";
    statusEl.textContent = `${squad.club.name} · ${derived.today ?? "未知日期"} · ${squad.squad.length} 人${version}${red}`;
    dot.dataset.level = "ok";
    return;
  }
  if (lastStatus === "ready") {
    statusEl.textContent = "加载规则";
    dot.dataset.level = "idle";
    return;
  }
  statusEl.textContent = STATUS_TEXT[lastStatus] ?? "读取失败";
  dot.dataset.level = lastStatus === "waiting" ? "idle" : "error";
}

function unwrap(settled) {
  return settled?.status === "fulfilled" && settled.value?.ok ? settled.value.data : null;
}

function deriveState(state) {
  if (state.status !== "ready" || !state.squad || !catalog) return null;
  const squad = state.squad;
  const mid = state.mid ?? {};
  const details = unwrap(mid.details);
  const detailsByUid = {};
  for (const detail of details?.players ?? []) detailsByUid[detail.uid] = detail;
  const thresholds = mergedThresholds(settings);
  const fits = calculateFits(squad.squad, catalog).map((player) => {
    const detail = detailsByUid[player.uid];
    return {
      ...player,
      squadStatus: detail?.contract?.squadStatus ?? null,
      personality: detail?.personality ?? null,
      wage: detail?.contract?.wage ?? null,
      hidden: detail?.attributes
        ? Object.fromEntries(
            (catalog.attributeGroups.find(([name]) => name === "hidden")?.[1] ?? []).map(
              (key) => [key, detail.attributes[key]?.value ?? null],
            ),
          )
        : null,
      bestFit: Math.max(...Object.values(player.fit).filter((value) => value !== null), 0),
    };
  });
  const today = squad.gameDate ?? null;
  const fixtures = unwrap(mid.fixtures);
  const fixtureDays =
    today && fixtures?.available
      ? fixtures.days.filter((date) => {
          const diff =
            (Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000;
          return diff >= 0 && diff <= thresholds.congestDays;
        }).length
      : 0;
  const redCount = fits.filter((player) => availability(player.member, thresholds).red).length;
  return {
    ready: true,
    today,
    squad,
    tactics: unwrap(mid.tactics),
    finances: unwrap(mid.finances),
    fixtures,
    fixtureDays,
    detailsByUid,
    fits,
    redCount,
    catalog,
  };
}

const HEAVY_TTL_MS = 10 * 60 * 1000;
const scoutCache = new Map();

async function scanTransfers(shortfalls) {
  if (!derived || scanning) return;
  scanning = true;
  scanError = "";
  renderAll();
  const thresholds = mergedThresholds(settings);
  const budget = derived.finances?.finances?.transferBudget ?? null;
  const maxFee = budget !== null ? Math.floor(budget * thresholds.budgetShare) : undefined;
  const cacheKey = (position, purpose) => `${derived.today}|${position}|${purpose}|${maxFee ?? ""}`;
  const load = async (position, purpose, extra = {}) => {
    const key = cacheKey(position, purpose);
    const hit = scoutCache.get(key);
    if (hit && Date.now() - hit.at < HEAVY_TTL_MS) return hit.data;
    const result = await api.scout({ position, purpose, limit: 10, ...extra });
    if (!result.ok) throw new Error(result.message);
    scoutCache.set(key, { at: Date.now(), data: result.data });
    return result.data;
  };
  try {
    const results = {};
    await Promise.all(
      shortfalls.map(async (row) => {
        const [first, future] = await Promise.all([
          load(row.position, "firstTeam"),
          load(row.position, "future", maxFee !== undefined ? { maxFee } : {}),
        ]);
        results[row.position] = { first, future };
      }),
    );
    scoutResults = results;
  } catch (error) {
    scanError = String(error?.message ?? error);
  }
  scanning = false;
  renderAll();
}

poller.on((state) => {
  lastStatus = state.status;
  derived = deriveState(state);
  updateStatus();
  renderAll();
});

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

async function ensureCatalog() {
  while (!catalog) {
    try {
      catalog = await loadCatalog();
    } catch (error) {
      console.error(error);
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
  }
}

async function initFixtureMode(data) {
  lastStatus = "ready";
  derived = deriveState({
    status: "ready",
    message: "",
    squad: data.squad,
    mid: {
      tactics: { status: "fulfilled", value: { ok: true, data: data.tactics } },
      finances: { status: "fulfilled", value: { ok: true, data: data.finances } },
      fixtures: { status: "fulfilled", value: { ok: true, data: data.fixtures } },
      details: { status: "fulfilled", value: { ok: true, data: data.details } },
    },
  });
  updateStatus();
  renderAll();
}

// fixture 模式自包含（catalog 内嵌 offline.json），不依赖 Tauri；也用于浏览器直接打开 dev URL 预览。
// 注意：动态 import JSON 不能带 { with: { type: "json" } }——Vite dev 返回 text/javascript，
// 浏览器按 JSON module 校验会拒绝；Vite 会自行把 JSON 编译为 JS 模块。
async function boot() {
  if (new URLSearchParams(location.search).has("fixture")) {
    const data = (await import("./fixtures/offline.json")).default;
    catalog = data.catalog;
    await initFixtureMode(data);
    return;
  }
  await ensureCatalog();
  poller.start();
}
boot().catch((error) => console.error(error));
```

- [x] **Step 4: `src/settings.js`（本任务仅持久化，面板 Task 9 扩展）与 `src/api.js` 增加 scout**

```js
// src/settings.js
const KEY = "fm27.settings";

export function loadSettings() {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null") ?? {};
  } catch {
    return {};
  }
}

export function saveSettings(settings) {
  localStorage.setItem(KEY, JSON.stringify(settings));
}
```

```js
// src/api.js（第 1 行替换 + 对象内新增一行）
// 浏览器直接打开 dev URL（?fixture 预览）时无 __TAURI__：调用一律失败，而不是模块加载崩溃。
const invoke = window.__TAURI__?.core?.invoke ?? (() => Promise.reject(new Error("Tauri 未注入")));
```

```js
// src/api.js（对象内新增一行）
  scout: (request) => call("scout_position", { request }),
```

- [x] **Step 4b: `src/shell.js` 非 Tauri 守卫**

`main.js` 模块顶层 `new Shell()` 会立即访问 `window.__TAURI__.window`；浏览器直接打开 dev URL（fixture 预览）时 `__TAURI__` 缺失会让整个 main.js 崩溃。五处守卫：

```js
// 构造函数
this.win = window.__TAURI__?.window?.getCurrentWindow() ?? null;

// init() 开头
if (!this.win) return this.stored.alwaysOnTop;

// toggleCollapsed() 开头（busy 判定之前）
if (!this.win) return this.collapsed;

// toggleAlwaysOnTop() 开头
if (!this.win) return this.stored.alwaysOnTop;

// close()
void this.win?.close();
```

- [x] **Step 5: 四卡容器改造（在 `src/main.js` 模板字符串内，`index.html` 不动）**

四卡从占位改为（已含在 Step 3 完整代码中，此处对照检查）：

```html
<main class="cards">
  <article class="card" id="card-selection"><h2>选人与轮换</h2><div class="body"></div></article>
  <article class="card" id="card-positions"><h2>同位置人员评估</h2><div class="body"></div></article>
  <article class="card" id="card-transfers"><h2>转会目标清单</h2><div class="body"></div></article>
  <article class="card" id="card-contracts"><h2>卖人与续约建议</h2><div class="body"></div></article>
</main>
```

- [x] **Step 6: styles.css 增补卡片样式**

```css
.card table { width: 100%; border-collapse: collapse; font-size: 12px; }
.card td { padding: 2px 4px; border-bottom: 1px solid #222; }
.card td.dim { color: #777; }
.card .warn { color: #e6a23c; }
.card .pending { color: #666; }
.card .rotation { display: flex; gap: 8px; align-items: center; }
.card .chips { display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 6px; }
.card .chip { font-size: 11px; padding: 1px 6px; border: 1px solid #333; background: none; color: inherit; border-radius: 3px; }
.card .chip.active { background: #2b6cb0; border-color: #2b6cb0; }
.card { position: relative; }
.card .copy { position: absolute; right: 8px; bottom: 8px; background: none; border: none; color: #888; cursor: pointer; }
.card tr.player { cursor: pointer; }
.card tr.detail td { color: #999; font-size: 11px; padding: 2px 4px 6px; }
.card tr.detail div { margin-bottom: 2px; }
.card .mini-lock { background: none; border: none; color: #555; cursor: pointer; font-size: 11px; padding: 0 2px; }
.card .mini-lock.active { color: #e6a23c; }
.card h3 { font-size: 12px; margin: 8px 0 2px; color: #999; font-weight: normal; }
.tag-renew { color: #4caf50; } .tag-sell { color: #e6a23c; } .tag-release { color: #f56c6c; }
.tag-keep { color: #888; } .tag-loan { color: #64b5f6; }
```

- [x] **Step 7: `src/fixtures/offline.json`（离线样例，字段与真实命令返回一致；`catalog` 为精简目录，使 fixture 模式自包含）**

```json
{
  "catalog": {
    "positions": ["gk", "sw", "dl", "dc", "dr", "dm", "ml", "mc", "mr", "aml", "amc", "amr", "st", "wbl", "wbr"],
    "personality": ["adaptability", "ambition", "loyalty", "pressure", "professionalism", "sportsmanship", "temperament", "controversy"],
    "attributeGroups": [["hidden", ["consistency", "dirtiness", "important_matches", "injury_proneness", "versatility"]]],
    "roles": [
      { "key": "cf", "phase": "inPossession", "line": "striker", "keyAttributes": ["finishing", "off_the_ball", "anticipation", "composure"], "otherAttributes": ["technique", "first_touch", "acceleration"] },
      { "key": "af", "phase": "inPossession", "line": "striker", "keyAttributes": ["finishing", "acceleration", "off_the_ball"], "otherAttributes": ["composure", "technique", "pace"] },
      { "key": "dlp", "phase": "inPossession", "line": "centralMidfield", "keyAttributes": ["passing", "vision", "decisions", "technique"], "otherAttributes": ["composure", "work_rate", "stamina"] },
      { "key": "cm", "phase": "inPossession", "line": "centralMidfield", "keyAttributes": ["passing", "tackling", "work_rate", "decisions"], "otherAttributes": ["vision", "stamina", "technique"] },
      { "key": "bpd", "phase": "inPossession", "line": "centreBack", "keyAttributes": ["marking", "tackling", "heading", "positioning", "jumping_reach", "strength"], "otherAttributes": ["concentration", "anticipation", "composure", "decisions", "bravery", "pace"] },
      { "key": "s", "phase": "outOfPossession", "line": "striker", "keyAttributes": ["off_the_ball", "anticipation", "acceleration"], "otherAttributes": ["finishing", "composure", "pace"] },
      { "key": "bwm", "phase": "outOfPossession", "line": "centralMidfield", "keyAttributes": ["tackling", "work_rate", "stamina"], "otherAttributes": ["anticipation", "decisions", "aggression"] },
      { "key": "dc", "phase": "outOfPossession", "line": "centreBack", "keyAttributes": ["marking", "tackling", "positioning", "concentration"], "otherAttributes": ["heading", "strength", "anticipation", "bravery"] }
    ],
    "scoutPositions": [
      { "key": "dc", "lines": ["centreBack"] },
      { "key": "mc", "lines": ["centralMidfield", "attackingMidfield", "defensiveMidfield"] },
      { "key": "st", "lines": ["striker"] }
    ]
  },
  "squad": {
    "gameDate": "2034-08-18",
    "knownBuild": true,
    "loads": 1,
    "club": { "uid": 744, "name": "约克城" },
    "squad": [
      {
        "uid": 101,
        "name": "前锋甲",
        "age": 24,
        "nation": "England",
        "positions": ["st", "amc"],
        "currentAbility": 140,
        "potentialAbility": 150,
        "contractExpires": "2036-06-30",
        "transferValue": 25000000,
        "transferListed": false,
        "loanListed": false,
        "positionRatings": { "gk": 1, "sw": 2, "dl": 1, "dc": 4, "dr": 1, "dm": 5, "ml": 8, "mc": 10, "mr": 8, "aml": 12, "amc": 15, "amr": 12, "st": 18, "wbl": 1, "wbr": 1 },
        "attributes": { "finishing": 16, "off_the_ball": 15, "anticipation": 14, "composure": 13, "technique": 14, "first_touch": 14, "acceleration": 15, "pace": 15, "consistency": 14 },
        "member": { "uid": 101, "playsHere": true, "loan": null, "condition": 8500, "matchSharpness": 7500, "jadedness": 50, "morale": 15, "injuries": 0, "bans": 0 }
      },
      {
        "uid": 102,
        "name": "中场乙",
        "age": 20,
        "nation": "Spain",
        "positions": ["mc", "dm"],
        "currentAbility": 120,
        "potentialAbility": 150,
        "contractExpires": "2035-07-31",
        "transferValue": 12000000,
        "transferListed": false,
        "loanListed": false,
        "positionRatings": { "gk": 1, "sw": 2, "dl": 2, "dc": 5, "dr": 2, "dm": 16, "ml": 6, "mc": 17, "mr": 6, "aml": 4, "amc": 12, "amr": 4, "st": 2, "wbl": 2, "wbr": 2 },
        "attributes": { "passing": 15, "tackling": 12, "vision": 14, "decisions": 13, "technique": 14, "work_rate": 15, "stamina": 14, "consistency": 12 },
        "member": { "uid": 102, "playsHere": true, "loan": null, "condition": 5500, "matchSharpness": 4000, "jadedness": 400, "morale": 12, "injuries": 0, "bans": 0 }
      },
      {
        "uid": 103,
        "name": "后卫丙",
        "age": 33,
        "nation": "England",
        "positions": ["dc"],
        "currentAbility": 130,
        "potentialAbility": 130,
        "contractExpires": "2034-01-31",
        "transferValue": 800000,
        "transferListed": false,
        "loanListed": false,
        "positionRatings": { "gk": 1, "sw": 10, "dl": 8, "dc": 16, "dr": 8, "dm": 8, "ml": 2, "mc": 5, "mr": 2, "aml": 1, "amc": 1, "amr": 1, "st": 1, "wbl": 2, "wbr": 2 },
        "attributes": { "marking": 15, "tackling": 15, "heading": 14, "positioning": 15, "jumping_reach": 13, "strength": 14, "concentration": 13, "anticipation": 14, "composure": 12, "decisions": 13, "bravery": 14, "pace": 9 },
        "member": { "uid": 103, "playsHere": true, "loan": null, "condition": 7000, "matchSharpness": 6000, "jadedness": 100, "morale": 10, "injuries": 1, "bans": 0 }
      }
    ]
  },
  "tactics": {
    "gameDate": "2034-08-18",
    "tactics": [
      {
        "style": "CONT",
        "copies": 3,
        "slots": [
          { "index": 0, "position": "dc", "player": 103 },
          { "index": 1, "position": "mc", "player": 102 },
          { "index": 2, "position": "mc", "player": null },
          { "index": 3, "position": "st", "player": 101 }
        ]
      }
    ]
  },
  "finances": {
    "finances": { "transferBudget": 50000000, "wageBudget": 500000 },
    "wageRoom": 120000
  },
  "fixtures": {
    "gameDate": "2034-08-18",
    "available": true,
    "days": ["2034-08-20", "2034-08-21", "2034-08-23", "2034-08-30"]
  },
  "details": {
    "players": [
      {
        "uid": 101,
        "personality": { "adaptability": 14, "ambition": 16, "loyalty": 12, "pressure": 13, "professionalism": 15, "sportsmanship": 12, "temperament": 14, "controversy": 6 },
        "attributes": { "consistency": { "raw": 68, "value": 14 }, "dirtiness": { "raw": 20, "value": 4 }, "important_matches": { "raw": 72, "value": 15 }, "injury_proneness": { "raw": 25, "value": 5 }, "versatility": { "raw": 55, "value": 11 } },
        "contract": { "wage": 25000, "expires": { "year": 2036, "month": 6, "day": 30 }, "squadStatus": 3 }
      },
      {
        "uid": 102,
        "personality": { "adaptability": 15, "ambition": 18, "loyalty": 10, "pressure": 12, "professionalism": 16, "sportsmanship": 14, "temperament": 12, "controversy": 8 },
        "attributes": { "consistency": { "raw": 58, "value": 12 }, "dirtiness": { "raw": 30, "value": 6 }, "important_matches": { "raw": 60, "value": 12 }, "injury_proneness": { "raw": 35, "value": 7 }, "versatility": { "raw": 65, "value": 13 } },
        "contract": { "wage": 8000, "expires": { "year": 2035, "month": 7, "day": 31 }, "squadStatus": 10 }
      },
      {
        "uid": 103,
        "personality": { "adaptability": 10, "ambition": 12, "loyalty": 16, "pressure": 14, "professionalism": 13, "sportsmanship": 15, "temperament": 10, "controversy": 12 },
        "attributes": { "consistency": { "raw": 64, "value": 13 }, "dirtiness": { "raw": 45, "value": 9 }, "important_matches": { "raw": 55, "value": 11 }, "injury_proneness": { "raw": 60, "value": 12 }, "versatility": { "raw": 40, "value": 8 } },
        "contract": { "wage": 15000, "expires": { "year": 2034, "month": 1, "day": 31 }, "squadStatus": 7 }
      }
    ]
  }
}
```

- [x] **Step 8: 构建 + 离线 fixture 手测 + 真机手测**

```bash
npm run build
```

dev 运行中：
- 带 `?fixture` 打开（开发期，Vite dev URL 附加）验证四卡在无游戏数据下的渲染路径（约克城假数据：卡① 4 槽、卡④ 乙续/丙放）；
- 正常模式验证四卡真实出数（真实约克城 35 人），点击「扫描」返回即战力/潜力股两组。

- [x] **Step 9: 提交**

```bash
git add src/catalog.js src/cards.js src/settings.js src/fixtures/offline.json src/main.js src/styles.css src/api.js
git commit -m "feat: render four decision cards from rule engine"
```

---

## Task 9: 设置面板（阈值 / 轮换档 / 排除位置）

**Files:**
- Modify: `src/settings.js`（追加 `SETTING_FIELDS` 与 `renderSettingsPanel`）
- Modify: `src/main.js`（分析设置面板接线）
- Modify: `src/styles.css`（设置面板样式）

**约定：** 数值项用 `<input type="number">` 直接输入（用户偏好，不用步进器）；全部设置持久化 `localStorage["fm27.settings"]`（`rotation` / `locks` / `positionGroup` / `positionSort` / `excludePositions` 与阈值同存一个对象）；界面中文。

- [x] **Step 1: `src/settings.js` 完整版（在 Task 8 的 load/save 基础上追加）**

```js
import { DEFAULTS } from "./rules/thresholds.js";

const KEY = "fm27.settings";

export function loadSettings() {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null") ?? {};
  } catch {
    return {};
  }
}

export function saveSettings(settings) {
  localStorage.setItem(KEY, JSON.stringify(settings));
}

// 设置面板条目：键 / 中文名 / 默认值。
export const SETTING_FIELDS = [
  { key: "rotation", label: "轮换档", fallback: DEFAULTS.rotation, min: 0, max: 100 },
  { key: "wonderAge", label: "小妖年龄上限", fallback: DEFAULTS.wonderAge },
  { key: "wonderGap", label: "小妖 PA−CA 下限", fallback: DEFAULTS.wonderGap },
  { key: "fitnessWarn", label: "体能预警线", fallback: DEFAULTS.fitnessWarn },
  { key: "sharpWarn", label: "锐度预警线", fallback: DEFAULTS.sharpWarn },
  { key: "moraleLow", label: "士气低线", fallback: DEFAULTS.moraleLow },
  { key: "contractWarnMonths", label: "合同预警月数", fallback: DEFAULTS.contractWarnMonths },
  { key: "contractReleaseMonths", label: "不续约月数", fallback: DEFAULTS.contractReleaseMonths },
  { key: "sellAge", label: "卖出年龄线", fallback: DEFAULTS.sellAge },
  { key: "prospectAge", label: "潜力股年龄上限", fallback: DEFAULTS.prospectAge },
  { key: "budgetShare", label: "转会预算份额", fallback: DEFAULTS.budgetShare, step: 0.05 },
];

// 渲染数值设置项与排除位置开关；settings 就地修改，每次变更后回调 onChange()。
export function renderSettingsPanel(container, settings, catalog, onChange) {
  container.innerHTML = "";
  for (const field of SETTING_FIELDS) {
    const row = document.createElement("label");
    row.textContent = field.label;
    const input = document.createElement("input");
    input.type = "number";
    if (field.step) input.step = String(field.step);
    if (field.min !== undefined) input.min = String(field.min);
    if (field.max !== undefined) input.max = String(field.max);
    input.value = String(settings[field.key] ?? field.fallback);
    input.addEventListener("change", () => {
      const value = Number(input.value);
      if (Number.isFinite(value)) {
        settings[field.key] = value;
        onChange();
      } else {
        input.value = String(settings[field.key] ?? field.fallback);
      }
    });
    row.appendChild(input);
    container.appendChild(row);
  }
  if (!catalog) return;
  const group = document.createElement("div");
  group.className = "exclude";
  group.append("排除位置");
  for (const position of catalog.scoutPositions) {
    const label = document.createElement("label");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = (settings.excludePositions ?? []).includes(position.key);
    box.addEventListener("change", () => {
      const next = new Set(settings.excludePositions ?? []);
      if (box.checked) next.add(position.key);
      else next.delete(position.key);
      settings.excludePositions = [...next];
      onChange();
    });
    label.appendChild(box);
    label.append(position.key.toUpperCase());
    group.appendChild(label);
  }
  container.appendChild(group);
}
```

- [x] **Step 2: main.js 接线**

模板在桥接设置 details 之后追加：

```html
  <details class="settings">
    <summary>分析设置</summary>
    <div class="fields" id="analysis-settings"></div>
  </details>
```

import 改为 `import { loadSettings, saveSettings, renderSettingsPanel } from "./settings.js";`，并追加：

```js
const analysisEl = document.querySelector("#analysis-settings");

function renderSettings() {
  renderSettingsPanel(analysisEl, settings, catalog, () => {
    saveSettings(settings);
    renderAll();
  });
}
```

`boot()` 中 `await ensureCatalog();` 之后、fixture 判断之前调用 `renderSettings();`。

- [x] **Step 3: styles.css 增补设置面板样式**

```css
.settings .fields { display: flex; flex-direction: column; gap: 4px; }
.settings .fields label { display: flex; justify-content: space-between; font-size: 12px; }
.settings .fields input[type="number"] { width: 80px; }
.settings .exclude { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 6px; font-size: 12px; }
.settings .exclude label { display: inline-flex; align-items: center; gap: 2px; }
```

- [x] **Step 4: 构建 + 手测**

```bash
npm run build
```

手测：改轮换档 → 卡① 首发变化；改合同预警月数 → 卡④ 列表变化；勾选排除位置 → 卡③ 不再显示该位置；重启应用 → 设置全部保留；卡① 锁定按钮点击后重渲染仍锁定。

- [x] **Step 5: 提交**

```bash
git add src/settings.js src/main.js src/styles.css
git commit -m "feat: add analysis settings panel with persisted thresholds"
```

---

## Task 10: 真机抽查与验收记录

**Files:**
- Modify: `docs/superpowers/plans/2026-12-02-fm27-phase2-rules-engine.md`（勾选与验收记录）

- [ ] **Step 1: macOS 真机抽查（AI + 用户配合）**

前置：游戏运行中且已读档（约克城）；dev 运行。逐项验证：

- [ ] 四卡全部出数（选人 11 槽 + 替补；同位置分组；短板；合同建议）
- [ ] 选人卡：手动把游戏内某球员设为受伤 → 应用内该球员被红警替换（≤7s 轻量刷新）
- [ ] 选人卡：「锁」按钮锁定后该球员固定该位置且刷新保持；再点解除
- [ ] 同位置卡：位置组与「适配/潜力/性格」排序切换有效；点击行展开性格 8 项 / 隐藏 5 项 / 周薪
- [ ] 转会卡「扫描」按钮返回即战力/潜力股两组，费用/工资显示
- [ ] 设置修改即时生效且持久化
- [ ] 对照卡复制按钮输出合理文本
- [ ] 抽查 3 条结果与游戏内事实一致（抽 1 名球员的 fit 手算核对、1 组同位置排序、1 条合同建议）

- [ ] **Step 2: 记录验收结果**（同 Phase 1 格式：日期 / macOS 逐条 / Windows 挂起，不代填 Windows）

- [ ] **Step 3: 提交**

```bash
git add docs/superpowers/plans/2026-12-02-fm27-phase2-rules-engine.md
git commit -m "docs: record Phase 2 acceptance"
```

---

## 验收记录

**日期：** 2026-12-02　**分支：** feature/phase2-rules-engine

### 代码侧预验证（AI 执行，非真机）

- **测试与构建：** vitest 6 文件 42 用例全绿（原语 / 阈值 / 四卡规则 / 短板判定）；`npm run build` 通过（18 modules）。
- **浏览器 fixture 冒烟（http://localhost:1420/?fixture）：** 状态栏「约克城 · 2034-08-18 · 3 人 · 红警 2」；卡① DC/MC/MC 空缺 + 前锋甲 + 赛程密集 + 轮换滑块 + 锁定按钮；卡② 位置组切换、适配/潜力/性格排序、行展开（性格 8 项 / 隐藏 5 项 / 周薪）；卡③ 短板行（DC 人少 老化 / MC 人少 / ST 人少）与扫描错误路径（Tauri 未注入时按钮恢复可用）；卡④ 续/放标签。交互：展开行跨 7s 轮询保持、滑块拖动不被打断、扫描在途按钮禁用。
- **设置面板冒烟：** 11 项数值 + 3 个排除位置复选框渲染正确；勾选排除 DC → 卡③ DC 行即时消失；sellAge / contractReleaseMonths / excludePositions 变更持久化并在 reload 后保留；恢复默认值无残留。
- **滚动修复（70395f1）：** 内容超窗时 `#app` 非 flex 容器导致整体被 `overflow:hidden` 裁切且无法滚动；改为纵向 flex 后卡片区可滚、设置面板完整可见（720 高实测无溢出；400px 极矮窗口双面板全展开仍裁切，已登记不阻塞）。
- **审查记录：** Task 1–9 均通过 spec 合规审查与质量审查（含修复后复审）；三处规则口径经用户确认按现状（见风险与备注）。Phase 2 整体终审（38 提交）CHANGES REQUESTED 后已修复：即战力按 spec 补 24–29 岁 + 预算内过滤、换日/换档清空旧扫描结果（8899981）；潜力股 ≤23 岁与职业素养优先受上游能力限制，待用户确认处理方向（见风险与备注）。

### macOS 真机验收（待用户统一验收，未执行）

- [ ] 四卡全部出数（选人 11 槽 + 替补；同位置分组；短板；合同建议）
- [ ] 选人卡：游戏内设球员受伤 → ≤7s 红警替换
- [ ] 选人卡：锁定按钮固定位置、刷新保持、再点解除
- [ ] 同位置卡：排序切换有效；行展开性格 8 项 / 隐藏 5 项 / 周薪
- [ ] 转会卡：扫描返回即战力/潜力股两组 + 费用/工资
- [ ] 设置修改即时生效且持久化
- [ ] 对照卡复制按钮输出合理文本
- [ ] 抽查 3 条与游戏内事实一致（1 名球员 fit 手算、1 组同位置排序、1 条合同建议）
- [ ] 应用内存占用观察（ClubIndex 常驻，数十 MB 量级估算）

### Windows

挂起，待用户实机验收（Windows 机器暂不可用）。本记录不含任何 Windows 结论。

---

## 风险与备注

- **fit 公式漂移：** 前端复刻的是上游 rev `eec46c6` 的公式（scouting.rs:1196-1286）。升级 fmlibre-core rev 时必须对照上游 diff 检查 `weights/role_rating/position_factor/Measure::of` 是否变化，并同步 `primitives.js`。
- **fixture catalog 是精简版：** 测试用 8 个角色 / 3 个位置；真实目录来自后端命令（45+ 角色）。测试只验证公式与规则行为，不验证上游权重内容。
- **scout 性能：** `Session::scout` 全库扫描（5 万+ 人），预计 1–3s；仅手动触发 + 10min 缓存；折叠/轮询不受影响。
- **卡① 分配算法的完备性：** 三轮分配 + 锁定 + 兜底 在极端阵容（如只有 8 人可用）下允许出现「空缺」并按空缺展示，不强行填充红警球员。
- **轮换档增强项：** 「主力体能保护始终优先」= 红警排除先于轮换加权；轮换加权上限 ±8 fit 分，保证排序主依据仍是 fit。
- **性格排序语义：** 卡②「性格」排序以职业素养（professionalism）为主键、fit 为次键；8 项性格与隐藏 5 项在展开行全量展示。满足 spec「支持按适配/潜力/性格切换排序」。锁定语义：玩家锁定优先于红警排除（显式决定），锁定球员只参与锁定位置的分配。
- **UI 验收：** 与 Phase 1 相同，AI 不得代填 Windows 与用户手测结论。
- **卡④ 口径已确认（2026-12-02 用户确认按现状）：** ①高潜边缘球员（同时命中「合同≤6 月+边缘→放」与「合同≤12 月+年轻高潜→续」）按 放→卖→续 顺序判为「放」；②合同状态「新星」码 10/11/13 不参与 key/fringe 分组，只按数值口径（年龄≤21 且 PA−CA≥10）判年轻高潜。
- **卡② 口径已确认（2026-12-02 用户确认按现状）：** 「位置饱和」取组内 ≥3 人且排名 ≥3（rank≥2）；「卖」标签年龄线为 sellAge−2（默认 28），与卡④卖出线（sellAge，默认 30）不同。
- **卡③ 与 spec 偏差待用户确认（终审发现，2026-12-02）：**
  ①即战力「24–29 岁、预算内」已按 spec 补实现（firstTeam 请求传 minAge:24/maxAge:29/maxFee:全额转会预算，8899981）；
  ②潜力股 spec 为「≤23 岁」，上游 Future purpose 硬顶 `PROSPECT_AGE=21`（scouting.rs:1332、1381），传 maxAge:23 实际仍被收窄到 21——需用户确认改 spec 为 ≤21 或接受 21 上限；
  ③潜力股「职业素养优先」：scout 输出的 PlayerSummary 不含职业素养（属性被 serde skip），前端无数据可排序——需用户确认改 spec 为「潜力优先」（上游 Future 排序 = 0.35 fit + 0.35 potential + 0.3 probability）或另行实现；
  ④即战力「CA 达现有水准粗筛」：上游 FirstTeam 以 fit > 队内最佳 fit 粗筛（比 CA 更贴近适配目标），与 spec 字面不同但效果近似，登记不阻塞。
- **设置面板阈值覆盖待确认（终审 Minor）：** 面板 11 项覆盖卡④全部阈值（spec「全部阈值可设置」所在节），但未覆盖 valueMin/minRating/naturalRating/depthCount/qualityGap/congest* 等卡①②口径——是否扩展待用户确认。
- **换日/换档扫描结果：** 已修复（8899981）——游戏日或俱乐部变化时清空界面上的旧扫描结果；scoutCache 按 today 键自然失效。 ①数值输入清空后 change 会写入 0（计划明文行为），越界值不按 min/max 夹取；②卡①轮换滑块与设置面板「轮换档」两个入口不同步——面板仅在启动时渲染一次，滑块改动不会反映到面板输入框（reload 后同步）；③renderSettings 回调与 handlers.onSettingsChange 逻辑重复（计划明文）。
- **ClubIndex 常驻内存：** Task 7 起 Game 常驻俱乐部索引（数十 MB 量级，估算值）。Task 10 真机验收时观察应用内存占用；若超预期再评估按需加载。
- **渲染层已知取舍（Task 8 质量审查登记，不阻塞）：** ①球员名 / 俱乐部名等游戏内存字符串直插 innerHTML 未转义（本地自用，名字含 `&`/`<` 会渲染错乱而非安全问题）；②四卡渲染无逐卡 try/catch，单卡异常会中断后续卡片（异常即缺陷，交由手测暴露）；③`HEAVY_TTL_MS` 在 poll.js 与 main.js 各定义一份（不同缓存域，改动需同步）；④settings.locks 中指向已不存在球员 / 位置的无效锁无清理入口，渲染时静默忽略。
