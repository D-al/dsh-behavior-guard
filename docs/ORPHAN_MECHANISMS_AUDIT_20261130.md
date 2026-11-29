# harness 孤儿机制审计（2026-11-30 08:00）

> 用户问："我们的整套harness有哪些是没有消费者的吗？排查一下"
> 方法：3 路并行静态审计（trace/外置文件消费链 / 设计层孤儿 / 死开关死模块）+ 我自己的交叉核实。
> 结论先行：**有，但分三级——真孤儿（可删）、半孤儿（有产出无反馈）、幽灵（打了点但从不触发）。
> 最大的真孤儿是 Verifier 验收员（文档宣称已落地，代码 0 实现、工具 0 调用）。**

## 〇、方法学声明（避免误判）

本轮严格按项目铁律：**不用关键词计数冒充"生效"**。判定消费者时分三类：
1. **定向消费者**：脚本按 `kind==='XXX'` 或字段做业务处理
2. **通用展示**：`trace_report.py` / `trace_timeline.py` 只做计数/时间线——**不算定向消费**
3. **仅测试引用**：`test_*.mjs` 引用——不算生产消费

我自己第一版脚本曾误报"82 个零消费者 kind"（只 grep 了 `kind==='XXX'` 字面量，
漏了 Python 变量读取），已作废——这也是关键词计数陷阱的翻版。

## 一、先纠正一个旧认知：s1 假数据污染已反转

| 项 | 记忆旧值 | 实测（2026-11-30） |
|---|---|---|
| `_trace.jsonl` 有效行 | 9666 | **16031** |
| 假数据占比 | 89% | **≈3.8%（602）** |
| 真实会话 trace | — | **15429 行 / 403 sid** |

`test_sids.json` 黑名单机制被所有消费者统一加载，过滤生效。
→ **现在做消费者分析的数据基础是可靠的**（旧结论"89% 假数据"已过时）。

## 二、真孤儿（建议处理，零功能损失）

### A. Verifier 验收员——最大的设计层孤儿
- `verify_agent.py` 工具**存在**，真实 trace **0 次调用**
- `index.mjs` 里 "Verifier" 只在 3175 行一句注释中出现（说明四角色里 Critic 负责质量）
- 但 `CHANGELOG.md`(4处)、ROADMAP、多个 docs 反复宣称"验收员三态已落地"
- **判定**：文档宣称完成 ≠ 代码实际生效。要么是设计废弃未更新文档，要么是待实现。

### B. 4 个死配置开关（已核实：只在 DEFAULTS 定义，零读取）
| key | 位置 |
|---|---|
| `verifyEnabled` | index.mjs:252（CHANGELOG 自承"死配置"） |
| `critbankDecayEnabled` | index.mjs:306（实际由 crit_decay.py 旁路实现） |
| `writebackEnabled` | index.mjs:307 |
| `sessionTreeEnabled` | index.mjs:311 |

⚠ 对比：69 个布尔开关里 **65 个是活的**（43 个仅 1 处读取但真实生效）。只删这 4 个。

### C. 5 个生产零接线模块
| 模块 | 问题 |
|---|---|
| `tools/selective_verification.mjs` | 57 单测全过但生产从不接线；CHANGELOG 自承"未接入 index 守卫" |
| `tools/task_profile.mjs` | 与 index.mjs:124 重复且**已分叉**（生产多 shellWriteCount），维护陷阱 |
| `tools/_ab3_helper.mjs` | 公共 A/B 骨架零 import，3 个测试各自复制了一份——重构做了没接上 |
| `_patterns` 导出（s6_signal_gate.mjs:57） | 零消费者 |
| `mockLLM` 导出（_ab3_helper.mjs:41） | 随死模块一起死 |

### D. 34 个零引用 .py 脚本
- 8 个一次性补丁（`fix_*/patch_*`）、17 个引擎硬件实验 runner、5 个专家并行迭代、2 个 A/B 辅助、2 个其他
- 多数结论已固化进文档，脚本属历史测量工具
- ⚠ 例外：`ab_task_entry.py` 看似零引用，但 Windows 计划任务 `ABExperiment` 实际在调它——**差点误判**

### E. 两个拼写/残留问题
- `reflact_align`（index.mjs:3823）——应为 `reflect_align`，拼写错误导致按正确名字查不到数据
- `diag_preexec`（665 条 trace）——全项目代码无生产者，只在历史文档出现，是旧版本残留数据

## 三、半孤儿（有产出，但无反馈闭环）

