# 工具编排与确定性外包：总体方案（2026-12-02）

> 用户命题：「工具本身的改造如此成功，能不能通过意图映射、路由、编排、执行与治理充分发挥
> 这一整套工具逻辑的优势上限，把确定性的东西完全外包？」
> 第二命题：「想办法将工具这套东西整合进 harness 插件，因为它们是为同一个目标发挥作用的。」

> **2026-12-02 19:00 实施状态**：方案已产出；**A′ 整合已上线**（harness 内 `ctx.inject` 子 fiber 注册 5 smart_* +
> 卸载原生 5 工具，profile bundle 已移除 `dsh-smart-tools`）。端到端验证：工具面正确（5 smart_* 在、原生消失）、
> smart_read 单独调用成功。发现一个**历史遗留问题在 A′ 下稳定复现**：跨 step 的第二次不同工具调用偶发
> `unknown tool "smart_read"`（step1 smart_glob 成功、step2 smart_read 失败）——与独立插件时代同一现象，
> 非 A′ 引入，详见 §5.6。

**一句话结论**：方向成立，且与本机 `STRATEGY.md` 的战略分工（模型只做「当下语义判断」，
harness 承载「状态/治理/编排/验证」）完全同源。但**真正的外包瓶颈不在模型，在 harness 的执行面权限**：
现有 `tools/pre-execute` 里 `exec.arguments` 实测不可写（`pipeline.ts:159 deepFreeze`），
所以「确定性改写参数」这条路被 dsh 架构封死。可行路径是**把确定性前移到工具侧**（已完成 L1/L2），
并向「意图结构化 → 会话级路由 → 执行层契约 → 治理闭环」四个方向扩展。
**整合方向**：工具与 harness 共用同一个 cordis 插件实例（加 `inject`），而不是两个插件各自为政——
但必须先解决 scoped ctx 事件能否收到的验证（见 §5）。

---

## 0. 三方调研交叉验证（本次新增证据）

| 来源 | 核心结论 | 与本机关系 |
|---|---|---|
| 深度调研（DataBuddy / 薄编排器 / Deterministic-LLM Sandwich / vLLM Semantic Router）| 「模型负责判断，Harness 负责执行，安全收住边界」；「薄编排器」只管状态/门禁/顺序，领域推理交给专门 agent；Deterministic→LLM→Deterministic 三明治 | 与 `STRATEGY.md` CoALA 骨架同源；本机 harness 已是「薄编排器」雏形 |
| 社区工程（Anthropic advanced-tool-use / OpenAI strict function calling / MCP annotations / LangGraph durable execution）| Tool Search 按需加载 79.5%→88.1%、token 77K→8.7K；input_examples 复杂参数 72%→90%；工具注解分级只读/破坏性；结果压缩 200KB→1KB | 8 个可落地模式，见 §3-§4 |
| 学术（Less-is-More DATE2025 / ReWOO / LLMCompiler ICML2024 / Outlines / DSPy / Anthropic Building Effective Agents）| 工具免微调收敛：Qwen2-7B BFCL 成功率 68%、工具准确率 87%、时间 −70%（46→19 工具）；LLMCompiler 输出依赖 DAG 确定性并行调度，延迟 −1.4~3.7×、准确率 +9%；约束解码 O(1) 引导、CFG 约束超 few-shot；DSPy 离线编译 llama2-13b GSM8K 9%→47%；workflows 优于 agents 于定义明确任务 | 「模型只输出意图 + 语义槽，路径/行号/参数由工具层填充」正是 94%→96% 的上限延伸；DAG 并行契合 smart 工具可并行读；约束解码是 L1 意图结构化的硬保障 |

**关键判断**：这些收益里 **80% 不需要换模型、不需要微调**，纯靠工具契约 + harness 架构就能拿到。

---

## 1. 现状盘点：外包已经做到哪（诚实基线）

### 1.1 已落地（生产生效）
- **L1 引用化**：smart_read/edit/write/glob/grep 五个工具，工具侧做 basename 锚定、行号/symbol 定位
- **L2 确定性解析**：`path_resolver.mjs`（热点父目录+stat 唯一性）、`locator_resolver.mjs`（行号定位原文）
- **能力卸载**：原生 5 工具通过 `agent/created` 里 `restrict({deny})` 从模型工具面移除（`capability_unload.mjs`）
- **实测效果**：BFCL 94%→96%（+2pp，p=0.18 不显著）；但**结构性收益确凿**：参数值错误 6→0、不复述 schema（−71%）、兜圈子（写文件交付）消除

### 1.2 零件状态（未装配）
- L5 验证回问：`tools/pre-execute` 里 `argOffloadEnabled` 默认关，且 exec.arguments 不可写 → 只能 deny 回问（失败后补一轮，非源头解决）
- 动态工具池：`dynamic_tool_pool.mjs` 有 choosePool 分类，但 `dynamicToolPoolEnabled: false`；**隐患**：CORE 白名单写的是原生工具名，一旦启用会裁掉 smart_*（§5.3 必须修）

### 1.3 架构封死（别重试）
- harness 里改写 `exec.parameters` → `deepFreeze` 抛错（2026-12-01 实测）
- harness apply 顶层 `ctx.tools.register` → 工具不进列表（scope/时机不对）
- harness 里 `agent.ctx.tools.restrict` → 收不到 scoped 事件（harness 无 inject）

---

## 2. 目标架构：五层闭环（意图 → 路由 → 编排 → 执行 → 治理）

```
用户消息
   │
   ▼
┌─────────────────────────────────────────────────────────┐
│ L1 意图映射（概率，唯一保留给模型的语义判断）              │
│   模型输出结构化意图 DAG {plan:[{id,tool,args_ref,deps}],  │
│                          needs_clarification}             │
│   ——不是自由文本，是 strict JSON schema（additionalProperties:false）│
│   ——ReWOO 模式：一次性出蓝图，(计划,证据) 解耦，观察不回灌    │
└──────────────────────┬──────────────────────────────────┘
                       ▼
┌─────────────────────────────────────────────────────────┐
│ L2 路由（确定性优先，语义兜底）                            │
│   规则闸门（关键词/正则，1-2ms）→ 工具集选择 → 置信度       │
│   不确定 → fail-open 不裁剪（复用 dynamic_tool_pool 思路）  │
└──────────────────────┬──────────────────────────────────┘
                       ▼
┌─────────────────────────────────────────────────────────┐
│ L3 编排（薄编排器：状态/门禁/顺序，不碰领域推理）           │
│   DAG 拓扑排序：readOnly 工具并行、写工具串行（LLMCompiler）│
│   会话级状态机 + checkpoint + 预算/步数上限 + 可恢复        │
│   拒绝「模型自己决定循环退出」——退出条件必须是代码          │
└──────────────────────┬──────────────────────────────────┘
                       ▼
┌─────────────────────────────────────────────────────────┐
│ L4 执行（确定性计算外包的核心落点）                        │
│   smart_* 工具 = 契约层：严格 schema + 幂等 + 有界返回      │
│   工具侧锚定/定位（已完成 L1/L2）+ 结果按引用传递           │
│   新增：执行结果结构化 findings（不是塞满上下文的文本）      │
└──────────────────────┬──────────────────────────────────┘
                       ▼
┌─────────────────────────────────────────────────────────┐
│ L5 治理（Deterministic-LLM Sandwich 的后置验证）           │
│   pre: schema 校验 → LLM → post: 完成谓词独立判定          │
│   风险分级（readOnly/destructive）+ dry-run + 审计 trace    │
│   完成谓词：产物可定位/动作可回放/结果可核验（DataBuddy 三判据）│
└─────────────────────────────────────────────────────────┘
```

**贯穿原则**：控制平面（L1-L3,L5，确定性）与执行平面（L4，工具）分离。
模型只在 L1 出现一次，且输出必须是可校验的结构化意图。

---

## 3. 可落地机制清单（按 ROI 排序，★=纯本地 Node.js 可做）

| # | 机制 | 来源实证 | 本机落地方式 | ROI |
|---|---|---|---|---|
| M1 | **工具契约强化**：strict schema + 幂等键 + 有界返回 + 可行动错误 | OpenAI strict / MCP annotations / Anthropic 工具指南 | ⚠️ dsh 不支持工具级 annotations（`schema.ts:484`）→ 风险分级改为 harness 侧静态表；工具返回值加截断+继续提示 | ★★★ |
| M2 | **意图结构化**：模型输出 `{intent,slots,needs_clarification}` strict JSON | OpenAI strict=true；Anthropic input_examples 72%→90% | 在 system prompt + 工具描述里固化；低置信追问 | ★★★ |
| M3 | **执行结果压缩**：工具返回结构化 findings，不塞原文 | Anthropic code-execution-with-MCP 200KB→1KB | smart_grep 已截断；扩展到 smart_read 的 concise/detailed 枚举 | ★★★ |
| M4 | **会话级工具池**：按意图标签选工具集 | Anthropic Tool Search 79.5%→88.1% | 修 `dynamic_tool_pool.mjs` CORE 白名单→smart_*；关键词闸门 | ★★ |
| M5 | **风险分级 + dry-run**：readOnly 免确认，destructive 先预览 | MCP annotations / OpenHands / 社区护栏 | 工具注解 + harness pre-execute 分级；写操作返回 diff | ★★ |
| M6 | **完成谓词**：独立于「进程退出」判定任务真完成 | DataBuddy 三判据 / Levy Street | harness 已有 verify-on-edit/present 深检；补「产物可定位」 | ★★ |
| M7 | **级联路由**：规则闸门先，LLM 语义兜底 | vLLM Semantic Router / TrueSight 快慢路径 | 关键词正则 1-2ms 前置；难例才走 35B | ★ |
| M8 | **Cognitive Circuit Breaker**：同参重复调用 N 次跳闸 | EAM sidecar / 本机 D1 已有 | harness D1 重复探测已实现，补跨步语义相似检测 | ★ |
| M9 | **计划-证据解耦（ReWOO 模式）**：Planner 一次性输出蓝图，Worker 执行工具填证据，Solver 统一作答，观察不回灌中间步骤 | ReWOO 2023 token 效率 5×、准确率 +4%；工具失败更鲁棒 | 35B 在一步内输出 `{plan:[{tool,args_ref}...]}`；harness 执行后只在末尾汇总一次结果，杜绝「观察回灌→反复自我怀疑」的兜圈子 | ★★★ |
| M10 | **意图 DAG + 确定性并行调度（LLMCompiler 模式）**：模型输出依赖 DAG，harness 拓扑排序、只读并行、写串行 | LLMCompiler ICML2024 延迟 −1.4~3.7×、成本 −3.3~6.7×、准确率 +9% | smart_read/glob/grep 标记 readOnly，可并行；smart_edit/write 串行；DAG 由 harness 调度而非模型 | ★★ |
| M11 | **约束解码锁 schema**：llama.cpp grammar/JSON mode 硬约束 tool-call 输出 | Outlines O(1)、JSONSchemaBench 下游 +4%、LMQL 成本 −26~85% | 若 dsh 采样层可接 grammar 则锁 L1 意图 schema；否则 harness 层 schema 校验 + 有界重试（dsh 不可改采样时用降级） | ★★ |
| M12 | **DSPy 式离线编译示例**：用 20–50 条真实轨迹 bootstrap 工具描述/示例，离线生成 harness 配置 | DSPy llama2-13b GSM8K 9%→47%（需标注集） | 不用运行时优化；从 BFCL 历史正确轨迹里抽 20–50 条，离线生成 input_examples 写进工具描述 | ★ |

---

## 4. 分阶段落地路线

### P0（本周，低风险高收益）
1. **修 `dynamic_tool_pool.mjs`**：CORE 白名单 `read/edit/write/glob/grep` → `smart_read/smart_edit/smart_write/smart_glob/smart_grep`（防未来启用时裁错）
2. **风险分级表**：⚠️ dsh `DefineToolOptions` **不支持 annotations 字段**（`schema.ts:484` 只有 name/description/parameters/output/deferLoading/timeoutMs/isConcurrencySafe）→ MCP 的 readOnlyHint 用法不适用。改为在 harness 侧维护 `工具名→风险级` 静态表（readOnly/reversible-write/irreversible），pre-execute 按级决定自动/确认/拒绝
3. **结果有界**：smart_read 加 `concise/detailed` 返回粒度开关

### P1（一周内，需验证 scoped ctx）
4. **工具整合进 harness**（见 §5）：统一插件实例
5. **意图结构化**：把 smart_edit 的 locator 从「可选」升级为「schema 强约束」——不给 old_string 字段，只给 locator

### P2（两周，可观测驱动）
6. **完成谓词 + 审计闭环**：每个写操作带幂等键，trace 记录 tool_call 与验证结果
7. **Cognitive Circuit Breaker**：D1 补跨步语义相似检测
8. **评测**：建「路径错误率/old_string 失败率」改造前后对照集（KR2 hold-out 基准的雏形）

---

## 5. 工具整合进 harness：方案与风险

### 5.1 为什么必须整合
现在两个插件各自为政：harness（`agent-harness`）管治理，smart-tools（`dsh-smart-tools`）管工具面。
问题：
- harness 收不到 scoped 事件（无 inject）→ 治理钩子拿不到 agent.ctx.tools
- smart-tools 插件的卸载逻辑（agent/created restrict）与 harness 的 D5 风险门控是**同一个目标的两半**，却在不同进程上下文里

### 5.2 四种整合方案对比（源码证据见下）
| 方案 | 做法 | 风险 | 改动量 |
|---|---|---|---|
| A | harness 加 `export const inject=['tools','agents']`，工具逻辑搬进 harness | **高／致命**：服务 uid 变动 → 主 fiber `_unload()+_reload()`（`cordis/src/fiber.ts:617-645`）→ `apply()` 重跑 → `states/goalAnchors/safetyFlagsMap/consumedFeedback`（`index.mjs:1419-1430`）全部重置，15+ 守卫会话状态丢失 | 中 |
| B | 保持独立插件，harness 通过 `ctx.get('tools')` 共享 | 治标不治本；apply 时服务可能未就绪、拿不到 scoped ctx → 无法 restrict | 小 |
| C | 主插件 inject + 独立插件改薄壳 | 最高：(a) 风险 + 双重注册抛错（`dsh-tools/src/index.ts:123`）+ 双 restrict 交叉 | 大 |
| **A′（推荐）** | **主插件不加 export inject；在 `apply()` 内用 `ctx.inject(['tools','agents'], cb)` 开带 inject 的子 fiber 承载注册/卸载** | **低**：主 apply/守卫零改动，子 fiber 随父卸载；只需删 bundle 里的 dsh-smart-tools 防重复注册 | 中 |

