# 标准化评分（BFCL）改造后复测（2026-12-02 00:40）

> 用户问："之前不是有标准化评分吗？看看现在它的评分咋样。"
> 结论：**改造后没有掉分**——同 30 题配对，历史 27/30（90%）→ 改造后 30/30（100%）。
> 样本小（30 题），不能外推到全量 94%；但至少证明工具面改造没有破坏 function calling 合规率。

## 一、口径纠正（重要）

我一开始把"标准化评分"误认成 `tools/goal_verify.py` 的 KR 三态验证（PASS 2 / NM 4）——**那是战略目标验证，不是标准化评分**。

真正的标准化评分在 `docs/LEVERS_AND_BROAD_RESEARCH_20261124.md:18`：
> "## BFCL 标准化基线（2026-11-24）— 阶段 1 成果：第一次有了可对外比较的尺子"

- **BFCL V4 静态子集评测**：simple_python / multiple / parallel / irrelevance
- 判分：BFCL 官方 AST checker 原样使用，输出 `valid/total` + Wilson 95% CI
- 走**真实 dsh harness 会话**（`bfcl_harness_eval2.py` 用 bridge create + send），不是直连 llama-server
- 对比：agentlab.py / projectlab.py 直连 `:8081/v1/chat/completions`，**不经过 harness**，与本轮改造无关

## 二、历史基线（11-24，改造前）

| 类别 | 分数 | Wilson 95% CI | 来源 |
|---|---:|---|---|
| simple_python | 95/100 = 95.0% | [88.8%, 97.8%] | `_bfcl_result.jsonl` |
| multiple | 95/100 = 95.0% | [88.8%, 97.8%] | `_bfcl_multiple_result.jsonl` |
| parallel | 92/100 = 92.0% | [85.0%, 95.9%] | `_bfcl_parallel_result.jsonl` |
| **三类等权平均** | **94.0%** | — | `LEVERS...md:188` |
| irrelevance | 100/100 = 100% | — | `_bfcl_irrelevance_result.jsonl` |

## 三、改造后复测（12-02，同批题目配对）

脚本：`D:/Python/python.exe -B bfcl_harness_eval2.py <cat> 10`，每类 10 题（与历史前 10 题 id 完全相同）。

| 类别 | 历史同10题 | 改造后 | 变化 |
|---|---:|---:|---|
| simple_python | 10/10 | **10/10** | 持平 |
| multiple | 9/10 | **10/10** | +1 |
| parallel | 8/10 | **10/10** | +2 |
| **合计** | **27/30 = 90%** | **30/30 = 100%** | **+3 题** |

单题耗时 25-50s（中位 ~35s），与历史中位 15.3s 相比偏慢——可能与同时运行的其他任务有关，样本太小不结论。

## 四、途中修的基础设施 bug

BFCL 脚本第一次跑直接 FATAL：`FileNotFoundError` —— 脚本硬编码 `node/versions/22.22.2-6/node.exe`，
但当前版本已升到 `22.23.4-6`。修复：`bfcl_harness_eval.py` / `eval2.py` / `eval3.py` 三个脚本改为
**动态读取 `versions/current` 文件**解析 node 路径，兜底走 PATH——以后版本升级不再失效。

## 五、诚实边界

- 10 题/类样本太小：±1 题 = 10pp，**+3 题不能证明改造带来提升**，只能证明没有明显退化
- 全量 100 题/类需 ~3.5 小时（历史 parallel 100 题就跑了 66.5 分钟）；要得到可对外比较的 94% 对照分数，需要全量重跑
- 改造后 simple 的 `err=simple_function_checker:unclear` 提示仍有（8/10 题），但 `valid=True`——是 checker 的 warning 不是失败

## 六、状态

- 三类小样本结果已追加写入 `_bfcl_<cat>_result.jsonl`（新文件，与历史 `_bfcl_result.jsonl` 命名不同）
- BFCL 脚本 node 路径已永久修复（3 个文件）
- KR 三态评分（`goal_verify.py`）跑了最新一次：仍是 `PASS 2 / FAIL 0 / NM 4`——**与工具改造无关，4 项因基准设施缺失测不了**
- dsh 服务已恢复（之前不在运行，health 空），health 200
