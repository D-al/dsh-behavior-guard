# 哪些错误类型还没修复（2026-11-29 09:10）

> 用户问："那还有哪些错误类型是还没修复的？"
> 方法：把 11 类错误（183+条日志）逐一对照**实际存在的机制代码**和**新机制上线后的真实会话**，
> 分三层判定。不把"有机制"当成"已修复"——本地教训：20+ 守卫全开错误仍发生。

## 一、判定框架（三层）

| 层级 | 含义 | 判据 |
|---|---|---|
| **A 已覆盖·待判优** | 有专门机制、新机制上线后仍发生但属任务固有难度 | 有确定性门控 + 真实 trace 命中；无端到端 A/B 证明收益 |
| **B 部分覆盖·有缺口** | 有机制但只覆盖部分场景/时机 | 检测判据窄、或只打点不阻断、或触发时机晚 |
| **C 无针对性机制** | 没有真正针对该错误的干预 | 只有通用护栏，无专门检测/门控 |

## 二、逐类判定

| 错误类型 | 次数(off/on/inj) | 层级 | 现有机制 | 缺口 |
|---|---:|---|---|---|
| HARD_STOP_LOOP | 77 (27/28/22) | **A** | hardStepStreak=5 + 断路器 terminate=6 + ADaPT 重规划 | 阈值经验值未调优；新批次仍发生4次 |
| PROBE_LOOP | 68 (25/23/20) | **A** | readGuard + readDedup + D1 probe guard + 断路器 block=3 + patternLock | 新批次仍5次（最多的一类）——见 §3 |
| TOOL_DETOUR | 47 (18/15/14) | **A** | toolFailureHeal + errorPlaybook三要素 + 断路器错误三分 | 换工具绕路本身无专门拦截（"目标等价"未判定） |
| INJ_INTERRUPT | 10 (3/6/1) | **B** | 注入预算(1次/1200tok) + classifier + 控制回合 | 预算控量不控"打断时机"；inject组最少但样本小 |
| FAKE_VERIFY | 4 (3/0/1) | **B** | verifyOnStop + verifyOnEdit + deepCheck + deterministicReadback + **truthCheck** | 新批次仍有1次——truthCheck 只查工具回执，不查"验证叙述" |
| RECALL_BLIND | 4 (2/1/1) | **A** | **actionLedger(框架写)** + stateBoard + continuity + plannerCheck | 账本刚上线，尚无足够样本验证；新批次0次 |
| INTENT_DRIFT | 4 (1/2/1) | **C** | driftSignal(关键词覆盖率<0.25) + control回合 + ADaPT | **只检测"用户改需求"，检测不到"模型自己跑偏"**——见 §4 |
| TOOL_FAILURE_UNHEALED | 3 (1/1/1) | **B** | toolFailureHeal + truthCheck | 新批次仍有1次；healer 只对已知错误码生成提示，UNKNOWN 码不处理 |
| VERIFY_NO_CHANNEL | 2 (1/1/0) | **B** | verifyOnStop + executorEnabled(代执行) | 有通道但模型"想不到用"——提示层问题，无确定性触发 |
| DOING_RIGHT_BLOCKED | 2 (1/1/0) | **B** | disambiguation + dangerGuard | 做对了却被拦=**误拦**，属于门控假阳性，无专门审计 |
| SIDE_EFFECT_DAMAGE | 1 (1/0/0) | **B** | detectSideEffectDamage（只读文本识别） | 只检测不阻断；且靠正则扫文本（项目铁律禁止扫内容判真值） |

## 三、重点缺口分析

### 3.1 PROBE_LOOP —— 新批次仍最多（5次），为什么挡不住

新机制已上：断路器 blockAt=3、readGuard=3、readDedup、D1 probe guard。仍发生的原因：

1. **断路器只拦"确定性失败"**（ENOENT/403/schema）——而探测回圈里很多是
   `UNPRODUCTIVE`（glob 空结果、超时、200但空），这些被归类为 semantic/transient，**不累加**。
   这是我在本轮修复误拦时做的取舍：防误杀优先，代价是漏掉部分真实回圈。
2. **D1 probe guard 是"注入+硬标记"不是"接口拒绝"**——研究已证明（Reasoning Trap、
   Anthropic 官方）提示类对 35B 效果有限；本地 11-27 把 read 升级成 ACI 后降87%，
   但 D1 覆盖的是"同名调用≥3且≥2次失败"，仍走注入路径。
3. **"目标等价"未判定**——read 失败→pwsh→glob 访问同一目标被视为不同指纹，绕开断路器。
   学术上属 temporal assertion 违规（improper tool sequencing），本地无专门检测。