### 5.3 为什么 A′ 是正解（硬证据）
1. **不能给主插件加 export inject**：`cordis/src/fiber.ts:617-645` + `cordis-plugin-loader/src/index.ts:128-134` — inject 依赖服务 uid 变化时 fiber 会 `_unload()+_reload()`。317KB 主插件的 `apply()` 重跑会重建全部会话状态（`index.mjs:1419-1430`），15+ 守卫的 P0 压缩存档、todo 回灌、D5 预算全部丢失。
2. **`ctx.inject(deps, cb)` 是正解**：`cordis/src/reflect.ts:235` 混入该 API，开出的子 fiber 享受「等服务就绪 + scoped ctx」，但随父卸载而不触发主 apply 重载（`fiber.ts:271`）。官方同类写法：`dsh-goal-round-driver/src/index.ts:20,77,268`（函数式插件 + inject + `ctx.on('agent/created')`）。
3. **scoped ctx 事件**：`agent/created` 在首次 prompt assembly 之前（`dsh-agent/src/index.ts:102-118`），用 serial 派发并等待完成（`:564`）。之前 harness 收不到该事件是加载时序/scope tag 问题——A′ 加 `agents.list()` 兜底覆盖「启动期已创建的 agent」。
4. **timing 铁律**：`agent-loop/src/agent.ts:298-302` 先 `tools.resolve()` + `systemPrompt.assemble()` 才到 `agent/pre-step` — 所以在 pre-step 里 restrict 会晚一整步，触发 `unknown tool`。必须在 `agent/created` 里做。
5. **disposer 泄漏**：独立插件的 `ctx.on('dispose')` 在 cordis core 里 grep 不到发射点 → 很可能从不触发。A′ 改用 `ctx.effect()`（`fiber.ts:424-445`），随 fiber 卸载自动执行。
6. **顺带修掉 TDZ 隐患**：`index.mjs:1400-1406` 有一段顶层 `ctx.tools.register(smart_read)` 死代码（开关默认 false），且 `info` 在 1407 才定义 → 一旦开启会抛 ReferenceError。整合时删除这段。

### 5.4 A′ 代码骨架（已验证模块齐全）
```js
// index.mjs 顶部补 import（tools/ 下 5 个模块与插件目录逐字节相同，已 diff 确认）
import { makeSmartEditTool } from './tools/smart_edit_tool.mjs'
import { makeSmartWriteTool } from './tools/smart_write_tool.mjs'
import { makeSmartGlobTool, makeSmartGrepTool } from './tools/smart_search_tool.mjs'

// 删除 1400-1406 顶层 register 死代码；在 info/warn 定义之后：
const UNLOAD_NATIVE = ['read', 'edit', 'write', 'glob', 'grep']
if (cfg.smartToolsIntegrationEnabled !== false) {
  ctx.inject(['tools', 'agents'], (toolCtx) => {
    const defs = [
      ['smart_read', () => makeSmartReadTool({ maxChars: cfg.smartMaxChars ?? 20000 })],
      ['smart_edit', () => makeSmartEditTool({ maxChars: cfg.editMaxChars ?? 8000 })],
      ['smart_write', () => makeSmartWriteTool({})],
      ['smart_glob', () => makeSmartGlobTool({})],
      ['smart_grep', () => makeSmartGrepTool({})],
    ]
    for (const [n, make] of defs) {
      try {
        toolCtx.effect(() => toolCtx.tools.register(make()), `[smart-tools] ${n}`)
        info(`[smart-tools] ${n} registered`)
      } catch (e) { warn(`[smart-tools] ${n} failed: ${String(e).slice(0, 120)}`) }
    }
    const unloaded = new WeakSet()
    const unload = (agent) => {
      if (!agent?.ctx?.tools?.restrict || unloaded.has(agent)) return
      unloaded.add(agent)
      try {
        toolCtx.effect(() => agent.ctx.tools.restrict({ deny: UNLOAD_NATIVE }),
          '[smart-tools] unload-native')
        info('[smart-tools] unloaded native 5')
      } catch (e) { warn('[smart-tools] unload failed: ' + String(e).slice(0, 140)) }
    }
    toolCtx.on('agent/created', ({ agent } = {}) => unload(agent))
    try { for (const a of toolCtx.agents.list()) unload(a) } catch { /* fail-open */ }
  })
}
```

### 5.5 整合同步清单（权威源 → 运行版）
1. `index.mjs`（新 A′ 块）；2-4. `tools/smart_edit_tool.mjs` / `smart_write_tool.mjs` / `smart_search_tool.mjs`（运行版缺）；5. `tools/dynamic_tool_pool.mjs`（CORE 已修）；6. profile `package.json` bundles **删除 `dsh-smart-tools`**（防双重注册）；7. `cordis.patch.yml` 可选加 `smartToolsIntegrationEnabled` 开关。**保留** `plugins/dsh-path-anchor/` 源目录作回滚备份。

### 5.6 `unknown tool` 已定位并修复（2026-12-02 19:20）

**根因（硬证据）**：不是 `ctx.effect` 提前注销、也不是注册顺序，而是 **dynamicToolPool 在 `agent/pre-step`
里执行 restriction，时机晚于 `tools.resolve()`**：
- `dsh-agent-loop/src/agent.ts:298` 先 `tools.resolve()`，`:302` 才跑 pre-step
- harness `index.mjs` 在 pre-step 里 step++ 并 `applyPoolOnce`（`restrict({allow: CORE})`）
- step2 的 toolSet 快照 admitted 了 `smart_read`，但执行时 `toolSet.view()` 重查当前 view/registration
  引用，已被 pool 的 allow 裁掉 → `UNKNOWN_TOOL`（`dsh-tools/index.ts:211-217,284-294`、`pipeline.ts:277-278`）
- 会话 `7f43805d`：seq18/19 smart_glob 成功，seq24/25 smart_read 失败；trace 显示 tool_pool applied，
  header 只剩 present/pwsh/todo_write；对照 `a4b94e0d` pool restriction 抛错，smart_read 成功

**修复**：`cordis.patch.yml:16` `dynamicToolPoolEnabled: true → false`（权威源 + 运行版均已改）。
池的收益本就未验证（默认设计目标 28→18 收敛也未 A/B），关掉不影响工具面正确性。
**端到端验证**：新会话 `65895632` 严格两步：step1 smart_glob → step2 smart_read，**两步都成功返回**，修复确认。

回滚点：`D:/Brain/_rollback_20261202_integration/`（harness_index.mjs / profile_package.json / cordis_patch.yml）。

---

## 6. 诚实边界

1. **+2pp 不显著**：p=0.18，单次运行，不能宣称「工具改造提升分数」；结构性收益（value_error 6→0）更可信
2. **模型层问题外包不了**：函数名幻觉（wrong_func_name 2→2 持平）、语义理解漂移（4 道退化题）——这是 35B 能力上限，工具面解决不了
3. **exec.arguments 不可写**：dsh 架构封死 harness 内参数改写，所有确定性必须前移到工具侧
4. **11-24→12-02 跨 9 天**：harness 改动远不止工具面，思维链 −13% 不能全归功于工具改造
5. **社区百分比数据**：Tool Search 79.5%→88.1% 等来自 Opus/大厂，本机 35B 不能直接外推

---

## 7. 实施状态与下一步

### 已完成（2026-12-02）
- [x] 三方调研交叉验证（学术 / 社区 / 多源深度）— 见 §0
- [x] A′ 整合上线 — 见 §5，工具面验证通过，提交 `a8f019e`
- [x] P0-1 修 `dynamic_tool_pool.mjs` CORE 白名单 + 56 项回归测试 `test_tool_pool.mjs`
- [x] P0-2 M5 风险分级 `tool_risk_policy.mjs`（21 项单测）+ harness 接线（默认 off）
- [x] P0-3 M3 smart_read `concise/full` 结果有界（长行 >500 截断，单测验证 + 端到端确认正常文件不受影响）
- [x] P1 M2 smart_edit 长 old_string（>200 字符）拒绝并引导 start_line（5 项单测）
- [x] P1 M8 跨工具同目标重复探测 `cross_tool_probe.mjs`（9 项单测）+ harness 接线
- [x] P2 M6 产物可定位判据（调研后修正：路径解析 + 仅 artifact 任务拦截）
- [x] unknown tool 根因定位 + 修复（关 pool）— 见 §5.6，端到端验证 `65895632` 通过
- [x] 评测脚本 `bench/tool_eval_suite.py` + DSPy 示例 `config/tool_input_examples.json`（20 函数/40 样例）

**评测实测（同日干预对照，最干净证据）**：改造后窗口内 native 路径错误 **35/190 = 18.42%** vs
smart **0/41 = 0%** —— smart 锚定消除路径错误。历史改造前 21/730=2.88%、old_string 失败 17/85=20.0%；
改造后 old_string 0/1=0%（样本仅 1 次，统计力弱，方向可信但不能外推）。
**注意**：改造后整体路径错误 15.15% 高于历史 2.88% 不是退化——该窗口含 A/B 故意试错路径
（如 `definitely-not-exist-ab-test.txt`），样本构成不同，必须看同窗口 native vs smart 对照。

- [x] **M4 动态工具池恢复上线**（2026-12-02 19:50）：从错误的 `agent/pre-step` 时机迁到 **`agent/inbox/inserted`**
  （`inbox.ts:228` 同步 emit，payload 带 `{agent,message}`，严格早于 `agent.ts:298` 的 `tools.resolve()`）
  — 端到端验证：core 任务 8 工具 / image 任务 9 工具（多 read_image）/ 跨步 smart_glob→smart_read 无 unknown tool

### 下一步
- [ ] 工具面收敛 28→18（需 A/B 定夺，M4 已可用，开关 `dynamicToolPoolEnabled`）
- [ ] 每类 BFCL 再跑 2-3 轮确认 +2pp 是否显著（约 6 小时）

---

## 8. 动态工具面：谁决定、怎么实现（2026-12-02 定稿）

**能动态调整了。** 三个问题的答案：

1. **能不能**：能。会话首条消息进入时按任务类型裁剪工具集，端到端实测 core/image 两类呈递不同工具面。
2. **谁决定**：**规则定硬边界 + 模型在边界内自主选**。
   - 规则：`CORE`（8 个高频工具，含全部 smart_*）必留；`PERMANENT_DENY`（job_output/job_kill/web_fetch）必去；
     命中 >2 类 → fail-open 不裁剪。分类由 `choosePool()` 的关键词规则做（research/image/team/plan/ask）。
   - 模型：在裁剪后的集合里按工具描述自主选具体用哪个——不靠关键词硬指定 allow 集合（误伤率高）。
3. **怎么实现**：`ctx.inject(['tools','agents'])` 子 fiber 内监听 `agent/inbox/inserted`，
   从 `message.content` 提取首条文本 → `choosePool()` → `agent.ctx.tools.restrict({allow})`。
   **关键在时机**：必须在 `tools.resolve()` 之前（inbox/inserted 满足，pre-step 不满足）→ 第一步 resolve
   就是裁剪后的 view，执行时查同一 view，一致 → 不再 UNKNOWN_TOOL。
   `deferLoading` 未采用：dsh 的激活靠 harness 写 `tool-addition` 记录，非模型自主发现，单独用会让工具不可用。

### 下一步（按优先级）
- [ ] **P0-2 风险分级表**：harness 侧维护 `工具名→风险级` 静态表，pre-execute 按级决定自动/确认/拒绝
- [ ] **P0-3 结果有界**：smart_read 加 `concise/detailed` 返回粒度开关
- [ ] **P1 意图结构化**：smart_edit 去掉 old_string fallback，强制 locator（需先建编辑类错误样本验证）
- [ ] **专项定位**：跨 step 不同工具切换的 `unknown tool`（§5.6）
- [ ] **P2 评测集**：建「路径错误率 / old_string 失败率」改造前后对照集（KR2 hold-out 雏形）


---

## 9. 后续问题：还能改造哪些工具 / 工具编排 / 想与实现一致性（2026-12-02 20:15）

### 9.1 工具使用分布（本机真实数据）
全量 dsh 会话工具调用：read 2441 / pwsh 1019 / glob 520 / grep 296 / write 222 / todo_write 212 /
edit 145 / working_directory 68 / ask_user_question 39 / present 33 / smart_read 29（新工具刚上线）。
**观察**：文件类 5 工具（已改造）占绝对多数；pwsh 是第二大工具但尚未改造。

### 9.2 「想与实现一致」的量化账本（BFCL 300 题错题分层）
把错题按「哪一层出错」拆开（不是只看总分）：

| 错误层 | 错误类型 | 历史 | 改造后 | 可外包性 |
|---|---|---:|---:|---|
| 参数实现错 | value_error / type_error | 8 | **3（-62%）** | 工具侧已治（锚定/定位/schema） |
| 意图选错 | wrong_func_name / cannot_find_match | 8 | 6（-25%）| 模型层（35B 语义判断上限）|
| 编排错 | wrong_count | 2 | 3 | 编排层（可用 orchestrator 治）|

**结论**：「想清楚→做对」在参数实现层已大幅改善；「想对」本身（选对函数、数对数量）仍错 9 题，
是模型层 + 编排层问题，工具侧锚定治不了。+2pp 总分的统计不显著，但分层后的结构性收益确凿。

### 9.3 工具编排：dsh 原生 PTC（Programmatic Tool Calling）
**硬发现**：解包源码有完整三件套 `@deepseek-ai/dsh-{ptc-runtime,ptc-runtime-node,tool-executor-ptc}`
（`D:/tmp/asar_extract/dsh/node_modules/@deepseek-ai/`），本机 profile 未挂载。
- `run_code` 是保留工具名（`dsh-tools/src/index.ts:145-146` 禁止注册/覆盖）
- 模型写一段程序，程序内 `await tools.name(args)` 调其他工具；中间调用只记 log，仅外层结果进模型历史
- 治理：maxSubCallsPerMinute(1024) / maxParallelSubCalls(10) / 超限中止整个程序 /
  scope restriction 决定生成的 SDK（只暴露允许的工具）
- 门槛：需 `ctx.ptcRuntime` + systemPrompt 注入；模型要理解 `await tools.name()`、静态 stub 类型、
  JSON 参数构造（`py-types.ts:735-737` 明确警告别用 TypedDict 构造器）

**判断**：这是"一个工具编排其他工具"的官方现成实现，比自研靠谱；但 35B 能否写对 run_code 程序
是未验证的关键未知——PTC 对模型的抽象能力要求明显高于当前 JSON tool call。建议先做小样本 A/B 再决定。

### 9.4 待子任务补充
- 常用工具改造优先级（pwsh / present / todo_write / web_search 的痛点与改造机制）
- 编排器设计骨架与意图-实现一致性的正式度量定义


### 9.5 调研结论：常用工具改造优先级（双路调研 2026-12-02 20:20）

**判据（三问，来自 arXiv 2610.18497《Derivation Gap》/ IFEval-FC / M³-Bench）**：
① 参数值能否由本地状态确定性推导（路径存在性/enum/ID/格式/已注册名）？
② 错误能否用无模型断言检测（存在性/enum/命令 AST/状态机）？
③ 是否依赖用户偏好/业务语义/世界知识？—— ①②是可外包，③不可外包。
最硬的实证：Derivation Gap 发现「gain comes from the reference, not from more reasoning」
——把值变得显式可见比让模型多想更有效（history-only gap 最高 80.54 个百分点），
这正是 smart_* 路径锚定有效的机理。

**优先级（错误率为 step 级代理指标，来自 bench/_skill_drafts/，非已核实参数错误码）**：

| 工具 | 错误率 | 改造机制 | 判定 |
|---|---:|---|---|
| working_directory | ~~87.7% (57/65)~~ **误判！** | 见 §9.9 根因纠错——不是路径参数错，是 dsh 栈溢出 | **暂缓**，先修 bug 而非改工具 |
| pwsh | ~~74.1% (539/727)~~ **误判！** | 526 次失败中 522 次是栈溢出(99.2%)，真实命令错误仅 2 次 | **暂缓**，见 §9.9/§9.10 |
| todo_write | 57.5% (65/113) | 状态机 + 幂等 + 枚举校验（add/done/update 意图）| P1 |
| skill 名称锚定 | 未知 | 已注册名 enum + 编辑距离纠错 | P1 |
| ask_user_question | 91.3% 但多为语义错 | 只做 options 必填/去重 | P2 谨慎 |
| present / read_image | 17.2% / n=5 | 幂等/路径校验 | P3 证据不足 |
| web_search query / 图片理解 | — | 语义判断，外包不了（改补 snippet：BFCL Web Search 55% vs 43% no-snippet）| 不做 |

