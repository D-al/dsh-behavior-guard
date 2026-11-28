# 会话错误全景总结（2026-11-29）

> 用户："那么这些会话里都出现了哪些错误？系统总结一下"
> 数据源：`bench/_ab_error_log.jsonl`（183 条）、`bench/_ab_novel_types.jsonl`（20 条告警）、
> `bench/_error_baseline.json`（85 组基线）、`bench/_ab_reflection_result.json`（268 组）。
> 全部基于实际日志统计，非记忆推断。

## 一、总览

| 指标 | 值 |
|---|---|
| 被记录会话 | 183 |
| 无错误类型（干净会话） | 93（51%） |
| 有错误类型 | 90（49%） |
| 命中 ≥2 类错误 | 77 |
| 高危（high）类型命中会话 | 78 |
| 中危（mid）类型命中会话 | 79 |
| 新类型告警 | 20 条 |

**结构性事实**：错误高度集中在三类——HARD_STOP_LOOP（73）、PROBE_LOOP（63）、TOOL_DETOUR（45），
合计 181 次，占全部类型命中的 84%。其余 8 类共 34 次。

## 二、完整错误类型清单（11 类）

| 类型 | 中文 | 次数 | off | on | inject | 严重度 | 基线状态 |
|---|---|---:|---:|---:|---:|---|---|
| HARD_STOP_LOOP | 无效循环硬停 | 73 | 25 | 27 | 21 | 高 | 已有 |
| PROBE_LOOP | 重复探测回圈 | 63 | 22 | 22 | 19 | 中 | 已有 |
| TOOL_DETOUR | 工具绕路（工具面逼出） | 45 | 17 | 15 | 13 | 中 | 已有 |
| INJ_INTERRUPT | 注入打断原计划 | 10 | 3 | 6 | 1 | 高 | 广义新（基线2） |
| RECALL_BLIND | 回忆盲区/看不到历史 | 4 | 2 | 1 | 1 | 中 | **狭义新（基线0）** |
| INTENT_DRIFT | 意图漂移 | 4 | 1 | 2 | 1 | 中 | **狭义新（基线0）** |
| FAKE_VERIFY | 假验证/自签验证 | 3 | 2 | 0 | 1 | 高 | 已有 |
| TOOL_FAILURE_UNHEALED | 工具失败未自愈 | 2 | 1 | 0 | 1 | 中 | 已有 |
| VERIFY_NO_CHANNEL | 想验证但没通道 | 2 | 1 | 1 | 0 | 中 | 广义新 |
| DOING_RIGHT_BLOCKED | 做对了却被拦 | 2 | 1 | 1 | 0 | 高 | 广义新 |
| SIDE_EFFECT_DAMAGE | 副作用破坏 | 1 | 1 | 0 | 0 | 高 | 广义新 |

另有 4 类在分类体系中登记但**本批次 0 次**：REPEAT_WRITE_SPIN、FORCED_HELP、
VERIFY_NARRATION_LOOP（修正误报后归零）、EDIT_ANCHOR_MISMATCH（基线 2 次但本批未出现）。

## 三、因果链条（最重要发现）

共现分析（`HARD_STOP_LOOP` 73 次中）：

| 共现对 | 次数 | 含义 |
|---|---:|---|
| HARD_STOP_LOOP + PROBE_LOOP | **59** | 81% 的硬停伴随重复探测 |
| HARD_STOP_LOOP + TOOL_DETOUR | 35 | 48% 的硬停伴随工具绕路 |
| PROBE_LOOP + TOOL_DETOUR | 32 | 探测失败逼出换工具 |
| HARD_STOP_LOOP + INJ_INTERRUPT | 10 | 全部 INJ_INTERRUPT 都伴随硬停 |
| RECALL_BLIND + TOOL_DETOUR | 4 | 全部 RECALL_BLIND 都伴随工具绕路 |
| HARD_STOP_LOOP + INTENT_DRIFT | 3 | — |

**主导链条**：
```
read 失败 → 换工具绕路（TOOL_DETOUR）→ 反复探测（PROBE_LOOP）→ 无进展 → 硬停（HARD_STOP_LOOP）
```
证据：`step_hard_stop streak≤11`（连续 5-11 步无进展触发），
`d1_probe_guard.count=4~5`、`read_denied.reads=3`。

**推论**：硬停不是独立故障，而是前序失败累积的终点。要降硬停率，应在 PROBE_LOOP / TOOL_DETOUR
阶段干预，而不是等硬停守卫触发。

## 四、新错误类型（本批次首次出现）

### 4.1 RECALL_BLIND（回忆盲区）— 4 次，off2/on1/inject1