**要真正修**：把"目标等价"纳入指纹（同一 path 的 read/pwsh/glob 算同一逻辑调用），
且对 UNPRODUCTIVE 类设独立预算（不与确定性失败混算）——但需先解决误拦问题。

### 3.2 INTENT_DRIFT —— 唯一完全无针对性机制的 C 类

现有 driftSignal 判据：`初始任务 vs 最新指令的关键词覆盖率 < 0.25`。
这检测的是**用户改需求**（initial≠latest），不是**模型自己跑偏**。
模型在长任务中逐渐偏离原目标时，initial 和 latest 都没变 → 永远不会触发。

论文给的答案是 ReflAct：每步显式写"当前状态 M 与目标 G 的关系"，
消融证明必须显式表达关系（仅口述状态或仅口述目标收益甚微，+27.7% → 各部分几乎无收益）。
我已实现 `thinkingTemplate()` 模块但**未接入 chat template**（风险高，留待后续）——
所以这一类实际上**没有生效的干预**。

**要真正修**：把 ReflAct 三段模板接入 pre-step 控制回合注入（低风险路径，
不动 chat_template_zh.jinja 的 thinking 锚点），每 N 步让模型显式对齐"当前状态 vs 目标"。

### 3.3 FAKE_VERIFY —— truthCheck 只查了一半

新加的 truthCheck 检测"工具回执 vs 模型声称"，但 FAKE_VERIFY 是"假装验证了"
（声称跑过测试/检查，实际没跑）。这类没有结构化回执可对照——
除非 `verifyOnStop` 要求提供命令+输出证据（已有），但新批次仍有1次。

**要真正修**：把"验证声明"绑定 deterministic readback 的硬证据（已有 `deterministicReadbackEnabled`），
无证据的验证声明直接判为无效——现有机制已具备组件，缺的是把"验证声明"纳入一致性校验。

### 3.4 误拦类（DOING_RIGHT_BLOCKED / SIDE_EFFECT_DAMAGE）

这两类不是"模型犯错"，是**harness 自己犯错**：
- DOING_RIGHT_BLOCKED = 模型做对了但被门控拦住（假阳性）
- SIDE_EFFECT_DAMAGE = detectSideEffectDamage 靠正则扫文本，可能误判

本地 11-20 已有"误报纠正"教训（VERIFY_NARRATION_LOOP 72→0）。
这类需要的是**假阳性审计**：统计被拦后模型实际是否在做正确的事，
而不是加更多门控。

## 四、新机制上线后的真实验证（15 会话）

```
seed=999001 (9): PROBE 5 / HARD_STOP 4 / TOOL_DETOUR 2 / FAKE_VERIFY 1 / UNHEALED 1
seed=999002 (6): 见上合并
7/15 会话无错误，8/15 有错误，三组分布均匀
```

**结论**：新机制生效（trace 有打点、无误拦、0 冻死），但**未证明端到端减少错误**。
这与我在交付报告里的诚实边界一致——只做了冒烟验证，没做判优。

## 五、按 ROI 排序的待修清单

| 优先级 | 错误类型 | 建议 | 成本 | 证据 |
|---|---|---|---|---|
| **P0** | INTENT_DRIFT（C类） | ReflAct 三段模板接入 pre-step 控制回合 | 低 | +27.7% 论文实证，模块已写好未接线 |
| **P0** | PROBE_LOOP（A类最大） | 目标等价指纹 + UNPRODUCTIVE 独立预算 | 中 | 本批最多；论文 temporal assertion |
| **P1** | FAKE_VERIFY | 验证声明绑定 deterministic readback 硬证据 | 中 | 已有组件，缺接线 |
| **P1** | TOOL_FAILURE_UNHEALED | healer 支持 UNKNOWN 码兜底策略 | 低 | 只对已知码生成提示 |
| **P2** | 误拦类审计 | 假阳性统计 + 门控阈值回调 | 中 | 11-20 误报教训 |
| **P2** | VERIFY_NO_CHANNEL | 让 verify-on-stop 主动提示代执行通道 | 低 | 提示层 |
| **P3** | INJ_INTERRUPT | 控制"打断时机"而非只控数量 | 高 | inject组最少，样本不足 |

## 六、诚实边界

1. **"未修复"不等于"机制不存在"**——A/B/C 是"覆盖充分度"分层，不是有无。
2. 新批次 15 会话样本太小，错误次数波动大；单次结果 ±10%，不能据此判机制无效。
3. 本报告基于 2026-11-29 09:05 的代码状态；新机制刚上线 30 分钟。
4. 未做完整 A/B 判优（≥3 seeds × 105/组 + Holm），所有"效果"均为方向性。