**pwsh 的安全边界**：Claude Code 六层权限管道（deny→ask→工具校验→权限模式→白名单→用户确认）
+ fail-closed；OpenHands ICLR2025 Docker runtime + SecurityAnalyzer。本机无 Docker，
只能 allow/deny + 工作区边界兜底。LLM 判危险是 soft block（OpenHands 官方措辞），不可依赖。

### 9.6 工具编排：dsh 原生 PTC 已挂载（重要更正）
子任务复核 `dsh/package.json:222-223,294-295,314,336-337`：**官方 profile 已挂载**
`dsh-ptc-runtime(-node)` / `dsh-tool-executor-ptc` / `dsh-tool-workflow` / `dsh-workflow-ptc`；
本机自定义 profile 未挂载，所以工具面看不到 `run_code`。
`dsh-tool-executor-ptc/src/index.ts:16,35-43,47-49`：只有 run_code 可直接调用，其他工具经 SDK；
`src/ptc.ts:300-317,657-700` 从注册表生成 tools 绑定并执行。
`dsh-workflow-ptc/src/runtime.ts:86-90`：agent/parallel/pipeline/phase/log 编排原语。
**结论**：编排工具是官方现成的，不必自研；但 35B 能否写对 TS 程序（await tools.name、静态 stub、
JSON 参数构造）是未验证门槛，需小样本 A/B 再决定是否启用。

### 9.7 意图-实现一致性：度量指标定义
- `NameAcc` = 合法工具名 / 计划中的工具名
- `SchemaPass` = 通过 schema 校验的调用占比
- `ValuePass` = 参数值正确占比（BFCL value/type_error 的反面）
- `PEF`（Plan-Execution Fidelity）= 执行调用与已校验计划 (name,args,deps) 的一致率
- `EvidenceCoverage` = 有确定性证据支撑的声明占比
- `OutcomePass` = 确定性验证通过（最终判据）
硬门禁：NameAcc / SchemaPass / ValuePass / PEF；总分加权，OutcomePass 为最终判据。
依据：Anthropic evals「grade what the agent produced, not the path it took」；
OpenHands PR#1695 显示 critic 误判 50 例中 45 例已有有效 patch → 不能只看过程。

### 9.8 口径修正
函数名幻觉复核：历史 2（simple 1 + multiple 1）→ 改造后 2（multiple 2），**持平**，
与本报告既有结论一致。子任务曾报 1→2 系切片口径差异，以「历史前100 vs 新后100、
error_type 字符串精确匹配」为准。统计口径敏感，结论保守表述。


### 9.9 重要纠错：working_directory 的 87.7% 不是参数错误（2026-12-02 20:30）

**根因复核（推翻 §9.5 的优先级判断）**：
此前 87.7% 失败率来自 `bench/_skill_drafts/draft-working_directory.md` 的 step 级 outcome 标签，
被当作"路径参数填错"候选。查真实会话证据（`97521207`/`c7f8b755`）：
- 所有 working_directory 调用参数都是 **`{}`（空对象，即"读取当前目录"）**，根本没有路径参数可锚定
- tool/result 全部是 **`isError:true` + `Error: Maximum call stack size exceeded`**
- 即：这是 dsh 内核的**栈溢出 bug**，不是模型的参数生成问题 → smart_* 锚定方案完全不适用

**源码线索**：
- 工具本体 `dsh-tool-working-directory/src/index.ts:33-44` 无问题：`{}` 走 `ctx.workingDirectory.ensure()`
- 服务 `dsh-working-directory/src/index.ts:117-124` 在 `system-prompt/assemble` 里也调 ensure；
  `:154-179` ensure 内部 `ctx.fs.resolve` + `ctx.waterfall('working-directory/access')`；
  `:239-254` serialize 用 pending promise 链排队
- `dsh-experimental-worktree/src/archive.ts:77` 监听 `working-directory/access`，但本机未启用 worktree
- 版本 `dsh-working-directory 0.2.2-rc.3`（与 dsh 主版本一致）

**结论与行动调整**：
1. P0 首选从 working_directory 改为 **pwsh**（唯一真实的大样本字面量错误源），或先做 todo_write（低风险）
2. working_directory 应作为 **dsh bug** 单独定位：需在栈溢出时抓 Node stack trace（下次 dsh 测试时复现）
3. 这验证了「先查证据再动手」的必要性——代理指标（step status）+ 直觉差点导致改造错工具



### 9.10 全局纠错：所有工具失败率都被栈溢出污染（2026-12-02 20:45）

**逐工具复核失败原因（tool/result 的 isError + 首行文本）**：

| 工具 | 失败总数 | 栈溢出 | 占比 | 真实错误 |
|---|---:|---:|---:|---|
| pwsh | 526 | **522** | **99.2%** | 2（job controller 缺失 / aborted）+ 2 harness 拦截 |
| working_directory | 65 | 65 | 100% | 0 |
| 全系统 | 5128 | 1655 | 32.3% | 真参数错误 ~306（6%，其中大量是 A/B 人为制造）|

**结论反转**：§9.5 的整个「按失败率排工具改造优先级」表**失效**——
那些失败率几乎全部来自同一个 dsh bug `Error: Maximum call stack size exceeded`，
不是模型的参数字面量生成问题。smart_* 锚定对 working_directory / pwsh **没有适用场景**。

**真正的杠杆重排**：
1. **P0：定位并修栈溢出** — 影响 32.3% 调用、跨所有工具、且会级联（一个工具溢出后后续全溢出）。
   历史文档 `PARAM_OFFLOAD_ANALYSIS_20261201.md:103` 早已标注「需单独修，但不在本任务范围」——现在它成了最大杠杆。
2. P1：todo_write 状态机/幂等（部分真实价值，但也要先剔除栈溢出噪声再评估）
3. P2：skill 名 enum 锚定（低成本）
4. 不做：web_search query / 图片理解（语义判断）

**方法论教训**：step 级 outcome 标签（status=FAIL）是**代理指标**，不等于参数错误。
必须用 `tool/result` 的实际错误文本复核，否则会对着 bug 改错工具。本次差点把
working_directory 和 pwsh 都按「路径/命令字面量错误」改造，实际两者真实错误合计仅 2 次。



---

## 10. P0 根因根治：栈溢出是我们自己的 hook 泄漏（2026-12-02 21:00）

### 10.1 根因（推翻"dsh 内核 bug"的旧判断）
历史文档 `PARAM_OFFLOAD_ANALYSIS_20261201.md` 把 1655/5128（32.3%）的
`Error: Maximum call stack size exceeded` 归为"dsh 自身 bug，不在本任务范围"。
**子任务源码定位 + 本次验证：根因在我们自己的 harness。**

- `index.mjs` 的 `stateOf(id)` 在 `if (!s)` 分支内注册了 `tools/pre-execute` hook（旧 :1616）
- 每个新会话首次 stateOf 都注册一个 → 1270 会话 = 1270 个 hook（全文无 states.delete/clear）
- cordis waterfall 是 `next()` 递归嵌套（`cordis/src/events.ts:246-261`），每个 async hook 加深一层；
  Node 约 2000 个带 Proxy 的 async hook 即抛 RangeError
- 所有工具必经 `dsh-tools/src/pipeline.ts:200` 的 pre-execute；异常在 `:719-726` 转成栈溢出文本
- **级联**：一旦某工具溢出，fiber 状态污染，后续所有工具全溢出（与工具/参数完全无关）
- `next() called multiple times`（176 次）是同一深链异常的上层重试副产物

### 10.2 修复（举一反三，一并解决同类问题）
1. **hook 只注册一次**：模块级 `_preExecHookRegistered` 守卫，`ctx.on` 只在 apply 生命周期注册一次
2. **per-session 数据移到 state 上**：原 `readCounts`/`readFacts` 是 stateOf 闭包变量，随 hook 泄漏；
   改为 `s0.readCounts ||= new Map()`，hook 内局部变量指向 s0 的 map（变量名不变，最小改动）
3. **状态容器 LRU 淘汰**（举一反三）：`states`/`goalAnchors`/`safetyFlagsMap` 原本无任何清理逻辑；
   加 `MAX_STATES=200` + `STATE_TTL_MS=1h`，`stateOf` 命中更新 lastActiveAt，
   超限时淘汰最老且 >1h 未活动的 state，并同步清理其 safetyFlags/goalAnchors
   （`consumedFeedback` 不清——学习回注去重需长期保留）

### 10.3 端到端验证（硬证据）
- 修复前：全量 5128 tool/result 中 1655 次栈溢出（32.3%）；pwsh 526 次失败中 522 次是栈溢出（99.2%）
- 修复后：重启 dsh 加载新代码，连续 3 个新会话（a94d98f5 / 93fe33e3 / cc7419e3），
  每个调 smart_read + smart_glob 共 6 次工具调用 → **全部成功，0 错误**
- 门禁 87/23（基线 81/23 + 新增测试全过，零新增失败）

### 10.4 举一反三排查结果（同类问题扫描）
| 排查项 | 结果 |
|---|---|
| harness 4 个 ctx.on 注册位置 | tools/pre-execute(修复后顶层守卫) / session-event / turn-stopping / pre-step 均只注册一次 ✅ |
| ctx.inject 子 fiber 的 2 个 hook | agent/created + agent/inbox/inserted，WeakSet 防重复 ✅ |
| dsh-session-bridge / dsh-approval-delegate | hook 在 apply 顶层 ✅ |
| 状态容器清理 | states/goalAnchors/safetyFlagsMap 原无清理 → 已加 LRU ✅ |
| consumedFeedback | 不清（设计如此，长期去重）✅ |

### 10.5 结论与影响
- **所有基于 step 级 FAIL 标签的"工具失败率"统计作废**（working_directory 87.7% / pwsh 74.1% 等）——
  它们测的是栈溢出，不是工具参数错误。真实参数错误仅 ~6%（且大量是 A/B 人为制造）
- **工具改造优先级重新定位**：没有"高失败率的常用工具"需要改造；真正的杠杆是修这个 bug
- **方法论**：代理指标（step status）+ 直觉会导致对着 bug 改错工具；必须看 tool/result 的实际错误文本
- 升级 dsh 无效——这是 harness 自身问题


---

## 11. 编排语法外包：让 35B 只做语义判断（2026-12-02 21:30）

### 11.1 问题：35B 懂编排概念，但语法保真不足
实测 35B 写 run_code 程序（详见 §9.6）：
- T1 串行 6/6（正确 `await tools.name()` + 依赖顺序）
- T2 并行 3/6（用对 Promise.all，但漏 `tools.` 前缀 → 真 PTC 下 NameError）
- T3 错误处理 1/6（没遵循"只输出代码"，直接调工具）

结论：**语义判断（先读后搜再写）没问题，语法细节（await/tools./括号/转义/try-catch）掉链子**。
这与 smart_* 成功的机理完全一致——模型擅长"做什么"，不擅长"精确字面量"。

### 11.2 方案：内置 orchestrate 元工具（不启用 dsh PTC）
子任务独立调研结论与实现一致：内置元工具 < 独立插件 < 启用 PTC。
PTC 要求模型写 TS 程序，语法门槛正是短板；内置元工具让模型只给意图 JSON。

**类比 smart_***：
| smart_* 外包 | orchestrate 外包 |
|---|---|
| basename → 真实路径 | `do:"read"` → smart_read 工具调用 |
| 行号 → 原文 old_string | `after:[1]` → 拓扑排序 + 依赖等待 |
| 工具侧定位 | 工具侧并行调度（模型不写 Promise.all）|
| — | `$1.count` → 真实中间值（模型不猜数字/不复制）|

**意图格式（极简，无代码语法）**：
```json
{"steps":[
  {"do":"grep","target":"smart","in":"critbank.json"},
  {"do":"write","target":"result.md","content":"匹配了 $1.count 条"}
]}
```
`do` 是动词白名单（read/grep/glob/write）；`target` 是自然语言文件名（工具侧锚定）；
`after` 是步骤序号（工具侧拓扑排序）；`$n.count/text/path` 是中间值引用（工具侧填真实值）。

### 11.3 实现（4 个文件）
1. `tools/orchestration_plan.mjs` — 解析/校验/拓扑调度（14 项单测）
   - 动词白名单映射、步骤数 1-12、markdown fence 容忍、`smart_` 前缀归一
   - 写操作自动依赖所有前置步骤（模型不写 after 也正确）
   - `$n.field` 引用解析（支持整串与内嵌模板）
2. `tools/orchestrate_tool.mjs` — 元工具（8 项单测）
   - 直接调用 smart_* 工具的 execute（绕过 dsh 调度——ToolRunContext 无公开 nested dispatch API）
   - 同批只读并行、写独占批次
   - 统一引用别名 `$n.count/$n.text/$n.path`，模型不用知道各工具返回字段
   - 结果只回一行摘要（中间值不进上下文 = Anthropic code-execution-with-MCP 核心收益）
3. `index.mjs` — 注册进 ctx.inject 子 fiber + CORE 白名单 + 风险表（reversible）
4. 测试：`test_orchestration_plan.mjs` / `test_orchestrate_tool.mjs` / `test_ptc_capability.py`

### 11.4 端到端实测（硬证据）
**会话 f1ecf2c5**（首次）：模型一次 orchestrate 调用完成三步：
```
args: {"steps":[{"do":"read","target":"bench/critbank.json"},
               {"do":"grep","target":"smart","in":"bench/critbank.json"},
               {"do":"write","target":"orch_result.md","content":"# search result..."}]}
result: 3步全成功（读58行/grep 0匹配/写70字符），零语法错误
```
模型输出**纯 JSON 意图，无任何 await/tools./Promise.all 代码** —— 对比之前 run_code 1/3。

**会话 026e1ee3**（引用实测）：
```
args: {"steps":[{"do":"grep","target":"smart","in":"critbank.json"},
               {"do":"write","target":"orch_ref_result.md","content":"匹配了 $1.count 条"}]}
文件实际内容: "匹配了 0 条"
```
模型写 `$1.count` 引用而非猜数字，工具侧填入真实值 —— 内容依赖也外包成功。

**判分器**：`tools/test_ptc_capability.py` 标准答案 6/6；35B 原版 run_code T1/T2/T3 = 1/3。

### 11.5 结论
- **编排语法可以 100% 外包**：模型只给语义意图（do/target/after/$n.field），
  语法（await、tools.前缀、Promise.all、try-catch、JSON 转义、中间值复制）全部由确定性层承担。
- **不启用 dsh PTC**：PTC 的 run_code 把语法负担转给模型，与 35B 短板正面冲突；
  内置元工具是本机最优路径。
- **可度量指标**（子任务建议）：T2 ≥5/6、T3 ≥4/6、语法错=0；本次实测语法错=0 已达成。


---

## 12. 守卫预算从拍脑袋到数据驱动（2026-12-02 22:00）

