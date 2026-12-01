# 决策真相表（常驻索引）

> **用法**：任何"X 做过没有 / X 是否只在兜底 / 当前结论是什么"类判断，
> **先查本表**，命中后按 Evidence 精准读文件，不得仅凭 grep 局部或旧记忆下结论。
> 完整论证在 `decisions/ADR-*.md`；本表只存 ID + 状态 + 一句话 + 指针。
> 更新规则：只新增行 + 老行标 `superseded_by`，不改 `claim`；无 Evidence 不得标 `accepted`。

## 一、本轮误判纠正（2026-12-01，必读）

| ID | 判断问题 | 结论（一句话） | 状态 | Evidence（必读） |
|---|---|---|---|---|
| D-001 | 工具面裁剪做过吗？ | **做过**：全量证据 37 会话/1959 调用，前 7 工具 95.7%；S22 禁用入口拦截已落地；ADR-0028 拍板三层原则 | accepted | `docs/TOOL_SURFACE_EVIDENCE_20261122.md`; `decisions/0028-*`; `index.mjs` 的 `DISABLED_TOOLS` + `tools/test_disabled_tools.mjs` |
| D-002 | dsh 支持 per-step 动态工具面吗？ | **技术可行且本机已静态验证**：ADR-0029 推翻 ADR-0028；本机 rc.3 的 `dsh-tools/src/index.ts` 实有 `tools.restrict({allow,deny})` + `register()`，比文档更强。**但运行时 `ctx.tools` 对该 ctx 可见性未验证** | accepted | `decisions/0029-dynamic-tool-surface-exploration.md`; `docs/DYNAMIC_TOOL_POINT_SMOKE_20261201.md`（asar 源码实证）|
| D-003 | 程序验收只在超时兜底吗？ | **不是**：2026-11-30 已升级为 present 交付前真实独立验收 | accepted | `index.mjs:258-264`（`verifyEnabled:true` / `presentGateEnabled:true` / `maxPresentGatePerSession:4`）|
| D-004 | Critic/审计/验收用不同模型吗？ | **没有**：全部 `cfg.model` = 同一 35B，只换 temperature/top_k | accepted | `index.mjs:226` + `index.mjs:2592`（`model: cfg.model`）|
| D-005 | 工具消歧规则（edit vs write）做过吗？ | **做过**：S22 已在 AGENTS.md:246-270 写好完整触发条件表 | accepted | `config/AGENTS.md:246-270`（"工具选择触发条件（S22）"）|
| D-006 | 本机 rc.3 有动态工具面 API 吗？ | **有且已落地**：`tools.restrict({allow})` 运行时验证通过，生产已开启（15→8 工具），A/B 完成率 3/3 vs 2/3 | accepted | `docs/DYNAMIC_TOOL_POINT_SMOKE_20261201.md`; `docs/DYNAMIC_TOOL_POOL_LANDED_20261201.md`; trace 的 `tool_pool` 事件 |

## 二、引擎与模型（本轮实测结论）

| ID | 判断问题 | 结论 | 状态 | Evidence |
|---|---|---|---|---|
| D-010 | 物理层卸载（SSD/KV移CPU/cache-ram）有用吗？ | 全部否决 | rejected | `docs/ENGINE_REWRITE_EVAL_20261130.md`; `docs/KV_TO_CPU_EVAL_20261201.md` |
| D-011 | 引擎算子重写能提速吗？ | 否决：ALU 仅 7-10%，瓶颈是 DDR 延迟 | rejected | `docs/Q35_ENGINE_DESIGN_FINAL_20261201.md` |
| D-012 | 跨层 router 预取可行吗？ | 否决：本机跨层专家重合度仅 3.0% | rejected | `docs/Q35_ENGINE_DESIGN_FINAL_20261201.md`; `moe_trace.bin` |
| D-013 | 投机 nmax 越长越快吗？ | 20K 下 nmax10 快 8.8%，但工具调用崩 14.3pp（multi -50pp）→ 保持 nmax3 | rejected | `docs/MTP_NMAX_SCAN_20261201.md` |
| D-014 | MACaQ-R 能替换现模型吗？ | 不换：质量持平 83.3%，但无 MTP 层导致速度 -20% | rejected | `docs/MACAQ_R_EVAL_20261201.md` |
| D-015 | _MODEL 注意力/带宽瓶颈在哪？ | CPU 侧专家 matmul，有效带宽 15/40 GB/s，延迟暴露 | accepted | `docs/Q35_ENGINE_FIRST_PRINCIPLES_DESIGN_20261201.md` |

