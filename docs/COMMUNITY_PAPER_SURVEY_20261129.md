# 4 路调研综合：社区+论文如何解决本地 6 类 agent 错误（2026-11-29 08:05）

> 用户："充分调研一下社区和论文，这种情况怎么解决，要等子任务回来你再总结"
> 4 路独立调研（学术论文 / 工程框架 / 社区实战 / 专项方案）全部返回后综合。
> **全部基于检索到的真实来源；二手/待核实项已标注，不编造。**

## 一、一句话结论

四路调研在核心判断上高度一致：

> **对 35B 小模型，"让模型自己想明白"这条路被论文明确证伪；
> 有效方案全部落在"模型外部的确定性脚手架"上——
> 外部 watchdog + 工具指纹、框架写状态账本、工具真值校验，这三项四路全部命中。**

这不是推翻本地路线，而是**验证了本地路线是对的**，并指出了具体的下一步缺口。

## 二、最强证据（论文实证，非观点）

### 2.1 证伪"自我反思"的决定性证据

- **Huang et al., ICLR 2024, arXiv:2310.01798**：区分 intrinsic（无外部反馈）与 external
  self-correction。GPT-4 GSM8K **95.5% → 91.5%（1轮）→ 89.0%（2轮）**；
  GPT-3.5 CSQA **75.8% → 38.1%**。正确答案被改成错误的频率高于反向。
  此前工作的收益来自 **Oracle 标签决定何时停止**（是过滤，不是纠错）。
  → **只有外部反馈（单测/执行器/搜索）可用时 self-correction 才有效。**
- **小模型自报置信度近随机**：4 个 7B–14.7B 模型 AUROC **0.500–0.561**；
  Phi-4 错得最狠时自打 99.9 分；Heo et al. ICLR 2025 去除长度混淆后 AUROC 0.43–0.53。
  → **绝不能用模型自述做记忆/置信门控。**
- **Reasoning Trap (arXiv:2510.22977)**：强化 reasoning 反而放大 tool hallucination；
  ReCall-7B 上 R_NTA 90.2%→87.5%，作者结论 "prompt engineering is not a viable solution"。
  → **本地"注入提示别读"无效有实证支撑；已升级 ACI（降87%）方向正确。**

### 2.2 正面证据（外部脚手架有效）

- **SWE-agent (NeurIPS 2024, arXiv:2405.15793)**：**固定模型权重，只改 ACI**，
  SWE-bench Lite **11% → 18%（+7pp）**，消融 1.7–7.7pp。
  → 与本地 ACI 读守卫实证（55→7 次、降87%）互相印证。
- **ReflAct (EMNLP 2025, arXiv:2505.15182)**：仅改 prompt（状态-目标显式对齐），
  较 ReAct 平均 **+27.7%**、步数更少；消融证明必须显式表达"当前状态 M 与目标 G 的关系"。
- **ADaPT (NAACL 2024 Findings)**：只在失败处递归分解，成功路径不重规划；
  ALFWorld +28.3%、WebShop +27%、TextCraft +33%，**LLM 调用数不增加**。
- **Sheffler (arXiv:2509.20364)**：时序表达式监视工具调用事件序列；
  三 agent 系统换小模型后出现工具顺序违规，**监视器成功捕获** → 外部门控对小模型有效。
- **PALADIN (arXiv:2509.25238)**：恢复示例检索贡献最多 **+30 分**（可外部复现，无需训练）。
- **loopKey 指纹归一化 + 三层门控**（社区实测）：18 次运行→16 次在 2 次内停止，
  调用 **314→64**，费用 **$0.29→$0.05**。
- **外部注入低置信度标签**：4 模型纠错率 +3.7–22.5pp（Phi-4 3.5%→38.5%）；
  **但对正确步注入怀疑误伤 −22.8pp** → 门控信号必须精确，只打可疑处。
- **复合可靠性算术 (τ-bench pass^k)**：单次 95% 工具调用，3 步全对仅 0.95³=85.7%
  → 小模型必须靠确定性脚手架，不能靠模型自觉。

## 三、6 类错误的针对性答案