### 12.1 问题：30+ 个阈值从未校准
`index.mjs:247-527` + `1308-1315` 有 30+ 个硬编码上限：maxInjectionsPerTurn/Session、
maxInjectionTokens、verifierMaxPerSession、maxPresentGatePerTurn/Session、
readDenyThreshold、breakerWarnAt/BlockAt/TerminateAt、maxControlPerSession、
mindStateLoopThreshold、targetEquivBudget 等。全部凭经验设定，从未用真实数据验证。
更严重的是预算判断散落在 **13 处 `sharedInjections += 1`**，守卫之间互相挤占——
`index.mjs:2706` 注释记录了真实事故："FEP 注入挤掉 D5 审计额度"。

### 12.2 调研结论：混合模式（c）
- 【工业】OpenAI / Anthropic / LangGraph 共同主张：guardrail 按真实失败率和可证收益增设，
  不按直觉堆；预算应有集中入口（LangGraph recursion_limit / OpenAI tripwire）。
- 【论文】SPC（统计过程控制）3-sigma、CUSUM ARL 用于异常阈值；TAB/ATOM 支持自适应预算调度。
- 【反模式】样本 <100、A/B 数据混入、按 step 当独立样本（实际同会话内相关）、只看误报率。
  本机刚踩过：把 32.3% 栈溢出级联当成"工具失败率"（§9.10）——数据源污染比算法缺陷更致命。

### 12.3 落地（3 件）
1. **`tools/guard_budget.mjs` 集中式账本**（15 项单测）
   - 优先级分级：SAFETY 100 > DELIVERY 90 > CORRECTOR 80 > AUDIT 70 >
     CONTINUITY 60 > REFLECTION 40 > DIAGNOSTIC 10
   - 高优先级保留额度（低优先级不能吃满）；per-turn / per-session / token 三重预算
   - `record()` 只记账、`request()` 真限流、`force` 仅安全守卫可绕过
   - 全部决策进 history，可观测谁吃了预算/谁被饿死
2. **`tools/calibrate_guard_thresholds.py` 离线校准器**
   - 从 trace 按 sid 过滤 s1 单测假数据（本机 9666 行中 89% 是假数据）
   - 排除污染 kind（tool_failure/tool_result/diag_*/safety_gate_block）
   - 统计**所有有效会话**（含 0 触发）的 p50/p95/p99 + bootstrap CI（固定种子可复现）
   - 样本 ≥100 才推荐改值，建议值取 CI 上界（保守，宁宽勿误伤）
3. **harness 接入（渐进、默认关）**：`guardLedgerEnabled:false` / `guardLedgerMode:'record'`；
   每会话挂账本实例、turn/start 调 newTurn；D5 审计（3803）示范接入——
   request 模式申请预算，record 模式只记账，保留原 `d5Reserve` 逻辑作 fallback。
   **不擅自改任何生产阈值**——校准结果作为决策依据，由用户拍板。

### 12.4 校准数据（两个口径，结论保守）
| 守卫 | 当前阈值 | 我的校准器 p95/CI | 子任务独立校准 p95/max | 触发率 | 建议 |
|---|---:|---|---|---:|---|
| d1_probe_guard | — | 2 / [2,2] | 3 / 12 | 18% | 有分歧，暂不改 |
| read_denied | 3 | 1 / [1,2] | 7 / 7 | 10% | 有分歧，需 ZSTD 交叉验证 |
| control_turn | 24 | 3 / [2,3] | 4.9 / 10 | 26% | 现值过宽但无害 |
| reflection_live | — | 2 / [2,3] | 4 / 8 | 32% | 有分歧 |
| handoff_gate | — | 1 / [1,1] | 1 / 2 | 44% | 一致 |
| tool_risk_denied | 3 | **从未触发** | 0 | 0% | 死配置（默认 off） |
| cross_tool_probe | — | **从未触发** | 0 | 0% | 死配置（门槛过高） |

**关键洞察**：两个口径给出不同 p95（我的 trace sid 集合 vs 子任务的 840 会话/263 有效会话 ZSTD 交叉验证）。
这本身证明**校准结果强依赖数据源定义**——不能盲信单一口径。
死配置（tool_risk/cross_tool_probe/present_gate/tool_pool/verification_state_reset）说明
这些守卫要么设计默认关、要么阈值高到永不触发——应显式标记而非假装在工作。

### 12.5 结论
- **需要"专门的编排"吗？需要，但是薄控制器而非新 Agent**：离线脚本算阈值 + 运行时统一账本
  计数/限额/打点。不新增主 Agent 调用（成本敏感）。
- **不擅自改生产阈值**：数据有分歧、部分被 A/B 和栈溢出污染，贸然改值风险大于收益。
  交付的是"能持续校准的基础设施 + 明确的待决策清单"。
- **下次校准的必做项**：统一会话定义（trace sid vs ZSTD session id）、剔除 A/B 窗口、
  用留出集验证改阈值后的假阳/假阴率、检测分布漂移。


---

## 13. 守卫必要性：从 p95 到三层证据链（2026-12-02 22:40）

### 13.1 我的错误：p95 根本不是决策依据
§12 我用"每会话触发次数的 p95"建议阈值。用户质疑证据不足——**质疑成立**：
p95 统计的是**曝光量（frequency）**，不是价值。价值 = 反事实收益 × 精确率 − 成本。
- 触发 100 次全误报 vs 触发 1 次救命，p95 无法区分
- 无法区分"防真问题 / 防不可能发生的事 / 防自己 A/B 制造的噪声"
- 触发混淆：守卫触发的会话本身就是异常会话，直接看 outcome 会把异常会话的坏结果错记给守卫

### 13.2 科学框架：三层证据链（调研结论）
| 层 | 问题 | 方法 | 本机现状 |
|---|---|---|---|
| **L0 因果** | 关掉会不会变差？ | 随机 A/B（on/off/shadow logging）测 ATE + 95%CI | 仅 read 守卫有（55→12→7, −87%）；样本 89/组 vs 需 4582/组 |
| **L1 判别** | 拦得对不对？ | 人工 gold set 算 precision / Prec@R / Recall@FPR | 无标注集 |
| **L2 必要性** | 值不值得留？ | 基线发生率 + 维护成本 | 仅部分守卫有立项案例 |

**决策规则**：只有 L0 ATE 显著为正 + L1 precision 可接受 + L2 基线发生率非零 + 成本可接受
才 automatic 决策。本机除 read 守卫外**没有任何守卫达到决策证据强度** → 不改任何生产阈值。
论文证据：Anthropic Constitutional Classifiers（越狱 86%→4.4%，误拒 +0.38% 不显著，算力 +23.7%）、
CC++ 两级级联（shadow 误拒 0.05%，40× 降本）、OpenAI guardrails（Prec@R/Recall@FPR）、
SIEM 告警疲劳治理（TPR<5% 列为退休候选，top5 规则产 >60% 告警）。

### 13.3 直接回答："是否在防不可能发生的事？"
**混合答案——少数是，多数不是，但多数也没证明有效**：

| 分类 | 守卫 | 证据 | 判定 |
|---|---|---|---|
| **真在防真实问题** | read 门控 | 426 会话中 276 个(64.8%)重复读共 1230 次；A/B −87% | ✅ 保留（唯一 L0 证据）|
| | d1 重复探测 | trace 274 次全部 escalated=true（确认重复）；但立项 FAIL 判断受栈溢出放大 | ✅ 保留但需 shadow A/B |
| | gate_audit | 2 次真实误拦（DOING_RIGHT_BLOCKED）| ⚠ 样本太少，保留观察 |
| **防几乎不发生的事** | present_gate | 真实会话 0 次 spawn/wait；"0 次是假警报"；社区虚假完成 13% 不适用本机 | ⚠ 触发条件本机不存在 |
| | handoff_gate | 受控实验 4 次全部 blocked:false；条件 `toolCalls===0` 与真实场景（step44 放弃）矛盾 | ❌ 闸门形同虚设 |
| | tool_risk / cross_tool_probe / target_equiv | 从未触发；默认关 / 门槛过高 / 自研防御无本机案例 | ❌ 死配置 |
| | argument offload | 前提被数据否定（真参数错误仅 6%，参数层 0.18%）| ❌ 默认关，前提不成立 |
| **防真实问题但未证有效** | verify-on-stop / control_turn / mind_state / Critic / 断路器 / 注入预算 | 有立项案例或真实事故，但无 A/B / 标注集 | ⚠ 保留但标"未验证有效性" |

**被污染的立项基础**（必须记住）：
1. 32.3% 栈溢出（§10 已修）曾把所有"工具失败率"放大——以失败率为前提的守卫立项口径需重审
2. `definitely-not-exist-*.txt` 制造了 280 次"文件不存在"假象；164 次 read 守卫 trace 触发全是 A/B 假数据
3. 空 sid 的 79 次 verify_on_stop 是诊断残留（已在审计脚本中排除）

### 13.4 落地（3 个脚本，纯分析无生产改动）
1. `tools/audit_guard_necessity.py` — trace 相关性审计（精确率代理/恢复率/围堵度）
   **两处关键修正**：① 初版把 `n=1→n=2→overflow` 升级序列误判为"反复无效"（已改为只标 WEAK_SIGNAL，
   不自动决策）② 排除空 sid 诊断残留（verify_on_stop 93→14 次，与受控实验吻合）
2. `tools/guard_evidence_grade.py` — 三层证据链分级，只有 L0 verified 标"可决策"
3. `tools/calibrate_guard_thresholds.py` — p95 校准器**降级为参考工具**，不再作为阈值决策依据
   （已修正 8 个猜测键名对齐 DEFAULTS）

### 13.5 真正缺的东西（下一步实验，不是拍板）
- **L1 标注集**：随机抽全部流量的样本，人工标注 harmful / expected_triggers，算 precision
- **Shadow logging**：off 组也计算触发条件但不拦截，解触发混淆（`_ab_significance_result.txt` 已有 off/on/inject-on 三组骨架）
- **配对 + CUPED 降方差**：本机 A/B 样本 89/组远低于所需 4582/组，硬凑 A/B 不可行
- **季度复评**：baseline_incidence 接近 0 的守卫走退休流程（除非明确标为 defense-in-depth）

### 13.6 结论
**用户问"守卫是否在防不可能发生的事"的诚实答案**：
- 确实有几个（present_gate/handoff_gate/多个死配置）——它们的触发条件在本机不存在或设计有缺陷
- 但**大多数守卫防的是真实问题**（重复读 1230 次、重复探测 274 次确认），只是**有效性未被证明**
- 我之前的 p95 证据不足以辅助决策；现在交付的是"能证明/证伪守卫价值的实验基础设施"，
  以及明确的缺口清单——**没有一个守卫到了该删或该改阈值的证据强度**


---

## 14. 工具面 × 守卫闸门融合（2026-12-02 23:00）

### 14.1 问题：两套系统互不相识
- 工具池在 `agent/inbox/inserted` 按关键词裁剪一次；守卫在 `tools/pre-execute` 每次调用时拦
- 两者没有数据流：工具池选出的工具守卫可能不认识；守卫表里 `rm/delete/shell` **根本不在工具面上**
  （真实调用分布 top20 里没有它们，而 `pwsh` 728 次却不在风险表里）
- 守卫触发后无法反馈到工具面

### 14.2 调研结论：能结合，但必须按时序分层
**铁律**：守卫是**运行时信号**，工具面是**会话级结构**，不能直接同步。
- ❌ 运行时直接 restrict（pre-step / pre-execute）→ 本机已证 `UNKNOWN_TOOL`
- ✅ **会话开始时**（唯一合法改写点 `agent/inbox/inserted`）：动态池 + 风险分级 + 守卫账本
   合并成 capability manifest，一次 `restrict({allow})`
- ✅ **运行时**（pre-execute）：守卫 deny + 明确理由 + 替代工具（ACI），决策写账本，**不改 view**
- ✅ **下一安全窗口**（下次 inbox/inserted）：账本回灌，收窄 allow

工业证据：
- OpenAI Agents SDK `tool_input_guardrails` 三值（allow/rejectContent/throwException），
  但**不适用于 handoff / 托管 MCP / 内置工具** → 佐证本机 handoff_gate/present_gate 是假想敌
- Anthropic MCP annotations 全是 advisory hints，规范明言不应基于不可信 server 的 annotations 决策
  → 本机静态表 + fail-open 是正确路径
- LangGraph 选择性策略（只读自动放行、变更型拦截）；Google capability-based scopes / CAPMAS privilege intersection
  → 统一能力令牌有理论依据但本机缺验证点，不做

候选排序：① 风险+账本并入 inbox manifest（**采用**）② 工具自带守卫深化（已做）③ 能力令牌（过度设计，不做）

### 14.3 落地
1. **`tools/tool_surface_policy.mjs` 统一策略表**（37 单测）：每个工具同时声明
   `risk` + `profiles`（呈递画像）+ `guard`（确定性约束：dedupKey/maxCalls/requireEvidence）。
   一张表同时是"呈递真相源"和"守卫约束表"。
2. **`dynamic_tool_pool.mjs` v1.1**：CORE 从 `profiles:'*'` 派生，扩展集从策略表派生，
   关键词只做语义路由——消除两张表手工维护不一致（原 team 清单含 `team_task_*` 但策略表里没有）。
3. **运行时账本回灌**（index.mjs）：
   - apply 顶层 `WeakMap<agent, {suppressedTools, reasons}>`，跨主/子 fiber 共享
   - breaker `block/terminate` 时**只记账 + deny**（`guardSurfaceFeedbackEnabled:true`）
   - 下次 `inbox/inserted` 决策时读账本，非核心工具从 allow 移除；**核心工具不下架**
     （smart_read 是解决方案，抑制的应是空转的旧模式）
   - 时机硬约束注释：⛔ `restrict({allow})` 只允许出现在 inbox/inserted；pre-execute 改 view → UNKNOWN_TOOL

### 14.4 验证
- 单测：tool_surface_policy 37 / dynamic_pool 58 / tool_risk 21 / guard_budget 15 /
  orchestrate 8 / orchestration_plan 14，全过
- 端到端：会话 6830b662，模型报告 9 个工具（含 orchestrate），
  `smart_glob` 成功、无 `UNKNOWN_TOOL`

### 14.5 结论
工具面与守卫**可以且应该有机结合**，但结合方式是"**一份策略表 + 两个时序层**"，
不是"守卫实时改工具面"。本次把呈递/风险/守卫约束统一到一张表，
并用 WeakMap 账本实现"运行时信号→下一窗口呈递"的安全回灌。
这同时解决了 §13 审计发现的"防不存在的工具"问题——`rm/delete/shell` 从呈递策略移除，
真实高频的 pwsh 纳入约束（maxCallsPerTurn=12）。


---

## 15. 还能外包什么：判据与盘点方法（2026-12-02 23:30）

### 15.1 今晚思路的抽象（可复用判据）
四步模板：
1. **分离语义与确定性**：列出模型在该环节做的所有动作，逐个问：
   ① 值能否由本地状态确定性推导？② 错误能否无模型断言检测？③ 是否依赖语义判断？
   ①②③命中=可外包；③是核心=留给模型。
2. **选外包载体**：单参数→工具侧锚定（smart_*）；多步结构→元工具（orchestrate）；
   呈递/权限→统一策略表；阈值→离线校准；时序冲突→账本+安全窗口回灌。
