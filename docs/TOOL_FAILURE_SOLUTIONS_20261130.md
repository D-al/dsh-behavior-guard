# read/edit 失败解法：小模型 vs 确定性方案（2026-11-30 07:35）

> 用户问："read 和 edit 社区有没有更成熟的解法？比如 qwen3-0.6B 做补全修复或错误更正？"
> 方法：3 路并行调研（小模型修复/Aider等成熟工具/0.6B部署成本）+ 本地失败码与 healer 效果实测。
> 结论先行：**0.6B 这条路三路一致否决。真正的问题不是"没解法"，而是本地 healer 已有效（84% 成功）
> 但只覆盖 64% 失败；补覆盖缺口 + 上确定性 fuzzy/repo-map 是数量级更优解。**

## 〇、直接回答：qwen3-0.6B 值不值得上

**不值得，三路调研一致否决：**

| 否决理由 | 数据 |
|---|---|
| BFCL V4 原生能力太弱 | Qwen3-0.6B overall **23.93%**，MultiTurn 3.62%、Memory 8.6%——参数修复恰恰依赖上下文/记忆，正是最弱项 |
| 不是开箱即用 | 未微调 0.5B 几乎不调工具（BFCL simple 4%），QLoRA 微调后才 79.3% |
| 任务是确定性的 | 三个失败码 = 字符串匹配 + 存在性检查 + 版本校验，LLM 边际收益≈0 |
| 显存装不下 | 35B 余量 457MiB < 0.6B Q4 裸权重 460~490MiB，更不含 KV/运行时（8K 需 ~1.9GB） |
| CPU 可行但太慢 | 单次修复 4~7s，232 次累计 15~27 分钟；fuzzy match 只需 2~12 秒（**快 150~1000×**） |
| 会抢主模型资源 | CPU 0.6B 与 35B MoE 抢内存带宽，并发时双方降速 30~50%（待本地核实） |

## 一、本地现状实测（关键——比预想成熟得多）

### 1.1 失败码高度集中
| 工具 | 调用 | 失败 | 失败码 |
|---|---:|---:|---|
| read | 1881 | 232 (12.3%) | **全部 FS_NOT_FOUND**（路径不存在） |
| edit | 67 | 10 (14.9%) | FS_EDIT_NOT_FOUND(6) + FS_STALE_VERSION(4) |

### 1.2 本地已有 healer 且有效（2026-11-25 部署）
- `tool_failure_healer.mjs` + `buildHealCtx`：FS_NOT_FOUND 取父目录列表做 fuzzy 候选；
  FS_EDIT_NOT_FOUND 重读文件给最新锚点
- 配置 `toolFailureHealEnabled=True`，trace 实际触发 **158 次**
- **效果实测**：251 次工具失败中 161 次拿到 heal 注入（**64% 覆盖**），
  heal 后同类失败再发生仅 **26/158 = 16.4%** → **自愈成功率 ≈ 84%**

### 1.3 两个真正缺口
1. **36% 覆盖缺口**：`shouldInject` 限制 `n<1 && total<4`（每轮 1 次、每会话 4 次），
   超了静默跳过——反复犯错的会话后面拿不到帮助
2. **`ctx.suggestions` 有消费者无生成者**：`structured_error.mjs` 消费候选路径，
   但没人生成（本地 fuzzy 只在 `buildHealCtx` 里做单层父目录匹配）

## 二、社区成熟解法（三路共识）

### 2.1 FS_NOT_FOUND：预防 > 补救
- **Aider RepoMap / Cursor list_dir / SWE-agent find_file / Claude Code Glob** 共同点：
  **先把真实路径放进上下文**。编造路径的根因是模型不知道有哪些文件
- **Zenstory 实证反例**：明确否决"按相似度自动纠正路径"——相似路径可能属于**另一个真实文件**，
  自动纠正会把内容写错位置。正确形态是**给候选建议，让模型自己重新发起调用**