## 三、核心铁律（跨会话约束）

| ID | 规则 | 状态 | Evidence |
|---|---|---|---|
| D-020 | 加速必须用端到端验证，decode t/s 是误导性指标 | accepted | `decisions/0007-reject-moe-cpu-share.md` |
| D-021 | 中文思维链锚点必须是自述句，不能是命令句 | accepted | `decisions/0006-chinese-anchor-self-narration.md` |
| D-022 | 性能异常判定必须连续采样 token ≥2 次；单帧 util/功耗只能做疑似信号 | accepted | `decisions/` + 工作记忆 1345 行 |
| D-023 | 外部 benchmark 必须核对：测哪一层、预测哪个维度、对比基线是什么 | accepted | 本轮多次误判后沉淀（2026-12-01）|
| D-024 | 盘点现状先读运行版代码相关段落 + 查本表，不能只 grep 关键词 | accepted | 本轮 D-001/D-003 两次误判后沉淀（2026-12-01）|
| D-025 | 工具池 A/B 耗时更长是工具裁剪造成的吗？ | **不是**：真因是 step2+ 无条件复现"我得先确认刚才那次改动"锚点（97%/410of422），虚构待验证任务；ON组抽样偏差 | accepted | `docs/WHY_TOOLPOOL_SLOWER_20261201.md`; `reasoning_dump.txt` |
| D-026 | 幻觉是上下文污染没清干净吗？harness 怎么放大？ | **已修复**：不是残留污染也不是"内化"——运行版template（llama启动参数指向）的_gate每轮实时注入带预设话术；harness四路放大：带预设/语域同构/回读被safety gate return短路致8-14次/[harness]成新触发源。阶段0已修：锚点改条件句+退出句、回读前移gate、计数按轮重置→写文件任务13步降4步幻觉归零 | accepted | `docs/ANCHOR_ROUTING_PHASE0_LANDED_20261201.md`; `docs/NO_WEIGHT_CHANGE_MECHANISM_20261201.md` |
| D-027 | 锚点该全替代事后拦截吗？ | **不**：分层——锚点管高频机械纠正（15种注入484+394+218次），事后gate保留低频高风险兜底。调研反证：reactive质量优于proactive(Shepherding)、强纠正提示65%正常问题误报(Cancer-Myth) | accepted | `docs/ANCHOR_ROUTING_DESIGN_20261201.md`（含一手依据）|
| D-028 | 用锚点让模型自评任务复杂度决定建todo吗？ | **不采纳**：纯提示"plan only when necessary"退化为全规划/不规划(arXiv:2509.03581)；弱模型自我批评d=-0.14~-0.33幻觉+2pp(arXiv:2601.00513)；错误开头15%掉20分(arXiv:2505.07787)。改为确定性规则判复杂度+锚点只传结果，已落地needsTodo仅complex触发 | accepted | `docs/ANCHOR_SYSTEM_DESIGN_20261201.md`; `index.mjs` taskProfile |

## 四、维护规则
1. 只记录"重复犯错两次"或"跨会话约束"的决策——不把本表当日记
2. 每条必须有 `Evidence`（文件路径 / `path:line` / commit）；无证据不得 accepted
3. 结论变了：新增行 + 老行标 `superseded_by`（例如 D-002 supersedes ADR-0028 的结论）
4. 本表控制 200 行内；明细留在 `decisions/*.md` 与 `docs/*.md`，用指针不用复制