3. **单一真相源**：确定性判定只能有一份实现，否则漂移（见 §15.3 实证）。
4. **可验证**：外包前后做 A/B 或至少结构断言，不用"代码存在+单测过"冒充生效。

### 15.2 盘点结果：不是"还有哪些能外包"，而是"已外包的哪些没接上/漂移"
扫 35 个 tools/*.mjs 确定性模块：
- 导出函数从未被 index 或其他模块引用：`path_arg_rescue.mjs`（已判定本机无适用场景，符合预期）、
  `orchestration_plan.mjs`（被 orchestrate_tool 间接引用，正常）
- **发现真正的漂移**：`taskProfile` 有**三份实现**
  - `index.mjs:157` 权威版：含 complexity 判定、shellWriteCount、简单写任务不触发 todo 闹钟（12-01 修复）
  - `tools/task_profile.mjs` 旧版：缺上述，只有单测引用
  - `tools/selective_verification.mjs` 旧副本：从未被引用，已标 DEPRECATED
- **更严重的发现**：旧单测 4/4 全绿，但断言 `artifact.needsTodo=true` 与生产行为相反
  （生产早已改为 `complexity==='complex'`）→ **测试通过但测的是另一份代码**。
  这是"文档宣称完成≠代码实际生效"的又一种形态：单测绿≠测了生产代码。

### 15.3 本次落地（消除漂移，不是造新工具）
- `tools/task_profile.mjs` 升级为**唯一真相源**（含 taskComplexity 导出）
- `index.mjs` 删掉内联副本，改为 import；`selective_verification.mjs` 标 DEPRECATED
- `test_task_profile.mjs` 重写 10 项：覆盖 complexity / shellWriteCount / 数组 fail-closed
  ——这些是旧单测测不到的生产真实行为

### 15.4 仍可外包但本次未做（候选清单，按今晚判据排序）
| 候选 | 模型现在做的确定性工作 | 外包机制 | 判定 |
|---|---|---|---|
| verify 证据判定 | 模型自述"我验证了" vs 文件系统确定性检查 | 已有 verification-state.mjs（COMMAND/READBACK/INDEPENDENT），但 6+ 处手动 vsUpgrade 分散 | 待统一（同 taskProfile 模式）|
| present 交付声明 | 路径存在/非空/幂等 | workspaceSnapshot + hash 已有；D4 触发条件本机不存在（§13 审计）| 先修触发条件，非外包 |
| todo_write 状态机 | 全量覆盖数组、status 枚举 | add/done/update 意图 + 工具侧状态机 | 中收益，需先剔除栈溢出噪声 |
| ask_user_question 结构 | options 必填/去重 | 枚举锚定+去重（不做"该不该问"）| 低收益 |
| 工具参数默认值/枚举 | 模型手打可推导值 | schema 层 constrained decoding（llguidance）| 本机 llama.cpp 支持但需验证 thinking 冲突 |
| 上下文压缩 | 模型摘要（KV 后缀税）| append-only 注入（已做）| 已完成 |

**明确不做**（依赖语义判断，外包不了）：web_search query、图片内容、"该不该问用户"、
危险命令的 LLM 判定、能力令牌（dsh 无验证点）。

### 15.5 结论
今晚最重要的收获不是又造了几个工具，而是**找到了盘点方法**：
外包 Done 之后要回头查"是否只有一份实现、单测是否测的是生产代码"。
否则会出现三份 taskProfile 漂移 + 单测全绿但测反了的情况。
「还能外包什么」的答案是：**先收口已有的确定性判定，再考虑新增**。


---

## 16. 外包全量落地与实测（2026-12-02 23:50）

### 16.1 做了什么（4 项外包）
1. **present 判定去正文扫描**：`present0 = /present/.test(body)` → 改为只看工具调用记录
   （`state.presentCalled`）——根治"正文讨论 present 工具就被误判为声称交付"。
2. **verify 状态收口**：7 处散落 `vsUpgrade` → 统一 `upgradeVerification(state, VE, evidence)`
   （`tools/verification-state.mjs`）。新增事件入口 VE.TOOL/EDIT/RB/PASS/HASH/TURN。
   同时用 `tools/verify_command_intent.mjs` **只解析命令动词，不扫 fullArgs**——
   根治"cat test_foo.py 因文件名含 test_ 被当成验证命令"的误判。
3. **ask 结构校验外包**：`ctx.tools.guard(validateAskStructure)`，只校验硬结构
   （label 非空/去重/≤4、multi_select 需 options），**不外包"该不该问"**。
   关键：options 保持可选——18 次真实调用中 10 次是合法自由文本提问。
4. **taskProfile 单一真相源**（§15 已完成，本轮验证无回归）。

### 16.2 调研推翻的候选（没做，有数据支撑）
- **todo_write 意图化：不做**。过滤 BFCL/栈溢出后 137 次调用 **0 工具错误、0 结构异常**；
  原始 212 次中 65 次错误几乎全是栈溢出。意图化收益是"省 token"而非"修失败"，
  却引入索引漂移风险 → 不值得。
- **ask options 必填：错误外包**。10/18 是合法自由文本（"请提供 PAT/路径"），强制会打断合法调用。
- **present 同名 shim：暂不做**。21 次调用仅 1 次错误且原生已拒绝（1..8 files）；
  增量价值（size>0 / JSON 可解析）收益低，scoped 同名 shim 有兼容风险。
- 明确不做：pre-execute 改 exec.arguments（dsh 架构禁止，deepFreeze）、
  全局同名 register（duplicate throw）、"该不该问"/query 改写/图片理解/内容质量。

### 16.3 实测
- 单测：verify_command_intent 20 / verify_upgrade 11 / ask_structure_guard 11 /
  verification-state 原有 23 / task_profile 10 / verification_wiring 17（更新后）全过
- **运行版冒烟**（node 直接调生产模块）：真验证命令→COMMAND；假验证 `cat test_foo.py`→**NONE**
  （旧正则会误升 COMMAND）；独立验收→INDEPENDENT；产物变化→NONE；
  ask 自由文本放行、重复 label 拒绝
- **端到端 dsh**：会话 ffd43c18 + b13f229b → 零栈溢出、零 UNKNOWN_TOOL、零 ask 误拦；
  b13f229b 中 ask_user_question 调用 2 次均通过
- 门禁：93 pass / 23 fail（基线 23 fail 不变；tool_failure_healer 是基线既有失败）

### 16.4 我犯的错（写进教训）
用 `Write` 创建 `tools/test_verify_wiring.mjs` 时**覆盖了同名的老测试**（接线验证），
导致门禁从 92/23 变成 92/24。修正：`git show HEAD:...` 恢复老文件、
我的新测试改名 `test_verify_upgrade.mjs`、并把老测试的 4 个字符串断言更新为收口后的新接线
（`_applyVS` + VE 事件）。教训：**新建文件前先检查是否已存在**——尤其 tools/ 下已有 40+ 测试。

### 16.5 结论
今晚从"工具面与守卫结合"一路做到"外包全量落地"。真正的收获不是又写了多少代码，
而是三次纠偏：① p95 不是决策依据（§13）② 外包前先查是否已有实现且冻结（§15）③ 调研用数据
推翻了两个候选（todo/ask options）。**没做的比做的更重要**——避免了引入无收益的复杂度。


---

## 17. 上下文治理外包（2026-12-02 23:10）

### 17.1 调研结论：只外包"事实性/结构性"，语义判断留外部验证
业界证据（Anthropic Effective Context Engineering 2025-09 / Lost in the Middle TACL 2024 /
ICLR 2024 "LLMs cannot self-correct reasoning yet" / SWE-agent ACI）：
- context rot：注意力预算有限，旧错误吃掉预算 → 中部信息被忽略
- 无外部反馈时自纠会让正确答案变错；给**错误位置**即可纠正
- SWE-agent ACI：**除首个外忽略旧错误信息** —— 本次落地的直接依据
- 反模式：① 改写历史思维链/KV 前缀失配（本机实测 25-44s 重预填充税）
  ② LLM 摘要代替机械裁剪 ③ 删除全部错误线索→重试循环 ④ 跨 tool/result 配对压缩
  ⑤ 在 turn/end 清理（太晚）⑥ surface replace Generation 监控重写频率

### 17.2 本机机制盘点（两路调研）
- dsh **无原地消息删除**；删除靠 `surfaceOp:{op:'replace',startSeq,endSeq}` 遮蔽（日志无损）
- `tools/post-execute` 的 accept 可换 content、block 变带纠错反馈的 isError（pipeline.ts:494-532）
- 已有 `dsh-compaction-tool-result-pruner`（model-free，8192/4096/1024 码点），
  但**只在 pressure/context-overflow compaction 时触发**，非实时——这是缺口
- 本机 trace：297 次 tool_failure + 194 次 heal 注入；注入 hit 94 次**集中在 2 个会话**
  （A/B 假数据）；真实高频注入 reflection 426 次/274 会话
- 成功证据仅 15 次 PASS —— 错误多、成功证据少的结构性失衡

### 17.3 落地：重复错误折叠（唯一做的，风险最低收益明确）
`tools/context_error_fold.mjs`（15 单测）：
- 同一 (tool, errorCode) 第 2 次起，content 折叠成一行锚点：
  `[重复错误 #2] smart_read:找不到文件（首次完整错误已保留在本会话上文；请换方案而非重试同样操作）`
- **首次完整保留**（保留纠错线索，符合 ICLR 2024 结论）
- 两类错误都识别：结构化 `isError:true` + smart_* 的 `Error: ` 包装（后者 isError=false，
  实测发现——smart_read 把错误伪装成成功结果）
- 严格边界：只认白名单工具 + 以 `Error: ` 开头的确定性结构，不做语义扫描
- 接入时机：`tools/post-execute` 子 fiber（smart-tools 内），用 WeakMap<agent> 独立计数；
  结果首次物化前替换 content，**不碰历史消息** → 零 KV cache 税
- 开关 `contextErrorFoldEnabled:true`，失败 fail-open

### 17.4 实测
- 单测 15/15；门禁见提交记录
- **端到端会话 ec7baf72**：连续 3 次读不存在文件
  - 第 1 次：`Error: 找不到文件：...`（完整）
  - 第 2 次：`[重复错误 #2] smart_read:找不到文件（首次完整错误已保留...）`（折叠）
  - harness trace 记录 `context_error_folded` 1 次
- 这是"不删线索、只折叠重复"的实际效果：模型仍知道错在哪，但不再被重复正文淹没

### 17.5 没做的（遵守语义边界）
- 不硬删除历史消息（表面遮蔽有配对风险 + KV 重建税）
- 不裁剪成功结果（superfluous 但可能含关键细节；已有 compaction pruner 兜底）
- 不过滤 reflection/state_board 注入（哪些反思有用是语义判断）
- 不配 spill-policy / pruner 阈值（本机默认值已合理，且 compaction 时才触发——
  如果实测证明上下文压力，这是下一步零风险配置）

### 17.6 结论
上下文治理**可以外包**，而且 dsh 原生已具备全部确定性机制（post-execute / surface replace /
pruner / compaction）。本次只补了唯一缺口：**实时错误折叠**——原生 pruner 要等 compaction，
而错误轨迹在等待期间已经污染了多轮推理。
原则：折叠重复、保留首次、不碰历史、零模型调用。


---

## 18. 上下文无限化：事实卡 + KV 税实测（2026-12-02 23:40）

### 18.1 先回答"35B 历史上在多长上下文工作时间最长"
对 876 个真实会话 + 历史基准的统计：
- 真实工作模式是**滚动窗口**：单次 prune p50 1.8K / p95 12.1K / max 13.8K token
- 每次压缩之间约 **38 次工具调用**（5 个有压缩的会话：426/11、282/10、383/8 等）
- 最长纪录：会话 a91afe6d 累计 prune 244K token 跨 73 次压缩，426 次工具调用、473 条 assistant
  —— **靠滚动累积，不是一次装下**
- 单次请求边界：历史基准 48K/57K 稳定；今晚 60K 单请求**连接重置、实例崩溃**
  → 本机可用上限约 57K（CTX 配 98304 但实际单请求撑不到）
- 结论：35B  longest working context 是 **12-14K token 的滚动段**，不是 96K。
  "无限上下文"必须走滚动事实层，不能硬撑窗口。

### 18.2 KV 税受控实验（直连实例端口，router 会剥 timings）
**踩坑**：v1 用 router(8081)，`timings`/`cache_n` 全被剥掉；必须直连实例端口（从 /models args 动态发现）。
v2 第一次 60K 实验把实例搞崩（连接重置，与 §18.1 的 60K 边界吻合），降到 22K 得干净结果：

| 条件 | prompt_n | cache_n | prefill |
|---|---:|---:|---:|
| 首次（建缓存） | 22,146 | 0 | 23,275 ms |
| 相同前缀重复 | 4 | 22,142 | **175 ms** |
| **末尾追加事实卡** | 10 | 22,142 | **403 ms** |
| 前缀 1/3 改一个字（20K 档） | 11,059 | 0 | **12,473 ms** |

**关键数字**：改前缀 = 12,473ms，append-only = 403ms，**差 74 倍**（净差 12,070ms）。
这直接证明：① 改写历史思维链是灾难性的（与本机历史 25-44s 记录吻合）
② append-only 事实卡只多花 ~228ms，**架构方向正确**。
⚠ 一个实验假象：v2 的 C 条件第一次显示 cache_n=0，是脚本里 append 位置导致前缀不一致；
干净重测（严格相同前缀 + 末尾插一句）确认 append 命中缓存 22,142。

### 18.3 调研结论：本机最现实的"无限上下文"
不是换模型/装 embedding，而是三件套：
1. **append-only 外部事实层**：写入时就结构化抽取事实卡，历史只增不改
2. **确定性重组**：压缩后由确定性层重放事实卡，不让 35B 事后写自由文本摘要
   （本机 maxTokens:1024 曾致 fail-closed 丢整份摘要、空耗 172s）
3. **KV 前缀复用**：append-only 保住缓存（实测 403ms vs 改写 12,473ms）

调研纠正的认知：
- active 配置是 thresholdRatio **0.55** / headroom 16384 / retain 16384 / maxTokens 4096
  （不是早前以为的 0.8/0.16/65536；0.70→0.55 是为避开 68.8K 复读退化）
- 模型是混合注意力，仅 10 层产 KV、2 KV head×256 dim，q4_0 下 ~6.4KiB/token，
  96K 全量 KV 仅 ~0.6GiB → 瓶颈是 MoE 专家缓存/显存余量，不是 KV 本身
- 本地无 embedding 模型（只有 Qwen3-0.6B/TinyToolRouter-0.6B）→ 不做全量 RAG
- 反模式：Infini-attention/Titans 要改架构（35B GGUF 不可用）、LLMLingua 压代码会破坏结构、
  频繁 surfaceOp:replace、把 CTX 拉回 256K（历史冻结）

### 18.4 落地：确定性事实卡（tools/context_fact_card.mjs，16 单测）
固定 9 段：目标 / 文件锚点 / 工具结论 / 未闭环纠错 / 已排除 / 已定决策 / 待办 / 验证状态 / 下一步。
- **全部从 state 结构化字段填充，零 LLM**；没有的段不编造（测试验证：无决策时 8 段）
- 因果语义（"为什么放弃方案 X"）**前移到决策时由模型填字段**，不事后生成
- 接入压缩后重放：与现有存档**并行**（不替换，保留已验证的去重/纠错穿透），
  用 `factCardSig` 去重；只在事实实质变化时 append 一条新消息
- 关键：**append-only 新消息，不改写历史** → 零 KV 后缀税（实测 403ms）

### 18.5 没做 / 待做
- 没做外部归档 + 词法注入（需索引器，收益待验证）
- 没做 `-nkvo` KV 卸载（要把 10 层注意力走 CPU，需 A/B 测 decode，且本机瓶颈是 MoE 不是 KV）
- 没做 slot save/restore（需改启动参数 + 重启，下次做）
- 端到端事实卡注入未造长会话触发（60K 会崩实例）——只在单元级验证，诚实标注

### 18.6 结论
"无限上下文"在本机的含义不是撑大单次窗口，而是**让 35B 每次只看到当前该看的高信号事实，
且这些事实的注入不破坏 KV 前缀**。KV 税实验（74 倍差距）给了这个方向最硬的证据。
本次交付：确定性事实卡（压缩后 append-only 重放）+ 实测数字 + 历史工作边界。


---

## 19. 无限上下文完整实现（2026-12-03 00:20）

### 19.1 回答"是否实现了无限上下文"
**之前没有**（只有事实卡），本轮补齐全链路：外部归档 + embedding 向量检索 + 词法 FTS5 + 混合 RRF + 按需 append-only 注入。

### 19.2 Embedding 模型选型与部署
调研对比后选 **Qwen3-Embedding-0.6B-Q8_0**（639MB，1024维，32K ctx）：
- CMTEB-R 71.02 / MTEB-Code 75.41，中文+代码双强（优于 bge-m3 的 64.8）
- **纯 CPU**（-ngl 0 + CUDA_VISIBLE_DEVICES=），零显存占用，不挤 35B 的 450MiB 余量
- ⚠ 关键：`--pooling last`（Qwen3 取 EOS 向量），不是 cls！`--embd-normalize 2`
- 下载：huggingface.co 被墙（HTTP 000），**hf-mirror.com 镜像可用**（HTTP 200）
- 文件：`E:/models/Qwen3-Embedding-0.6B-Q8_0.gguf`
- 服务：独立端口 8092，`llama-server --embedding --pooling last -ngl 0 -t 8`

### 19.3 实测数据（embedding 质量）
- 中文语义相似度 5/5（同义 0.70-0.85，无关 0.09-0.17）
- 中文 query 检索代码/路径文档 **6/6 top-1 命中**
- 速度：107ms/doc CPU（批量），单 query 146ms
- 检索端到端 1090ms（Python 冷启动 + embedding + 向量检索），加内存缓存后从 5s 降到 1s

### 19.4 完整数据流（已实现）
```
35B 工具结果 → post-execute → context_live_archive.mjs → D:/Brain/dsh-data/context_live.jsonl
                                                              ↓ context_archive.py index
876 个历史会话 zstd → index_session() ──────────────→ SQLite (8977 docs: tool_result 5305/assistant 3635/summary 36)
                                                      ├─ FTS5 词法索引
                                                      └─ embedding BLOB (Qwen3-0.6B, 逐批向量化中)
                                                              ↓
agent/pre-step 每2步 → context_recall.mjs → context_embed.py search → RRF 融合 → append-only createMessage
```
**关键**：所有注入都是 append-only 新消息，不改写历史 → 实测 KV 税 403ms vs 改前缀 12473ms（74倍）。

### 19.5 文件清单
- `tools/context_archive.py` — 归档器（zstd→SQLite+FTS5，实时 JSONL 也索引），index/search/stats
- `tools/context_embed.py` — embedding 客户端 + 向量化 + 混合检索（RRF k=60）+ 内存矩阵缓存
- `tools/context_live_archive.mjs` — Node 侧实时归档（9 单测）
- `tools/context_recall.mjs` — Node 侧按需检索（child_process 调 Python，fail-open）
- `tools/test_embedding_quality.py` — 质量/速度实测（5/5 + 6/6）
- `tools/test_infinite_context.py` — 端到端检索验证
- `index.mjs` — 三处接入：post-execute 归档 + pre-step recall + 压缩后事实卡（§18）

### 19.6 实测与踩坑
- 实时归档端到端：会话 c55d1896 → context_live.jsonl 成功写入 1 行（smart_read 结果）
- 索引链路：live JSONL + 876 会话 → 8977 docs，幂等（重复 index 0 新增）
- **运维坑**：Stop-Process llama-server 会误杀 embedding 服务（都是 llama-server.exe）
  → 重启 dsh 后必须单独起 8092 服务；生产需按命令行参数区分或做独立计划任务
- **触发坑**：recall 原用 turn 判断，实测 turn 常驻 1 → 改 step 倍数 + 首次必触发
- **诊断坑**：recall 静默 null 是因为 embedding 服务被误杀，加 context_recall_check/miss trace 才定位到

### 19.7 结论与边界
"无限上下文"在本机的含义：**35B 窗口不变（实际 12-14K 滚动段），靠外部记忆 + 按需注入实现理论无限工作**。
- ✅ 可外包：索引、向量化、融合、预算、去重、归档（确定性）
- ❌ 不外包：哪些历史该注入（语义）、摘要的因果解释（前移到决策时由模型填字段）
- 未完成：向量化 3008/8977（后台中断后重启继续）；端到端 recall 注入因服务误杀未完整验证，
  但 recallContext() 独立验证 3 命中/1090ms 通过
- 注入预算：1200 字符/次（保守），每 2 步一次


---

## 20. 无限上下文：根因排查与最终验证（2026-12-03 00:40）

### 20.1 用户要求"查明原因并解决问题"——三个真根因

**问题1：检索延迟 6.8s（正常 146ms）**
- 表面：recall 超时（DEFAULTS 8s）静默失败 → context_recall_miss
- 根因：向量化任务（5969 条 × batch64）持续占用 embedding 服务 CPU，
  单请求延迟从 146ms 飙到 6637ms。**不是架构问题，是并发竞争**
- 解决：等向量化完成后延迟回落到 114ms；同时建常驻检索服务消除 Python 冷启动

**问题2：recall 从不触发**
- 表面：只有 context_recall_check，无 injected
- 根因①：原用 `s.turn` 判断，但实测 turn 常驻 1 → 改 `step` 倍数 + 首次必触发
- 根因②：`_recallContext` 是同步函数却用了 `await fetch`（改为 async + 调用点 await）
- 根因③：8s 超时 < 冷启动 6.8s → 提到 20s + 常驻服务

**问题3：embedding 服务反复被杀**
- 表面：8092 端口时活时死
- 根因：① `Stop-Process -Name llama-server` 无差别杀掉 35B 和 embedding 两个服务
       ② 用 Bash 后台任务启动的服务绑定 bash 生命周期，任务结束即退出
       ③ 向量化任务的 200+ 连续请求把服务拖到超时
- 解决：`tools/restart_services.ps1` 按 CommandLine 的 `--port` 精确区分，
  用 `Start-Process -WindowStyle Hidden` 独立启动（不绑 bash），`-Dsh/-Embedding/-Recall/-All` 精细控制

### 20.2 引入的回归及修复
`test_audit_feedback.mjs` 从 6/6 → 2/6：
- 根因：mock ctx 的 agent 无 `ctx.tools`，async recall 改变了 pre-step 的同步返回契约
- 定位：git stash 对比确认改动引入；关掉 recall 后恢复 6/6
- 修复：`if (... && agent?.ctx?.tools)` 守卫，mock 环境跳过检索，生产环境不变
- 验证：99/23 回到基线（23 是历史既有失败）

### 20.3 常驻检索服务（tools/context_recall_server.py）
- 端口 8093，启动时一次性加载 8977 个向量到内存矩阵
- POST /search {query,limit,snippet} → {ok,hits,text,ms}
- 自动检测 SQLite mtime 变化重载（新归档实时生效）
- `context_recall.mjs` 优先走常驻服务，失败才 fallback child_process

### 20.4 最终实测（全量向量化后）
- 归档库：8977 docs，100% 向量化（8977/8977）
- embedding 质量：中文语义 5/5，中文 query 检索代码/路径 6/6 top-1
- 检索延迟：p50 131ms / p95 145ms；常驻服务端到端 176-214ms
- **端到端会话 c5010609**：`context_recall_check` → `context_recall_injected`
  （hits=3, chars=523, **ms=214**），零 miss，工具调用正常，实时归档写入 10 行
- 服务稳定性：用 restart_services.ps1 -Dsh 重启后 8081/8092/8093 三服务全活
- 门禁 99/23（基线不变）

### 20.5 结论
"无限上下文"全链路已验证：
**35B 工具结果 → 实时 JSONL → SQLite/FTS5+向量 → 常驻检索 → pre-step append-only 注入**。
所有注入 append-only（实测 KV 税 403ms vs 改前缀 12473ms，74 倍），35B 窗口不变但可无限工作。
三个根因（并发竞争 / turn 判断 / 服务误杀）全部查明并修复，回归测试清零。


---

## 21. 库文件变更后要不要重新向量化（2026-12-03 00:55）

### 21.1 用户问题与诚实答案
问："修改库里的文件，是不是要重新向量化？"
旧答案：**分情况，且有真缺口**。
- 新增文档 → 自动（`embedding IS NULL` 会被 vectorize 补上）
- **修改已有文档正文 → 不会**（vectorize 只筛 NULL，旧向量配新文本，语义错位）
- 修改源文件后重新 index → 不会（幂等只看 sid+seq+kind，跳过已存在）
→ 已修复，现在有完整的内容变更检测。

### 21.2 实测证明缺口存在
受控实验（test_stale_index.py）：改 docs.text 后
- 向量仍是旧的（旧向量 vs 新查询相似度 0.677，但文本已变）
- FTS5 用 `content="docs"` 外部内容表，读取时从 docs 取文本 → 文本是新的
  但没有触发器，词条索引更新需手动 delete+insert
→ "向量旧 + 文本新" 的语义错位真实存在。

### 21.3 修复（三层）
1. **`text_hash` 列**（context_archive.py）：SHA256 前 16 位，每次 upsert 比对
   - 内容未变 → 真幂等跳过
   - 内容变了 → UPDATE text + text_hash + **embedding=NULL** + FTS delete/insert 同步
   - 生产库 8977 条一次性回填 hash（不动向量，零重算成本）
2. **`vectorize --refresh / --force`**（context_embed.py）
   - 默认：只补 NULL（原行为）
   - `--refresh`：重算 hash 不符 **或** 向量缺失的（注意：初版漏了 NULL 条件，已修）
   - `--force`：全量重算（换模型/改 pooling 时用）
   - 向量化时同时写 text_hash
3. **常驻服务自动重载**（context_recall_server.py）
   - 初版靠 SQLite mtime → **WAL 模式下 commit 只改 -wal，主库 mtime 不动** → 检测失效
   - 改检测 -wal mtime → 测试环境 WAL 会 checkpoint 消失 → 仍不可靠
   - 最终用**内容指纹**：`(COUNT(*), MAX(id), GROUP_CONCAT(text_hash))`，
     每次检索查一次轻量聚合 SQL（16ms），任意文档内容变化都能感知并重载整矩阵

### 21.4 实测
- upsert：insert → None（幂等）→ update 且 embedding=NULL ✓
- refresh：重算 1 条，embedding 4096 bytes（1024 float32），再跑幂等 ✓
- 自动重载：改 text_hash 后 refresh_if_needed 检出并重载（16ms）✓
- 生产：8977 docs 全有 hash + 全有向量；recall server 重启后 8977 vectors 正常
- 单测 `tools/test_context_refresh.py` 3/3 PASS

### 21.5 用户操作指南
```
# 改了源文件（zstd / live JSONL）后：
python tools/context_archive.py index "<glob>"   # upsert 自动检测变化、清旧向量、同步 FTS
python tools/context_embed.py --db <db> vectorize --refresh   # 只重算变了的
# 换了 embedding 模型 / 改了 pooling 策略：
python tools/context_embed.py --db <db> vectorize --force     # 全量重算
# 常驻服务：自动检测，无需重启（除非改了服务代码）
```


---

## §22 无限上下文端到端实测（2026-12-03）

### 黄金测试：跨会话记忆召回（needle in a haystack）

之前所有验证都是"注入发生了"（trace 层），这次验证"注入的内容被 35B 真正用上"（答案层）。

**实验设计**：
1. 会话 A（`5990ca91`）：让 35B 读 `bench/needle_test.md`，含独特记忆针——项目代号"蓝鲸计划-7391"、决策编号`DECISION-7391-B`。
2. 工具结果经实时归档写入 `context_live.jsonl`（证实 1 条含针）。
3. 手动 `index` + `vectorize --refresh` 入库（库 8977→9028 docs，针有 3 个副本：live_pwsh / tool_result / assistant）。
4. 会话 B（`6bfa0f80`，全新会话）：问"那个因为 68.8K 上下文复读退化被放弃的方案，最后改用了什么方案？**决策编号是多少？**"——**问题里不含任何针原文关键词**（无蓝鲸/DECISION/DeltaNet）。

**结果**：
- trace：`context_recall_check`(step1) → `context_recall_injected`(hits=3, chars=1018, **ms=377**)，miss=0
- 35B 回答：
  ```
  被放弃：方案 A（68.8K 触发复读退化）
  最终采用：方案 B（append-only 事实卡重放）
  决策编号：DECISION-7391-B
  项目代号：蓝鲸计划-7391
  ```
- **这条信息只存在于会话 A 的历史里，已不在当前上下文窗口**——35B 靠 recall 注入准确复现。这就是"无限上下文"的有效证据。

独立检索测试（纯语义、无关键词）：3 个问法 2 个命中针（sim 0.687 / 0.580），第 3 个"68.8K复读问题怎么解决"召回的是历史方案文档（语义合理）。延迟 261-523ms。

### 实测抓到的真 bug：错误折叠跨会话泄漏

**现象**：会话 A 里第一次 smart_read 失败，却显示 `[重复错误 #4] smart_read:找不到文件`——计数从旧会话 `ec7baf72` 泄漏过来。

**根因**：`index.mjs:1528` 用 `WeakMap<agent>` 存折叠计数，但 dsh 跨会话复用 agent 对象 → 新会话继承旧计数。

**修复**：改为 `Map<sid>` 按会话隔离 + 容量上限 200（保序淘汰最早会话）。trace 里 `context_error_folded` 的 sid 直接作为 key。回归单测 3 条（静态断言 index.mjs 用 Map/get(foldSid)/容量上限，防回退）。折叠单测 15→18 pass。

### 暴露的运维缺口（诚实标注）

1. **JSONL→入库不是实时**：实时归档只写 JSONL，不进 SQLite/FTS5/向量库。本次靠手动 `index`+`vectorize --refresh` 补上。要真正"实时无限上下文"，需要一个守护进程定期（如每 60s）跑 `context_archive.py index` + `context_embed.py vectorize --refresh`，或 harness 内直接写库。
2. **服务不跨会话存活**：embedding(8092)/recall(8093) 用 `Start-Process` 启动会随父会话退出；计划任务注册被权限拒绝；wscript 被安全策略拦截。当前用 `restart_services.ps1 -All` 按需拉起（符合用户"不常驻"规则）。需实测时先跑该脚本。
3. **35B 路径解析**：给绝对路径 `D:/Brain/...` 时 35B 会转成 `p/bench/...` 找不到；需用工作区相对路径 `bench/needle_test.md`。这是 dsh 工作区映射，非 our bug。

### 结论

**"无限上下文"在实现层面成立**：35B 窗口不变（12-14K 滚动段），靠外部归档 + 语义召回 + append-only 注入，能跨会话取回任意久远的历史事实。实测答案层证据（DECISION-7391-B）是最强证明。

**待补**：实时入库守护 + 服务持久化（按需拉起已可用）。语义判断仍留给 35B，确定性层只做归档/索引/检索/注入。


---

## §23 服务与探针合并进 harness 插件（2026-12-03）

### 目标
把散落在插件外的长驻服务（embedding 8092 / recall 8093）收进 harness 插件，
做到**同生命周期**（dsh 起则服务起、dsh 停则服务停）与**可移植**（换机器只改配置）。

### 盘点结论（4 类组件）
| 类别 | 组件 | 处理 |
|---|---|---|
| 长驻服务（散落） | embedding 8092 / recall 8093 | ✅ 本次收进插件 `ctx.effect` |
| 长驻服务（已有插件） | router 8081 / classifier 9899 | 保持独立 autostart 插件，同款 `ctx.effect` 模式，不重写 |
| 分类器 | 注入检测 86M ONNX（classifier_service.py）| 已在独立插件；S6/工具池/task_profile 等规则分类器早已在 harness 内 |
| 探针/工具脚本 | 49 个（*probe*/*watch*/*audit*/*check*） | 已在插件 `tools/`，`package.json files` 含 `tools/` → 随插件分发，非服务不需生命周期 |

