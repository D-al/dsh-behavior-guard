# BFCL 全量三类改造前后对比（2026-12-02 11:20）

> 用户要求："全部跑完，需要看看我们提升了多少。"
> 结论：**94.0% → 96.0%，+2.0pp（修 10 题 / 退 4 题）**。方向上正向，但 McNemar p=0.180 **统计不显著**。

## 一、结果总表（三类各 100 题，逐题配对）

| 类别 | 历史（11-24） | 改造后（12-02） | 净变化 | Wilson 95% CI（改造后）| McNemar p |
|---|---:|---:|---|---:|---:|
| simple_python | 95/100 = 95.0% | **97/100 = 97.0%** | +2（修3/退1）| [91.5, 99.0] | 0.625 |
| multiple | 95/100 = 95.0% | **98/100 = 98.0%** | +3（修4/退1）| [93.0, 99.4] | 0.375 |
| parallel | 92/100 = 92.0% | **93/100 = 93.0%** | +1（修3/退2）| [86.3, 96.6] | 1.000 |
| **三类等权平均** | **94.0%** | **96.0%** | **+2.0pp** | — | — |
| **合计（300 题）** | **282/300 = 94.0%** | **288/300 = 96.0%** | **+6（修10/退4）** | — | **0.180** |

## 二、最大发现：参数值类型错误（value_error）被清零

300 题的错误类型分布：

| 错误类型 | 历史 | 改造后 | 变化 |
|---|---:|---:|---|
| `value_error:string` | 4 | **0** | **−4** |
| `value_error:list/tuple` | 1 | **0** | **−1** |
| `value_error:others` | 1 | **0** | **−1** |
| `parallel:cannot_find_match` | 6 | 4 | −2 |
| `type_error:nested` | 2 | 3 | +1 |
| `parallel:wrong_count` | 2 | 3 | +1 |
| `wrong_func_name`（函数名幻觉）| 2 | 2 | 0 |
| **错题总数** | **18** | **12** | **−6（−33%）** |

**`value_error` 三类合计 6 例 → 0 例**，这是最结构性的改善。推测原因：
smart_* 工具替换后，工具面的 schema 更精简（原生 read/edit 有 offset/limit/old_string/replace_all 等长参数，
smart_* 的描述更短更聚焦），**减少了 system prompt 里工具定义对模型注意力/参数取值精度的干扰**。

但 **函数名幻觉（wrong_func_name）持平 2→2**——不是工具面能解决的，属模型层能力问题。

## 三、逐题差异清单

**从错变对（10 题）：**
- simple：`_35`（数值算错→对）、`_86`（函数名幻觉→修复）、`_91`（参数值不精确→修复）
- multiple：`_9`（函数名幻觉→修复）、`_58`/`_93`（value_error:string→修复）、`_92`（value_error:list/tuple→修复）
- parallel：`_32`/`_45`/`_89`（cannot_find_match→修复）

**从对变错（4 题）：**
- simple：`_13`（`x^2` 写成 `x**2` → type_error:nested）
- multiple：`_36`（新出现函数名幻觉）
- parallel：`_38`（cannot_find_match）、`_71`（wrong_count）

## 四、诚实判断

**可以说**：
- 改造**没有损害** function calling 能力（三类无一类下降）
- 方向一致正向：三类全部 +1~+3pp，错题总数 −33%
- 参数值类型错误清零是结构性变化，不是单题噪声

**不能说**：
- 不能说"提升 2 个百分点"是确定的——McNemar p=0.180（>0.05），统计上不显著
- 单次运行、温度 0.7，存在采样随机性；修 10 退 4 中若有 3 题翻转，结论就回到持平
- 样本 300 题对 2pp 的效应量偏小（要检出 2pp 需约 2000+ 题）

**要确认的话**：每类再跑 2 次（或换 seed 跑 3 轮），看 +2pp 是否稳定复现。成本约 6 小时。

## 五、本次评测修的基础设施问题

1. **BFCL 脚本 node 路径硬编码失效**：三个脚本写死 `node/versions/22.22.2-6/node.exe`，实际已升到 `22.23.4-6` → 改为动态读 `versions/current`，兜底 PATH。
2. **multiple/parallel 历史与新结果同文件**：脚本 append 模式导致历史被新结果覆盖，对比恒为 +0（第一次跑出 +0 时发现）→ 评测前备份到 `_bfcl_history_backup_20261202/`，对比时严格取备份前 100 行。
3. 分析脚本 `bfcl_compare.py`：输出逐题配对 + Wilson CI + McNemar 精确检验。

## 六、产物

- 结果：`_bfcl_simple_python_result.jsonl`（110 行）/ `_bfcl_multiple_result.jsonl`（210）/ `_bfcl_parallel_result.jsonl`（210）
- 历史备份：`_bfcl_history_backup_20261202/`
- 日志：`_bfcl_rerun_{simple,multiple,parallel}.log`
- 分析：`bfcl_compare.py`