| 错误类型 | 学术概念 / 术语 | 社区/论文解法 | 证据强度 | 本地现状 |
|---|---|---|---|---|
| PROBE_LOOP 63次 | ToolScan **RAC**（Repeated API Calls）；MAST Step Repetition 15.7% | 工具指纹归一化+阶梯熔断；报错三要素（字段名/期望格式/实际值）；负结果缓存 | **A/B 论文实证+社区实测** | ACI 已有（降87%），可扩到通用工具指纹 |
| TOOL_DETOUR 45次 | 时序断言违规（improper tool sequencing） | 错误三分门控：瞬态→代码退避（不进上下文）；确定性→结构化报错**禁止换工具重试**；语义→模型决策 | A+B | 缺口：无"目标等价"判定 |
| HARD_STOP 73次 | AgentBench **TLE**：开源模型失败 36.9% | stopWhen 三层（≤15步/≤$0.01/连续失败5次）；断路器=**准入控制**（把工具从决策空间移除）；人工复位 | A+B+C | hardStepStreak=5 已有，但仅计数非准入控制 |
| RECALL_BLIND 4次 | MAST Loss of Conversation History 2.8%；Lost in the Middle（中间比无上下文更差） | **框架写的 action ledger**（非模型自写），置上下文首尾；每步强制引用 ledger 条目 | **A** | state board 已有，但内容/时机/所有权需查 |
| INTENT_DRIFT 4次 | ReflAct goal-state misalignment；ReAct 失败 47% 为推理错误 | ReflAct 式"状态 vs 目标关系"每步显式对齐；目标锚定首尾；todo 完成门控需副作用断言 | **A** | controlEverySteps=8 已有，漂移仍发生 |
| 工具失败幻觉 | tool-result confabulation / hallucinated-success 家族；根因 **action-effect modeling 缺失**（严格学术词 tool hallucination 分 selection/usage 两类，**不直接覆盖本现象**） | `ToolOutputGuardrail` 对工具真实返回校验；`PostToolUse` 替换工具输出；失败声明必须绑定 trace `tool_failure` 回执，否则判无效 | B+C（**社区无完全对应高赞帖，部分匹配**） | **唯一明显缺口**：无工具结果↔声称一致性检查 |

## 四、四路交叉验证矩阵结论

**四路全部命中（最高置信度）**：
1. 外部确定性 watchdog + 工具指纹归一化
2. 框架写状态账本（非模型自述）
3. 工具结果真值校验（真值 vs 声称）

**三路命中**：不靠模型自报置信度/反思；错误分类+确定性错误禁重试；目标锚定首尾+预算卸载。

**单路独有（谨慎对待）**：
- 断路器=准入控制（摘除工具而非仅计数）——工程框架路，但思想极契合本地
- ReflAct 状态-目标对齐——论文路，有 +27.7% 实证
- 缓存/指纹去重含负结果——框架+专项两路

## 五、社区已证伪的反模式（务必避免）

1. **调大 recursion_limit / max_iter** —— 官方："safety net, not control flow"；
   "set cap to 32 just means it loops 32 times instead of 100"
2. **纯 prompt 写"别读/别循环/要反思"** —— Reasoning Trap 实证几乎无效；
   Anthropic 官方："loop until done, don't be lazy" 会 cause over-work
3. **把计数/进度判断交给模型** —— HN 30文件 QA 案例，换确定性 harness 后"billion times more reliable"
4. **CLAUDE.md 堆满 + 到处 IMPORTANT** —— 官方 "probably won't fix it"；
   苏黎世联邦理工（待核实）称上下文文件让推理成本 +20–23%
5. **依赖模型自报置信度/自我反思** —— ICLR 2024 + 小模型 AUROC≈0.5
6. **无差别注入"怀疑"标记** —— 误伤正确步骤 −22.8pp
7. **只看参数完全相同判"连续失败"** —— 模型用大小写/空格绕过指纹（INV-2291↔inv-2291）
8. **judge 与被测同模型 / 只跑一次下结论** —— 47% 方差来自 seed noise
9. **超时当失败直接重试非幂等写操作** —— 重复副作用
10. **ToT 全树搜索 / Agent-C 约束解码** —— 10–100× token 或需 logit 级控制，本地不经济

## 六、ROI 最高的 3 条（可直接落地）

### P0-1 工具级断路器 + loopKey 指纹（覆盖 PROBE/TOOL_DETOUR/HARD_STOP）

**核心差异**：不是"再报错让它重试"，而是**超阈值把工具从模型可见决策空间移除**，
迫使换策略或承认失败；恢复需人工/Critic 授权（三态 Closed→Open→Half-open）。

- 指纹：`(tool, canonical_args, target)`，大小写/空格/前缀归一化，超时参数不参与
- 阶梯：第2次记录、第3次拦截、第6次终止
- 错误三分：瞬态→代码退避不进上下文；确定性（404/403/schema）→禁止换工具重试；语义→模型决策
- **本地已有基础**：READ_GUARD_ACI 已是这个思路的单工具特例（降87%）→ 扩展到通用工具

### P0-2 框架写 action ledger + 工具真值校验（覆盖 RECALL_BLIND / 工具失败幻觉）

**一次投入治两个问题**，且是其他方案的事实地基。

- ledger 由 harness 写：`{目标, 已完成动作+结果, 失败动作+原因, 待办ID}`，**置于上下文首或尾**
  （Lost in the Middle：中间比无上下文更差）
- 每步强制模型引用 ledger 条目，禁止说"看起来失败了"
- 工具返回后、喂回模型前：用真实 `tool_result` 覆盖模型声称；
  `tool_failure=0` 时框架禁止输出"工具报错"；叙述与真值矛盾时注入带证据的校正