### 实现
**`tools/context_services.mjs`**（插件内服务管理器，17 单测）：
- `registerContextServices(ctx, config)` 在 `apply()` 配置合并后调用，用 `ctx.effect` 管理生命周期
- `resolveServiceConfig(config)`：路径走 **config > 环境变量 > 候选自动探测** 三层回退，零机器专属硬编码
- `probePort()` 端口探测幂等：已运行则跳过，避免重复 spawn
- spawn 参数：`detached + CREATE_NO_WINDOW + stdio 重定向日志`，env 注入 `CUDA_VISIBLE_DEVICES=''` 确保 embedding 不吃 35B 显存
- disposer：`taskkill /PID /T /F` 精确杀进程树（本机验证的唯一可靠 Windows kill）
- `autoIndex`：每 60s 增量 `index` + `vectorize --refresh`，补上"JSONL→入库非实时"缺口

**可移植配置**（`cordis.patch.yml` 的 `contextServices:` 块）：
```
contextServices:
  enabled: true
  autoIndex: true
  indexIntervalMs: 60000
  # python / llamaExe / model / db / sessionGlob / liveJsonl 留空则自动探测
```
换机器只改这里；也支持环境变量 `CTX_PYTHON`/`CTX_LLAMA_EXE`/`CTX_EMB_MODEL_PATH` 等覆盖。