- **`dsh-fff`（社区 DSH 插件）**：`resolve_file` 模糊引用→精确路径，并列 runner-up 暴露歧义，
  纯 JS 毫秒级、零显存——正好补本地 suggestions 的生成者缺口

### 2.2 FS_STALE_VERSION：读时快照 + 写前校验 + 失败重读
- **Claude Code**：`readFileState: Map<path,{mtime,content}>`，未读先写→error 6，读后被改→error 7
- **Aider**：edit 落地时重新 read_text，靠精确匹配失败回传 "Did you mean"
- **OpenHands**：`str_replace` + lint diff
- **mcp-text-editor**：文件级+行级 range_hash，实测 29 次调用 100% 成功、p50 2ms
- 本地缺口：`FS_STALE_VERSION` 目前落到 `extractTriad` 的 else 兜底分支，应补专门文案

### 2.3 一个反直觉的熔断教训（Zenstory 上线数据）
- 对 **file_not_found**（猜路径）：跨不同路径累计 3 次即熔断——确实是在枚举猜测
- 对 **anchor_not_found**（锚点漂移）：**不能早熔断**。改前 78% 的失败后续能成功，
  3 次熔断后 **0% 恢复**。因为差异往往只是一个字、直/弯引号、全角缩进
- 本地目前**没有这个分类**——`target_equivalence.mjs` 里没有 FS_NOT_FOUND/anchor 的区分

## 三、可落地方案（按 ROI 排序）

### P0 零成本：调 healer 预算（改 1 行）
`shouldInject` 从 `n<1 && total<4` 放宽到 `n<2 && total<8`。
覆盖缺口从 36% 降到约 15%。⚠ 必须 A/B 验证——放宽可能带来提示风暴，
本地设计这个上限本来是防风暴的。

### P0 零成本：补 FS_STALE_VERSION 专门文案（改几行）
`extractTriad` 里给 `FS_STALE_VERSION` 专门分支："文件已被修改，请重新 read 后基于最新内容重做"

### P1 高收益低风险：装 dsh-fff / 自研 fuzzy 路径解析器
- 从工具错误提取失败路径 → `ripgrep --files` + fzf 打分 → Top-3 候选
- **只给建议，不自动替换**（Zenstory 铁律）
- 补上 `ctx.suggestions` 的生成者缺口
- ~5~30ms，232 次总计 2~12 秒

### P1 预防性：目录树摘要注入
会话初把项目目录树（数百 token）注入，llama.cpp 前缀缓存命中后近乎零成本，从源头减少 FS_NOT_FOUND

### P2 差异化熔断：区分猜路径 vs 锚点漂移
- `FS_NOT_FOUND` 跨不同路径累计 3 次 → 熔断并提示"从 glob 结果逐字复制"
- `FS_EDIT_NOT_FOUND`（anchor）第 2 次起给恢复提示，**不熔断**

### P3 版本校验：读时快照 + 写前校验（Claude Code 模式）
`readState: Map<path,{mtimeMs,hash}>`，edit 前校验，不匹配返回 CONFLICT + 重读要求

### ❌ 不做：0.6B 修复器
见第〇节。若坚持做实验，必须：约束成"从 N 候选选 1"而非自由生成、`ngl=0`、
`--models-max 2`（**绝不能 1**，否则驱逐 35B 触发几十秒重载）、A/B 证明增益才进默认链路。

## 四、诚实边界
- BFCL 数字来自第三方聚合榜单，一手榜单待核实；无专门测"路径补全"子任务的 benchmark
- dsh-fff / FileWard 为社区插件，功能来自 README，兼容性与实际效果待本地冒烟
- 本地 healer 效果统计基于历史累计 trace（含测试会话），非当前单次表现
- "放宽 healer 预算"必须 A/B 验证——放宽的提示风暴风险未被数据排除
- 本轮只调研+分析，未改任何代码或配置