### A. 45 种孤儿 trace kind
打了点、真实 trace 有数据，但没有任何脚本按 kind 做业务消费——只能靠通用看板看计数。高频的：

| kind | 次数 | 说明 |
|---|---:|---|
| `evidence_cited` | 335 | 证据引用打点，无分析消费 |
| `reflection_live_injected` | 279 | 反思注入，无效果分析 |
| `d1_probe_guard` | 270 | D1 门控触发，无误拦率统计 |
| `action_ledger_write` | 232 | 账本写入，无账本效果分析 |
| `handoff_gate` | 213 | 甩锅门控，无误判分析 |
| `step_hard_warn/stop` | 170/150 | 步数硬限，无触发模式分析 |
| `tool_failure_heal` | 158 | **刚改的 healer**——打点有了，但还没接效果分析 |

**判定**：不是"白做"——这些是诊断资产，缺的是**反馈路径**。要做的是补分析脚本，不是删打点。

### B. `_compaction_ledger.jsonl`
写得很认真（todos/completed/repeated），唯一消费者 `baseline_metrics.py` 只做聚合计数，
**压缩策略未据此调整**——接近"为记录而记录"。

### C. 技能卡 7/11 从未注入
11 个技能卡文件，真实注入过的只有 4 个（dsh-ui-slots 35次、tool-boundaries 6、
release-plugin 4、todo-discipline 2），dsh-ui-slots 占 74%。
另发现可观测性缺陷：trace 字段叫 `names` 不是 `name`（我第一次统计全变 `?`）。

### D. 30 种幽灵打点（代码写了但真实 trace 0 次）
包括 `FSM_SIGNAL`/`adaptive_route`/`error_playbook`/`self_consistency_vote` 等。
分两类：
- **新装未触发**（合理）：`path_fuzzy_candidates`/`failure_family_*`/`anchor_phrase_injected` 等 11-30 新增
- **疑似死代码**（待核实）：`injection_hit`/`inject_deferred`/`read_dup_detected` 等老点长期为 0

## 四、真正闭环的（对照，别误删）

| 文件/机制 | 生产→消费→进prompt |
|---|---|
| `critbank.json` | 写（crit_decay/revision/learn_watcher）→ index.mjs:992 加载 → matchCritbank → **4192 注入 prompt** ✅ |
| `_outcome.jsonl` / `_pending_learn.jsonl` | write 捕获 → learn_watcher → crit_decay/skill_draft → **回注** ✅ |
| `_audit_feedback.jsonl` | index.mjs:1349 写 → auditor_metrics.py 有效率统计 ✅ |
| `rubrics/*.json` | 人工维护 → index.mjs:607 loadRubric → 决定审计维度 ✅（写侧人工） |
| `skills/*.md` | skill_draft 草稿 → promote_skills 人工入库 → index.mjs:3623 注入 ✅（半闭环） |
| 10 种高频 trace kind | tool_call/reflection_mined/safety_gate_block/control_turn/llm 等 → 多个分析脚本消费 ✅ |

## 五、处理建议（按优先级，本轮未执行）

1. **低风险清理**：删 4 个死开关 + `reflact_align` 拼写修正 + `_ab3_helper.mjs`/`selective_verification.mjs`/`task_profile.mjs`
   ——但删前需确认没有计划任务/文档脚本引用（已有 `ab_task_entry.py` 的教训）
2. **补反馈路径**（比删更有价值）：给 `tool_failure_heal`/`d1_probe_guard`/`handoff_gate`
   补定向分析——正好接上刚落地的 `tool_failure_ab_report.py`
3. **补可观测性**：`skill_card` trace 加 skill 名字段已够（是 `names` 不是 `name`，无需改）；
   幽灵打点按 git 时间区分新装/死代码
4. **文档纠正**：Verifier 验收员——要么实现，要么从 CHANGELOG/ROADMAP 标为"废弃"，
   不能继续宣称已落地
5. **34 个零引用脚本**：不急删——它们是一次性实验的历史记录，删除收益小、
   且"无法排除人工一次性调用"（无留痕）。建议移到 `tools/archive/` 而非删除

## 六、诚实边界
- 45 种"孤儿"的判定口径较严（通用展示不算消费）——部分可能是给人工看板用的，需人工确认
- 30 种幽灵打点未结合 git 时间逐条区分"新装未触发"vs"死代码"
- `.py` 零引用仅基于仓库文本+当前计划任务，无法排除人工命令行调用
- 本轮只审计，未删任何代码/开关/脚本