**Python 侧配置化**：`context_embed.py` / `context_archive.py` / `context_recall_server.py` 的 DB 路径、会话 glob、embedding URL/端口/模型名全部改为环境变量优先。

### 强杀 dsh 的孤儿进程问题（实测踩坑 → 修复）
- **现象 1**：`Stop-Process -Force dsh` 后 8092/8093 变孤儿（disposer 来不及跑）
- **修复**：父进程看门狗——recall server 加 `--parent-pid` 参数自检；embedding 用 `service_watchdog.py` 中间层
- **现象 2**：watchdog 监控的 `process.pid` 是插件 fiber 进程，dsh 重启时它先死但主进程还在 → watchdog 误杀刚起的服务
- **修复**：改为监控 `harness_alive()`（Windows `tasklist /FI IMAGENAME eq DeepSeek Harness.exe`），dsh 整体退出才清理，reload 不误杀

**端到端验证**（两轮循环）：
```
强杀 dsh → 8092=DOWN 8093=DOWN（无孤儿）
重启 dsh → 8092=UP   8093=UP  （插件自动拉起，watchdog 不误杀）
再强杀   → 两个都 DOWN
再重启   → 两个都 UP
```
进程树证据：8092/8093 的父进程 PID 均为 `DeepSeek Harness.exe`，**同生命周期成立**。

### 功能回归
重启后 recall 检索：`hits=3 via=server ms=308 含针=是`（记忆针 DECISION-7391-B 仍可召回）。
门禁 100/23（基线不变）。

### 结论
服务生命周期问题彻底解决：**不再需要 restart_services.ps1 / 计划任务 / Start-Process**，
插件 apply 自动拉起、dispose/强杀自动清理，路径可移植。


## §24 异族验证器：可行性盘点 + 阶段2校准首例（2026-12-03）

### "异族验证器"的两个含义（先厘清，别混）
| 方案 | 定义 | 前置条件 | 现状 |
|---|---|---|---|
| A. Self-Harness v2 异族 reviewer | 用 WorkBuddy（异族强 Agent，不同权重/训练）审 harness 补丁，只判定不写码 | 阶段1已完成；需真实候选校准 | **本次完成首例校准** |
| B. Gap 文档 P3 跨族 verifier | 下载非 Qwen 系小模型做 Critic/审计 | 本机全 Qwen 系（35B/Qwen3-0.6B/TinyToolRouter/Embedding）；需下异族模型 | 未做，基础设施今晚已就绪 |

### 方案 A：阶段2校准首例（本次落地）
**审 candidate-1.json**（11-19 的旧候选，proposer 是 35B）：
- `surface_check.allowed=true` → 白名单一致 ✅
- `rationale` 说对应 tool_failure(support=213)，但 patch 内容是"自动切换至预定义替代方案B"——**本机不存在"方案B"机制，编造的策略**，把症状当根因 ❌
- `patch` 是双重转义 JSON 字符串、无文件路径/行号 → 无法验证破坏面；`gate.decision='no-op'`, reason='evaluation not run' → **确定性 gate 从未跑过** ❌

**判定：REJECT**，结构化记录落 `D:/Brain/workspace/bench/_self_harness_candidates/review-candidate-1.json`，逐条对应三判据（白名单/根因/安全边界）。

**意义**：阶段2验收标准是"reviewer 能正确 reject 一个'统计通过但改错根因'的候选"——本例是"统计未跑+改错根因"的更严格负例，异族 reviewer 成功拦截。证明方案 A **现在就能做、零成本**（reviewer 就是 WorkBuddy，无需下载模型、无需改代码）。

### 方案 B：跨族 verifier 的现状与可行性
**硬约束**（gap 文档 + 源码实证）：
- `index.mjs:3028` `callLLMOnce` 硬编码 `model: cfg.model` → Critic(3303)/审计(3126)/Planner(3178)/verify_agent.py 全是同一个 35B，只是换温度 = 自证偏差
- 改动面很小：`callLLM`/`callLLMOnce` 已接受 `sampling` 对象，加 `role: 'critic'|'audit'` 路由到不同 endpoint/model 即可
- 今晚插件化提供了**同构模板**：`tools/context_services.mjs` 的 `ctx.effect` + `probePort` + `taskkill /T /F` + CPU-only llama-server，起异族 chat 模型只需去掉 `--embedding --pooling` 参数，生命周期代码可直接复用
- 本机模型清单核实：全是 Qwen 系 —— 要做真的跨族，**必须先下载非 Qwen 小模型**

**论文边界**：跨族 verifier 优于自验，但弱模型 judge 是负资产（Apple 9 judge≈2票、JudgeBench GPT-4o 仅50.9%、DISC nano judge 陷阱）→ 只适合判据窄场景（格式/schema/一致性），不能替代开放推理。

**结论**：方案 B 技术上可行、工程量因今晚插件化大幅下降，但需下载异族模型 + 写 verifier 路由；属于"可做但要选型"，不是即插即用。

### 落地：tools/heterogeneous_reviewer.py（本次新增）
阶段2缺的 reviewer 模块已补上，遵循"确定性可外包、语义留外部"：
- **确定性预检层**（零 LLM）：gate 是否真跑 / surface 白名单 / patch 格式可验证性 / 安全面关键词 / 编造机制正则。任一不过 → `auto-reject`，异族 Agent 无需介入
- **语义层留外部**：确定性过检的候选输出 `needs-agent-review`，交异族 Agent（WorkBuddy）按三判据判定，reviewer 不产生 patch、不部署
- 12 单测（负例 candidate-1 拒绝且理由三项吻合 / 正例放行 / 安全面拒绝 / 白名单外拒绝）；candidate-1 实测 auto-reject 理由：patch 不可验证 + 编造方案B + gate 未跑
- 人工异族审查记录：`_self_harness_candidates/review-candidate-1.json`（逐条对应三判据）

### 推荐顺序
1. **方案 A 立即做**：reviewer 已就位（WorkBuddy）+ 确定性预检模块已落地 + 阶段2校准首例通过；下一步用 2-3 个真实候选验证误判率
2. **方案 B 小步验证**：先下载一个异族小模型，只在"判据窄"的一个场景（如 Critic 格式审查）做 A/B，不全面铺开


---

## §25 验收器（Verifier）异族化：端点参数化（2026-12-03）

### 现状盘点（源码实证）
验收器是三层结构，和 Critic 的关键差别在**判据宽度**：
1. **确定性预筛**（`tools/verifier.mjs:preScreen`）：产物不存在/空/非文件 → 直接 FAIL，零 LLM。已完善
2. **LLM 独立验收**（`tools/verify_agent.py`）：之前硬编码 `BASE='http://127.0.0.1:8081'` + `model='Qwen3.6-35B-A3B-UD-Q4_K_XL'`，temp=0、无历史 → **同源换温度，不是异族**，且端点写死切不了模型
3. **三态落地**（`normalizeVerdict`）：PASS/FAIL/INCONCLUSIVE 真实影响 present 交付，INCONCLUSIVE 绝不当 PASS

**为什么验收器比 Critic 更适合异族小模型**：
- Critic 判"改动是否对准根因/是否触安全边界" = 开放语义，需强 Agent（方案 A）
- 验收判"产物是否存在/内容是否齐/语法是否过" = **窄判据、可客观核验**，正落在小模型 verifier 成立的三条件内（窄判据 + 能力>随机 + 跨族）

### 本次改动：消除端点硬编码（可移植，同今晚配置哲学）
- `tools/verify_agent.py`：`BASE`/`VERIFY_MODEL` 改为 `os.environ.get('VERIFY_URL'/'VERIFY_MODEL')` > 默认值，调用点同步用变量
- `index.mjs` DEFAULTS 加 `verifierUrl` / `verifierModel`（留空=同源 35B，零行为变化）；`runVerifyAgent` 通过 `env` 传给子进程
- 切换方式：
  ```
  # 配了就走异族端点（如 CPU-only 8094 的 Phi-4-mini）
  config: verifierUrl: 'http://127.0.0.1:8094/v1/chat/completions'
          verifierModel: 'Phi-4-mini-Instruct'
  # 或环境变量 VERIFY_URL / VERIFY_MODEL
  ```
- `tools/test_heterogeneous_verifier.py` 9 单测：默认端点零变化 / 异族切换 / 部分配置回落 / 确定性预筛 FAIL / 三态输出契约

### 与今晚其它设施的同构性
异族验收服务（8094）可直接复用 `context_services.mjs` 的 `ctx.effect` + `probePort` + `taskkill /T /F` + `service_watchdog.py` + 三层配置回退——同一个 `llama-server.exe`，CPU-only，`CUDA_VISIBLE_DEVICES=''`。等下载 Phi-4-mini Q4_K_M（2.32GB，MIT）后，加一个 8094 服务配置 + 填 `verifierUrl/verifierModel` 即可端到端，**无需改 harness 代码**。

### 诚实边界
- 本次只做"可切换"基础设施，**未接入异族模型**（本机暂无非 Qwen 模型）——默认仍走同源 35B
- 小模型验收必须遵守 §24 的硬约束：结构化输出、AB 交换一致率 ≥90%、低置信升级方案 A、绝不判根因/安全边界
- 确定性预筛（第 1 层）已覆盖大部分"产物不存在/空"的判定，异族化只影响第 2 层的语义验收


---

## §26 异族验收器：本机硬约束实测（2026-12-03 07:32）

### 实测数据（不是外推，是现场读数）
| 约束 | 实测值 | 对选型的影响 |
|---|---|---|
| 显存 | **7839 MiB 已用 / 仅 118 MiB 空闲**（8GB 4060 Laptop 被 35B 占满） | 异族模型**必须 CPU-only** (-ngl 0 + CUDA_VISIBLE_DEVICES='') |
| 物理内存 | 64GB 标称，**可用仅 18.9GB**（已用 44.9GB：35B MoE cache + KV + 三服务 + dsh） | 模型 RSS 上限建议 <4GB，留余量给并发 |
| CPU 推理实测 | Qwen3-0.6B **Q8**, 1500 token 输入（模拟 4K 字符产物+标准）, -t 4, 并发状态: **3.2s/次**, 服务 RSS 增量 **1.55GB** | 4K ctx 验收延迟完全可控（120s 超时余量大） |
| 并发负载 | 35B(8081) + embedding(8092, -t8) + recall(8093) + dsh 同时跑 | 验收在 present 前触发，35B 此时通常已停生成 → 干扰有限 |

### 尺寸外推（基于 0.6B Q8 实测 3.2s/1500tok，并发状态）
| 模型 | Q4_K_M 大小 | 预估 RSS | prefill 1500tok 估时 | 120s 超时余量 |
|---|---:|---:|---:|---|
| 1.8B | ~1.0GB | ~1.8GB | ~9.6s | 充足 |
| 3.0B | ~1.65GB | ~2.8GB | ~16s | 充足 |
| 3.8B | ~2.1GB | ~3.4GB | ~20s | 充足 |
| 7.0B | ~3.85GB | ~6.1GB | ~37s | 仍可，但吃掉 1/3 可用内存 |

注：Q8 0.6B 外推偏保守（Q4 同参数更快）；实际以 Q4_K_M 为准。

### 关键发现：资源不是瓶颈，格式遵循才是
**Qwen3-0.6B base 模型实测三态输出全空**（content='', finish=length）——两次都空。这印证论文结论：
- 必须是 **instruct/chat 模型**（有 chat template），base 模型直接输出空
- 能力必须高于三态随机线（33%），弱模型即使看出矛盾也会盲签（DISC nano judge 陷阱）
- 所以选型的第一判据不是"多小"，而是"最小能满足格式遵循 + 窄判据准确率"

### 结论方向
- 资源约束宽松：1.8–3.8B 都装得下、跑得动（3.2–20s，远低于 120s）
- 真正约束是**三态判定可靠性**：需 instruct 模型 + 中文 + 跨族 + 格式遵循验证
- 预计最优落在 1.8B（InternLM2.5，Apache-2.0，中文强）或 3.8B（Phi-4-mini，MIT，更强但慢 2 倍）——待调研精排


---

## §27 异族验收器选型决策（2026-12-03，实测 + 调研交叉验证）

### 本机约束（§26 实测）与调研的碰撞
调研（基于外部基准外推）推荐 Gemma-3-1B，理由是"延迟上限≈1.8B，3B/3.8B prefill 150–300s 必超时"。
但本机实测 0.6B Q8 @1500tok 只要 **3.2s**（并发状态），外推到真实 2311 token 验收 prompt：

| 模型 | 调研估计 | 本机实测外推 | 差异 |
|---|---:|---:|---|
| 1B Q4 | 35–55s | **~6s** | 调研偏保守 6–9× |
| 1.8B Q4 | 95–120s | **~11s** | 调研偏保守 9–11× |
| 3.8B Q4 | 190–300s(判超时) | **~22s** | 调研偏保守 9–14× |

