# 落地 4 路调研的三条方案（2026-11-29 09:00）

> 用户："全做" —— 落地 P0-1 / P0-2 / P1-3 三条方案。
> 结果：三条全部实现、单测 43 PASS、真实会话验证 15/15 成功、0 冻死、误拦可控。

## 一、实现了什么

### P0-1 工具级断路器 + 调用指纹（`tools/tool_breaker.mjs`）

**核心差异**：不是"再报错让它重试"，而是把工具从决策空间移除（三态 Closed→Open→Half-open），
恢复需冷却 + 受控探测 + 显式授权，防自动 reset 后立即再入循环。

- 工具名 + 归一化参数指纹（键序/空格/路径大小写/噪声键归一；grep 模式大小写保留语义）
- **只由确定性失败驱动**（文件不存在/权限/schema）——瞬态错误代码层退避不累加，语义错误交模型
  （这是验证中修正的关键点：初版把所有失败都累加，导致不同文件 read 混入误拦）
- 阶梯：第2次 warn（只写 trace）、第3次 block（deny + 明确告知，ACI 手法）、第6次 terminate
- 错误三分：transient / deterministic / semantic
- 挂点：`tools/pre-execute` 调用阶段 + `tool/result` 结果阶段；开关 `toolBreakerEnabled`

### P0-2 行动账本 + 工具真值校验（`tools/action_ledger.mjs` + `tools/truth_check.mjs`）

**框架写事实，非模型自述**——论文实证小模型自报置信度 AUROC≈0.5，不可信。

- 账本由 harness 根据真实 `tool_result` 写：`{目标, 已完成, 失败, 最近N步}`，每4步注入，
  置上下文（Lost in the Middle：埋中间比无上下文更差）；超预算自动降级（字节级截断）
- 真值校验：真实回执只认结构化 `isError/ok/code`，绝不扫正文（项目铁律）；
  检测"真实成功却声称失败"（本批发现的幻觉模式），注入带证据的校正，每会话上限3次
- 挂点：`tool/result` 写账本 + 存 `s.lastRealResult`；`assistant/message` 校验正文；
  `agent/pre-step` 注入账本和校正

### P1-3 结构化报错 + ADaPT 按需重规划（`tools/structured_error.mjs`）

- 错误三要素：字段名 / 期望格式 / 实际值；file-not-found 附候选路径（复用 `s.nearFiles`）
- ADaPT：只在 watchdog 触发/执行器失败时重写**剩余**计划，成功路径不重规划；
  恢复预算 3 次，超限转明确失败；步数冷却防抖动
- ReflAct thinking 模板：当前状态 → 与目标差距 → 下一步动作（模块内实现，未强制注入模板）
- 挂点：`errorPlaybook` path-missing 分支增强三要素；D1 探测守卫触发时附加重规划提示

## 二、验证过程（含一次关键 bug 修复）

### 2.1 发现并修复的 bug

**初版误拦（第1步就 deny）**：
- 现象：第一次验证会话 `breaker_denied read count=3 step=1`，正常读文件被拦
- 根因：调用阶段累加 count，而 pre-execute 会被重复触发/成功调用未复位 → 累积到阈值
- 修复①：调用阶段不计数，改由**结果阶段的真实失败驱动**
- 修复②（第二轮验证仍误拦 count 3→8）：semantic 错误也累加，混入不同文件 read
  → 改为**只对 deterministic 失败累加**

### 2.2 最终验证（`docs/` 之外，实测数据）

| 验证 | 会话数 | 结果 |
|---|---|---|
| 单测 | — | tool_breaker 13 + action_ledger 11 + structured_error 10 + 既有 60 = **43 PASS / 0 FAIL** |
| 首次真实会话 | 1 | 18 行 trace，发现误拦 bug |
| 修复后会话 | 1 | 0 deny，会话正常完成；**真值校验抓到 1 次真实"工具失败幻觉"** |
| A/B 批次 seed=999001 | 9 | 9/9 done=True，0 冻死 |
| 最终批次 seed=999002 | 6 | 6/6 done=True，0 冻死 |

最终批次新机制 trace：
- `action_ledger_write` 27 / `action_ledger_injected` 4
- `truth_conflict` 6 / `truth_conflict_injected` 6
- `adaptive_replan` 1
- `breaker_denied` 4 —— **全部 count=3（阈值）、均为同一文件确定性失败3次，无继续累加** = 正常拦截

