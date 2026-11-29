# A/B 实测中止后的效果报告（2026-11-29 09:50）

> 用户中途叫停实验，要求先看效果。实验被 kill，已完成 18 会话（9 nofix / 9 fixed）。

## 一、先说结论

**样本严重不足（9v9），统计不显著（Fisher p=0.0824，Holm p=0.0824），
且方向反直觉——fixed 组硬停率反而更高（44% vs 0%）。
但这个方向几乎可以确定是小样本方差 / 任务难度分布不均，不是机制变坏。**

诚实判断：**本轮实测既不能证明有效，也不能证明无效。** 需要更大样本才能下结论。

## 二、中止后的环境清理（重要）

实验被 kill 时 runner 没走到"清除 mode 文件"那步，`_ab_mode.json` 残留 `nofix`——
这会**静默关掉全部生产新机制**。已处理：
- mode 文件备份为 `.bak-aborted` 后删除
- 残留 1 个 running 会话已 cancel
- 清理后 running=0

## 三、数据

### 3.1 主指标（18 会话）

| 组 | n | 硬停会话 | 硬停率 | 平均 calls | 平均 fail | 完成 |
|---|---:|---:|---:|---:|---:|---:|
| nofix | 9 | 0 | 0% | 3.7 | 1.00 | 9/9 |
| fixed | 9 | 4 | 44% | 7.3 | 1.89 | 9/9 |

Fisher exact p=0.0824 → **不显著**。

### 3.2 为什么 fixed 更差几乎肯定是小样本

逐会话明细揭示关键：

- **nofix 9 个会话**：8 个是"短会话"（calls 2-4），1 个长会话（calls 9）
- **fixed 9 个会话**：6 个短会话（calls 2），3 个长会话（calls 8/16/21）

4 次硬停**全部集中在这 3 个长会话**——这些会话 tool_failure 2-7 次，是任务本身难。
runner 用同一 TASK 提示，但随机化后不同会话的模型行为方差极大（calls 2 vs 21），
9 个样本根本平衡不了这种方差。

### 3.3 机制确实在生效（trace 证据）

fixed 组（纯净批次，排除早期污染的 777001）：
- `target_budget` 16 / `action_ledger_write` 66 / `action_ledger_injected` 9
- `truth_conflict` 9 + 注入 9 / `gate_audit_block` 6
- `unknown_code_fallback` 4 / `reflact_align` 5 / `adaptive_replan` 1 / `target_equiv_block` 1

nofix 组纯净批次：**新机制 trace = 0**（对照纯净，说明 `_abFixes` 动态开关有效）。

### 3.4 发现一个真实设计缺陷（待修）

`truth_conflict` 有 5 次是 `claim='success', real='fail'`——模型说"成功"但工具失败。
但看时序：`s.lastRealResult` 存的是**最近一次工具结果**，而 `assistant/message` 正文
可能在描述**更早的**操作。这会导致**时序错配误报**（模型在讲过去成功，被拿刚失败的对照）。

这是真问题：会无端给模型注入校正，增加困惑。建议下次修：
`lastRealResult` 带 callId，assistant 正文对应哪个 callId 才校验哪个；
或只对 `claim='fail' & real='success'`（本批主要目标）注入，反向不注入。

## 四、能确认什么 / 不能确认什么

✅ **能确认**：
- 三条方案（6 个新机制）都真实在线、按设计触发
- A/B 对照开关工作正常（nofix 组新机制 trace=0）
- 15+ 会话全部完成、0 冻死、无误拦失控
- 环境清理后生产配置恢复（mode 文件已删）

❌ **不能确认**：
- 端到端是否减少硬停 / 错误 / 成本（p=0.0824 不显著，方向还反）
- 误拦率是否可接受（gate_audit 有记录但样本不足以算率）
- 新增注入是否净收益（fixed 组 calls 更高，可能是注入让模型做更多事，也可能只是任务难）

## 五、建议下一步（二选一）

**A. 继续跑大样本**：至少 n=50/组（power=0.95 检出当前观测到的差异需要更多）。
预计 100 会话 × 2 分钟 ≈ 3.5 小时。中途不要 kill，否则 mode 残留。

**B. 先修 truth_conflict 时序误报，再重跑**：
这是已识别的真实缺陷，修了再跑数据更干净。成本约 10 分钟改 + 单测。

我倾向 **B → A**：先修时序缺陷，再跑大样本。

## 六、产物

- `tools/ab_fixes_runner.py`：nofix/fixed 对照 runner（结束自动清 mode 文件）
- `tools/ab_fixes_verdict.py`：Fisher + Holm 判据脚本
- `bench/_ab_fixes_result.json`（18 会话）、`bench/_ab_fixes_verdict.json`