**根因**：调研用了更悲观的分词/P99 假设，未考虑本机 0.6B 实测基线。
**结论修正**：120s 超时约束下，1.8B 甚至 3.8B 都远未触及天花板 → **延迟不是瓶颈，中文能力可以优先**。这直接推翻"只能选 1B"的结论。

### 同源 35B 验收器基线（对照组，实测）
构造 3 个受控样本跑 verify_agent.py：
```
完整报告(章节+数据+表格) → PASS    ✓
残缺报告(仅标题+待补充)  → FAIL    ✓
只有标题                 → FAIL    ✓
```
3/3 判对。异族小模型必须达到这个水平才算赢——这是上线 A/B 的对照组。

### 最终推荐：InternLM2.5-1.8B-Chat（Q4_K_M）
| 维度 | 数据 | 为什么赢 |
|---|---|---|
| 文件 | `internlm/internlm2_5-1_8b-chat-gguf` → `internlm2_5-1_8b-chat-q4_k_m.gguf` | HF API 确认存在，HEAD 实测 **1,172,364,032 B (1.09 GiB)**，未 gated |
| License | **Apache-2.0**（HF API cardData 确认） | 最宽松，商用/分发无顾虑，优于 Gemma ToS / Llama gated |
| 中文 | CMMLU **62.2** | 远高于 Gemma-3-1B(34.2)，本机验收产物以中文为主，这是决定性因素 |
| 跨族 | InternLM2.5 系，非 Qwen | 满足跨族三条件之一，消除 35B 作者偏差 |
| 延迟 | 实测外推 ~11s @2311tok | 120s 超时余量 10×，即使并发恶化 3× 仍安全 |
| 格式 | chat 指令 + GBNF grammar | IFEval 类格式遵循可靠；grammar 使首行三态格式失败率归零 |

**不选**：
- Gemma-3-1B：IFEval 80.2% 格式最强、~6s 最快，但中文 34.2 太弱——中文产物可能误判，且 Gemma ToS 有商用条款
- Qwen3-1.7B：同族，未消除作者偏差（现网 35B 就是 Qwen3.6）——违背异族初衷
- Phi-4-mini 3.8B：中文弱、慢 2×、MIT 但无中文优势
- VFM-0.6B/4B：三态专用 87–89% 但英文 + Qwen3 backbone + safetensors 分类头无 GGUF

### 落地参数（复用今晚插件化设施）
```
HF:    https://hf-mirror.com/internlm/internlm2_5-1_8b-chat-gguf/resolve/main/internlm2_5-1_8b-chat-q4_k_m.gguf
启动:  llama-server -ngl 0 -t 4 -c 4096 -ctk q8_0 -ctv q8_0 --grammar-file verdict.gbnf --port 8094
接入:  cordis.patch.yml config.verifierUrl=http://127.0.0.1:8094/v1/chat/completions
       config.verifierModel=internlm2_5-1_8b-chat  (§25 已参数化，零代码改动)
```
⚠ `-c 2048` **不够**：4000 中文字≈2600–4000 token，截断会强制 INCONCLUSIVE。
⚠ `max_tokens` 从 3000 降到 64（三态+一句话理由用不了那么多）。
⚠ 服务生命周期复用 `context_services.mjs` 的 ctx.effect + watchdog（8094 作为第三个服务）。

### 上线门槛（不可跳过）
1. AB 交换一致率 ≥90%（位置偏见检测，Qwen3-8B 重测信度 0.992 但位置偏见 0.192 的教训）
2. 三态判定与 §27 对照组（35B 3/3）一致或更好
3. 低置信（双次不一致 / logprob 低）→ 升级方案 A（WorkBuddy），不默认 Accept
4. 确定性 gate 与预筛保留在前，小模型不得替代


---

## §28 异族验收器实测：InternLM2.5-1.8B 证伪（2026-12-03）

### 实测设置
下载 `internlm2_5-1_8b-chat-q4_k_m.gguf`（1,172,364,032 B，Apache-2.0），起 8094 CPU-only (`-t4 -c4096 -ctk q8_0 -ctv q8_0`)。
写 `tools/bench_verifier.py`：8 个受控样本（3 基线 + 3 中文 + 2 边界），完全复用 verify_agent.py 的 prompt 和判定契约，同一套打 35B 和异族，可对比。

### 踩坑：max_tokens=64 是错的
调研建议"max_tokens 3000→64"，实测**35B 输出全空**（completion_tokens=64 全花在 reasoning，content='', finish=length）→ 首轮基线假 2/8。
改回 3000 后 35B 正常。**异族模型用小值前必须单独验证是否也走 reasoning**——本条纠正调研建议。

### 结果对比（同一套 prompt）
| 端点 | 准确率 | 平均延迟 | 关键失败模式 |
|---|---:|---:|---|
| 同源 35B | **4/8 = 50%** | 18.5s | 截断保护失效(truncated→PASS)；vague→FAIL(应INCONCLUSIVE) |
| InternLM2.5-1.8B 原prompt | **2/8 = 25%** | 9.2s | 格式崩(大段解释/`[输出结果]`占位/```包裹)，不判只解释 |
| InternLM2.5-1.8B 精简prompt | **1/8 = 12%** | — | 续写输入(boundary把"待补充"续成新章节)、过度乐观(zh_missing→PASS)、截断判PASS |

### 结论：InternLM2.5-1.8B 不擅长验收，证伪
不是 prompt 适配问题（精简后更差），是模型行为模式问题：
1. **续写倾向**：把产物当续写起点，而不是判定的对象
2. **过度乐观**：明确"待补充"的产物判 PASS
3. **截断保护失效**：和 35B 一样无视「产物被截断」标记 → PASS（危险误判）
4. **格式包装**：三态判定包在 ``` 或前缀里，正则抓不到 → INCONCLUSIVE

虽然中文 CMMLU 62.2 强、速度快 2×，但**验收任务需要的是"克制地判定"而非"中文理解"**——1.8B 做不到。这印证调研警告的 nano judge 陷阱，且是本机实测证据。

### 重要副产品：同源 35B 也有真实缺陷
35B 基线 4/8 里最危险的是 **truncated→PASS**：产物超 4000 字符被截断时，verify_agent.py 的 prompt 明确要求"必须 INCONCLUSIVE"，35B 却无视指令判 PASS。这是**当前生产验收器的真实漏洞**，与异族化无关，应单独修（程序侧已有 `if truncated and token=='PASS': INCONCLUSIVE` 兜底——实测验证这道兜底是否生效）。

### 下一步
测最后一个候选 Gemma-3-1B-it（IFEval 80.2% 格式最强，806MB）。若也不行 → "异族小模型验收"路线在本机证伪，回到方案 A（WorkBuddy reviewer），保留已做的端点参数化基础设施备用。


---

## §29 异族验收器实测结论：小模型路线证伪（2026-12-03）

### 完整 A/B 实测（同一套 8 样本 prompt，修正截断案例后）
| 端点 | 准确率 | 平均延迟 | 格式遵循 | 主要失败模式 |
|---|---:|---:|---|---|
| **同源 35B** | **6/8 = 75%** | 18.5s | 好 | zh_code 过严(vague→PASS)；其余都对，含截断保护 |
| **Gemma-3-1B-it** | 4/8 = 50% | **1.66s** | **完美**（首行永远干净三态） | 过度乐观盲签：仅标题→PASS、待补充→PASS、vague→PASS |
| **InternLM2.5-1.8B** | 2/8 = 25% | 9.2s | 崩（解释/```包裹/续写） | 续写输入 + 过度乐观 + 格式不遵守 |

### 关键发现
1. **调研选型的两个预测都只对了一半**：
   - Gemma 格式遵循确实最强（IFEval 80.2% 属实，实测首行永远干净）✅
   - 但"格式强 → 验收好"是错的：**格式完美却语义盲签**，把明显不合格的产物判 PASS ❌
   - InternLM 中文强（CMMLU 62.2）属实，但中文理解≠验收判断能力 ❌
2. **实测推翻我上一轮的选型**（§27 推荐 InternLM2.5-1.8B）：它 2/8 是三个里最差。**能力问题是行为模式**（续写倾向），不是 prompt 适配——精简 prompt 后更差（1/8）。
3. **同源 35B 反而是最强的**（6/8）——"换异族小模型提升验收"这个假设在本机**证伪**。跨族 verifier 的优势是有条件的（判据窄 + 能力过线），验收的"克制判定"恰恰是 1B 级模型做不到的。
4. **速度差异巨大**：Gemma 1.66s vs 35B 18.5s（11×）。若只追求延迟且能接受 50% 准确率，Gemma 可作"快速预筛"，但绝不能做终局判定。

### 过程踩坑（诚实记录）
- `max_tokens=64` 让 35B 输出全空（预算全花在 reasoning）→ 调研建议错误，改回 3000
- 首版 truncated 案例只有 3040 字符，没超 4000 阈值 → 假阴性；修正到 5049 字符（关键结论在被截断后半部）后，35B 正确判 INCONCLUSIVE，证明**程序侧截断兜底 + prompt 指令都生效**，之前"35B 截断保护失效"是我测试集构造错误

### 结论与路线
**异族小模型验收路线证伪**。回到方案 A（WorkBuddy 异族 reviewer 做意图审查）+ 保留方案 B 已建基础设施（端点参数化 §25）备用。

真正该做的不是换小模型，而是：
- **修 35B 验收器的过严问题**（zh_code 案例：把"原实现 WeakMap"当成没讲根因——其实讲了，35B 期望过高）
- **程序验收转主力**（gap 文档 P2：36-44% vs 自验 3-5%，且确定性零偏差）——对可断言的场景（语法/文件存在/schema）根本不需要 LLM
- **Gemma AB 交换一致率实测 4/6 = 67%**（partial FAIL→INCONCLUSIVE、boundary PASS→INCONCLUSIVE 翻转）→ 远低于 90% 门槛，位置偏见铁证，连判得稳都不满足。这是压死小模型路线的最后证据。
- 开放语义验收仍用 35B 或方案 A，不降级到小模型

### 产物
- `tools/bench_verifier.py`（A/B 基准，含 AB 交换测试）
- `D:/Brain/workspace/bench/_verifier_bench_{35b,hetero}.json`（逐样本结果）
- 下载的两个模型保留在 `E:/models/`（internlm 1.17GB / gemma 806MB），8094 服务当前跑 Gemma


---

## §30 "专用小模型"方向排查（2026-12-03）

用户问"有没有专用的小模型？前面测的都是通用的"——针对这个方向独立排查。

### 本机已有模型盘点（10 个 GGUF）
全是通用/同族：Qwen3.6-35B ×2、Qwen3-0.6B、Qwen3-Embedding-0.6B、TinyToolRouter-0.6B（元数据确认 Qwen 系，同族）、mmproj ×3、Gemma-3-1B、InternLM2.5-1.8B。
**没有任何专用 verifier/judge/classifier 模型**。

### 本机引擎能力核查（llama-server b12244）
- `--pooling` 支持 `{none,mean,cls,last,rank}`，`--rerank` 可开 rerank 端点
- **没有 `--classify` / 分类端点，没有独立的 llama-classify 可执行文件**
- 推论：即使拿到"分类头专用模型"（如 VFM 的 safetensors 分类头），本机 llama.cpp 生态也跑不了——必须切 Python transformers（脱离插件化基础设施，且 CPU 更慢）

### 独立实验：embedding 判别式验收（不下载任何模型）
用已有 Qwen3-Embedding-0.6B，把验收转成判别式：
- 算"产物+标准"分别与 POS（完整合格产物描述）/ NEG（残缺不合格产物描述）的余弦相似度
- 取相似度高的那侧作 PASS/FAIL
- **结果：2/8 = 25%**——`partial`（仅"待补充"）的 pos=0.633 甚至高于 `full` 的 0.622，语义相似度根本分不清"完整"和"残缺"

**结论**：判别式 embedding 路线也证伪。语义相似度是"像不像"，不是"合不合格"——验收需要的是可断言的结构检查，这正是程序验收（而非任何 LLM 相似度）擅长的事。

### 补充：专用 judge/reward 模型的 GGUF 可用性（hf-mirror API 实测）
批量查 5 个候选 repo 的 GGUF 文件：

| repo | GGUF 数 |
|---|---:|
| ReasoningLab/rm-cp | 0 |
| LM-Kit/PandaLM-7B-GGUF | 0 |
| Qwen/Qwen2.5-Math-RM-72B-GGUF | 0 |
| bertin-project/bertin-reward-model-gguf | 0 |
| nomic-ai/nomic-embed-text-v1.5-GGUF | 14（但它是 embedding，非 judge） |

**专用 judge/reward 模型几乎没有 GGUF 量化版** → 本机 llama.cpp 生态用不上（要用得切 Python transformers，脱离插件化 + CPU 更慢）。
本地调研 `AUTONOMY_AND_SELF_HARNESS_20261122.md:939` 也有同向结论：**连专门的 judge 微调模型 PandaLM 在知识/推理上低于随机**，判断能力与解题能力高度相关，弱模型做 critic 是负资产。

### 深度调研补充：所有"专用验证器"候选（2026-12-03 调研 + API 交叉核对）
| 候选 | 形态 | 本机可行性 | 判定 |
|---|---|---|---|
| **VFM-0.6B**（spitis/VFM-0.6B, Apache-2.0） | 三分类头 YES/NO/N/A，可映射三态 | **gguf=0**（API 核对），自定义 VFMForCriteriaVerification 架构需 transformers；论文英文-only、零样本校准弱（无微调 45.6%） | ❌ llama.cpp 跑不了 |
| VFM-4B | 同上，8.0GB | 更大，同样无 GGUF | ❌ |
| PRISM-Verifier-Gemma3-1B | 中文 JSON verified/refuted/uncertain，2.0GB | 无 GGUF，且基于已实测证伪的 Gemma-3-1B-it | ❌ 双重不行 |
| M-Prometheus-3B | judge 类 | ≥3B，非三态，需打分阈值 | ❌ |
| General-Verifier-1.5B | 通用 verifier | API 查 gguf=0；非三态/非中文 | ❌ |
| PairRM-0.43B | 成对排序 reward model | 需打分阈值，非三态 | ❌ |
| Prometheus2 / JudgeLM / PandaLM | 专用 judge | ≥7B；PandaLM 论文低于随机 | ❌ |

**判别式优于生成式的前提是领域微调**：VFM 论文 0.885 vs 0.710–0.720——是需要百级标注训练的分类头，不是开箱即用的。llama.cpp 分类端点不存在（`llama.h:184,615` + server README:176 交叉确认只有 none/mean/cls/last/rank）。embedding + 线性头理论上可行，但需百级标注，8 样本测试不够。

### 与 §28–29 合起来的完整结论
通用生成式小模型（Gemma/InternLM）❌ / 判别式 embedding ❌ / 本机引擎无分类能力 ❌
→ 本机没有能替代 35B 做开放语义验收的"专用小模型"。验收的正确形态仍是：
1. 确定性预筛 + 程序验收（零 LLM，判可断言的事）
2. 开放语义部分用 35B 或方案 A（WorkBuddy 异族 reviewer）
3. 已做的端点参数化（§25）保留备用，等出现真正合适的专用模型可直接切