- **注意**：不能让模型自写 scratchpad 当事实源（AUROC≈0.5）

### P1-3 结构化报错三要素 + 按需重规划（覆盖 PROBE/TOOL_DETOUR）

- 报错必须含：字段名 + 期望格式 + 实际值；file-not-found 附建议路径
- 只在 watchdog 触发或执行器真失败时调用 planner 重写**剩余**计划（ADaPT），
  最多 3 次恢复预算，超限明确失败/人工介入
- 可用 ReflAct 式 thinking 模板：`当前状态 → 与目标差距 → 下一步动作`（仅改 prompt，+27.7%）

## 七、A/B 验证设计（避免单层指标陷阱）

项目历史教训：`moe-cache-cpu-share` 让 decode +37% 但端到端慢 2.4 倍。任何"改进"必须：

1. **主指标**：端到端任务成功率 + 每任务成本（不是 probe count、不是 decode t/s）
2. **诊断指标**：错误类型分布（用 `ab_error_summary.py`）、调用次数、token 消耗
3. **必须测误拦率**：正常重试被断路器误杀的比例——这是 P0-1 最大盲区（原文未给数据）
4. **统计纪律**：≥3 seeds 报 mean±std；locked holdout 防 eval overfitting；
   Holm 校正；judge 不能用同模型；不把失败 case 塞回评估集（Goodhart 定律）
5. **现有工具**：`ab_randomized_runner.py`（已修稳，0 冻死）+ `ab_hardstop_verdict.py`
   + `error_taxonomy.py`（15 类）+ `ab_error_summary.py`

## 八、诚实边界

- **社区路明确声明**：未找到"模型声称工具报错但 trace 显示成功"的完全对应高赞帖；
  最接近的是 ReAct 自写 Observation 幻觉 / autoregressive anchoring / Openlayer Silent Failures（反向）
  → **按"部分匹配"处理，不能当社区共识**。
- HN/Reddit 正文被反爬拦截，其内容来自搜索索引摘要，逐条标注待核实；
  LangGraph #6731、Simon Willison、Anthropic 官方页三处已 WebFetch 直接验证。
- 论文路标注了待核实清单：Theron 真实 arXiv 编号（网传 2511.18128 实为物理论文，勿引用）、
  VeriGuard 编号、ReWOO 的 5×/+4pp 一手出处、Reflexion 部分二手数字口径不一。
- 专项路的 PALADIN/Fission-GRPO 是训练型，**本地不可直接用**（违反"不改权重"约束），
  仅借鉴其"恢复示例检索"思想。
- 所有方案都是**方向性建议**，本地效果必须 A/B 验证；不能直接把论文数字外推到本地 35B。

## 九、来源（关键，均真实可查）

**论文**：Huang ICLR'24 arXiv:2310.01798 / Shinn Reflexion NeurIPS'23 arXiv:2303.11366 /
Madaan Self-Refine NeurIPS'23 arXiv:2303.17651 / Gou CRITIC arXiv:2305.11738 /
Kim ReflAct EMNLP'25 arXiv:2505.15182 / Yao ReAct ICLR'23 arXiv:2210.03629 /
Prasad ADaPT NAACL'24 arXiv:2311.05772 / Liu AgentBench ICLR'24 arXiv:2308.03688 /
Kokane ToolScan ICLR'25 Workshop arXiv:2411.13547 / Patil Gorilla arXiv:2305.15334 /
Liu Lost in the Middle TACL'24 arXiv:2307.03172 / Chhikara mem0 ECAI'25 arXiv:2504.19413 /
Cemri MAST arXiv:2503.13657 / Zhu AgentDebug arXiv:2509.25370 /
Sheffler arXiv:2509.20364 / Paladin arXiv:2509.25238 / Fission-GRPO arXiv:2601.15625 /
Reasoning Trap arXiv:2510.22977 / BouncerBench arXiv:2506.17812

**官方/社区**：Anthropic Claude Code Best Practices（已验证）/
Anthropic Agent SDK Hooks + Permissions / LangGraph fault-tolerance + issue #6731（已验证）/
OpenAI Agents SDK ToolOutputGuardrail / CrewAI cache / smolagents planning_interval /
Simon Willison designing-agentic-loops（已验证）/ HN "agents need control flow, not more prompts" /
r/ollama function calling 实测 / r/LocalLLaMA strict:true 实测

## 十、下一步

本轮只做调研，不改任何生产配置。若用户要落地，建议先做 **P0-2（action ledger + 工具真值校验）**
——它是唯一同时覆盖"失忆"和"幻觉"两个新类型、且能补本地唯一明显缺口的方案，
改动集中在脚手架层、零模型依赖，可用现成 A/B 基础设施验证。