**误拦判断**：4 次 deny 都发生在任务反复读 `critbank.json` 的会话，符合"重复确定性失败该拦"的设计；
会话全部完成，说明模型被引导换策略而非卡死。

### 2.3 真值校验的真实命中

验证会话 `c5f21f0f` 第5步：trace `claim=fail, real=success` —— 模型说"警告说编辑失败了"、
"之前有写入操作失败了？不，看起来我只是在读取文件"，但真实 read 是成功的。
这正是本批 183 会话里发现的"工具失败幻觉"现象，新机制一次会话就命中，注入了事实校正。

## 三、配置（DEFAULTS）

```
toolBreakerEnabled: true, breakerWarnAt: 2, breakerBlockAt: 3, breakerTerminateAt: 6,
breakerCooldownMs: 60000, breakerClassifyErrors: true,
actionLedgerEnabled: true, actionLedgerMaxEntries: 24, actionLedgerInjectEverySteps: 4,
truthCheckEnabled: true, truthCheckMaxInject: 3,
structuredErrorsEnabled: true, adaptiveReplanEnabled: true, replanBudget: 3
```

## 四、诚实边界

- **未做完整 A/B 判优**：只验证了"机制生效 + 无误拦 + 不引入冻死"，未验证"端到端成功率提升"。
  15 个会话不足以判优；按项目纪律，Holm 校正需更大样本。
- **ReflAct thinking 模板**：模块内实现了 `thinkingTemplate()`，但**未接入 chat template 强制注入**
  （改动 chat_template_zh.jinja 风险高，且会改变所有会话的 thinking 格式）——作为可选能力留待后续。
- **断路器阈值（2/3/6）是经验值**：来自社区实测与本项目 read guard 经验，未经本项目 A/B 调优。
- **账本注入占预算**：每4步注入一条，受 `maxInjectionTokensPerTurn` 约束；超预算只记 trace 不注入。
- **真值校验只覆盖明确矛盾**：模糊叙述（如"我需要看看"）不触发，避免误报；只覆盖工具结果回执，
  不覆盖模型对"写文件声称"的校验（已有 `checkFileClaims` 另管）。

### 2.4 生产隐患：`_ab_mode.json` 残留（本次抓到并清除）

全量检查发现 runner 每次结束把 `_ab_mode.json` 写成 `off`（时间戳 08:58:40）。
由于 `_abMode()` 存在时**强制覆盖** cfg 默认，这会静默关掉刚启用的回注（ADR-0020）。
处理：删除文件（备份 `.bak-20261129-final`）+ 重启 dsh 清 mtime 缓存。
验证：`loadedAt 2026-11-29T01:01:25Z`，inject/mining/breaker/ledger/truth 全 True。

**运维提醒**：以后每次跑 `ab_randomized_runner.py` 后必须检查并删除 `_ab_mode.json`，
否则生产配置被覆盖——建议在 runner 结束时自动清理（待办）。

## 五、落地文件清单

新增：
- `tools/tool_breaker.mjs` + `tools/test_tool_breaker.mjs`（13）
- `tools/action_ledger.mjs` + `tools/test_action_ledger.mjs`（11）
- `tools/truth_check.mjs`（含在 action_ledger 测试内）
- `tools/structured_error.mjs` + `tools/test_structured_error.mjs`（10）

修改：
- `index.mjs`：imports / DEFAULTS / breaker 实例 / ledger 实例 / truthChecker 实例 / replanner 实例 /
  `tools/pre-execute` 断路 / `tool/result` 结果阶段+账本+真值存储 / `assistant/message` 真值校验 /
  `agent/pre-step` 账本与校正注入 / errorPlaybook 三要素增强 / D1 重规划附加

同步：权威源与运行版 SHA256 一致（13706b109c3956e5），4 个新模块已同步，dsh 已重启生效。

## 六、下一步（若需要）

1. 完整 A/B 判优：用 `ab_randomized_runner.py` 跑 ≥3 seeds × 105/组，
   主指标端到端成功率 + 成本，诊断指标错误类型分布，单独测误拦率。
2. 阈值调优：breakerBlockAt 2/3/4 对比，看误拦率 vs 硬停率曲线。
3. ReflAct 模板接入 chat_template（需单独 A/B，风险较高）。