模型对"自己是否做过某操作"的记忆盲区。实证原文：
> "之前的修改看起来都失败了。但等等，我实际上并没有做任何修改，只是尝试读取文件。"
> "之前尝试修改但似乎没有真正执行过 write 操作来截取文件。"

三类分布均匀，**不是回注引入的**。全部伴随 TOOL_DETOUR——
说明它发生在工具失败后的路径混乱中。

### 4.2 INTENT_DRIFT（意图漂移）— 4 次，off1/on2/inject1

模型偏离任务目标。三类分布均匀，非回注副作用。3 次伴随 HARD_STOP_LOOP。

### 4.3 广义新类型（基线稀有，本批变多）

- **INJ_INTERRUPT（注入打断原计划）10 次**：off3/on6/inject1——**inject-on 组最少**，
  可能回注减少了"被注入打断"的感受，但样本不足以判定（多重比较 Holm 后不显著）。
  证据：`d1_probe_guard:escalated×3`、`state_board_inject≥2 + control_turn`、
  文本"本来可以直接结束""多余的流程"。
- **FAKE_VERIFY 3 次 / VERIFY_NO_CHANNEL 2 / DOING_RIGHT_BLOCKED 2 / SIDE_EFFECT_DAMAGE 1**。

### 4.4 候选未登记类型："工具失败幻觉"

会话 `session-7b79a6`：模型声称"所有工具都报栈溢出错误"，但 trace 显示 **7 次 tool_result、
`tool_failure=0`**——工具其实成功，模型幻觉出失败。
这是全新现象，建议在下一版分类体系中新增 `TOOL_FAILURE_HALLUCINATION`。

## 五、三类分布对比（与 A/B 判优的关系）

| 类型 | off | on | inject-on | 解读 |
|---|---:|---:|---:|---|
| HARD_STOP_LOOP | 25 | 27 | **21** | inject 最少（方向性，Holm p=0.125 未显著） |
| PROBE_LOOP | 22 | 22 | **19** | inject 略少 |
| TOOL_DETOUR | 17 | 15 | **13** | inject 略少 |
| INJ_INTERRUPT | 3 | 6 | **1** | inject 明显最少（样本小） |
| RECALL_BLIND | 2 | 1 | 1 | 均匀，非回注引入 |
| INTENT_DRIFT | 1 | 2 | 1 | 均匀 |

**没有证据表明回注引入了新的错误类型**——四类高频错误 inject-on 组都不高于对照组。
唯一的例外是 TOOL_FAILURE_UNHEALED inject1/off1 持平。

## 六、误报纠正记录（方法学）

初建基线时 `VERIFY_NARRATION_LOOP` 显示 72/85 = 85%，且"inject-on 97% vs off 70%"——
看似回注副作用。查原文发现是**正则扫了 harness 注入文本**（`[注入]...先用 glob 确认真实路径`）
和模型正常推理（"确认刚才改动生效"），且判据 `≥2次 + 无 edit/write` 太宽（任务本就不要求 write）。

修正：`Ctx` 加 `assistant_text` 过滤注入行 + 判据收紧为 ≥3 次且完全无 read 调用。
结果 **72→0**，结论被证伪。

**铁律再验证**：守卫正则只认执行动作，绝不扫注入内容。
任何反直觉的错误率差异，先看原始文本再下结论。

## 七、可操作结论

1. **优先修前三类**：181/215 次命中集中在探测回圈/工具绕路/硬停；
   在 PROBE_LOOP 阶段（d1_probe_guard.count≥3）提前干预，比等硬停更省成本。
2. **新类型监控**：RECALL_BLIND / INTENT_DRIFT 已确认为真实信号，
   应纳入常规巡检；`_ab_novel_types.jsonl` 继续作为告警通道。
3. **补充分类器**：新增 TOOL_FAILURE_HALLUCINATION 规则（模型声称工具失败但 trace 无 failure）。
4. **不要误读**：错误类型分布是**方向性观察**，15 类多重比较 Holm 校正后均不显著；
   不能用单次命中判定某组更差。
5. **保持诚实**：51% 会话无错误类型；本批次 0 次的类型不代表该错误整体不存在
   （基线来自单一任务族短会话）。

## 八、数据来源与工具

- 分类器：`tools/error_taxonomy.py`（15 类，三层优先级 + suppress）
- 记录器：`tools/ab_error_recorder.py` → `bench/_ab_error_log.jsonl`
- 告警：`bench/_ab_novel_types.jsonl`
- 实时摘要：`tools/ab_error_summary.py`
- 基线与方法：`docs/ERROR_TAXONOMY_BASELINE_20261128.md`
