# 确定性静态预取摘要 A/B 实测（2026-12-01 19:15）

> 用户："好的，实测一下"（针对 PARAM_OFFLOAD_ANALYSIS 的候选下一步）
>
> 结论：**有效但样本太小——功能已实现，默认关（opt-in）**。
> A/B 显示预取摘要省了 1 步 + 1 次 glob 路径探测。

## 一、实测前的两次数据纠正（重要）

### 1.1 trace 假数据陷阱又应验
上一轮我说"164 次重复读守卫触发说明有浪费"——**错了**。
按真实 session 文件 sid 交叉验证 `_trace.jsonl` 里的 `read_dedup_stub`/`read_denied`：
**真实会话中 0 次**，164 次全来自测试会话（`definitely-not-exist-file-12345.txt`、
`_reflection_test.txt`、`_mismatch_test.txt` 等）。

### 1.2 但真实重复读是存在的
直接从 session 事件流统计（不依赖 trace）：
- 426 个含 read 的会话，**276 个（64.8%）存在重复读**
- **重复读总次数 1230 次**
- Top：`critbank.json` 506 次（分散在 **182 个会话**，普遍行为）、
  `client.js` 199 次（集中在 30 会话，病态循环）、`settings.yml` 55 次（1 个会话）

**矛盾解读**：守卫代码写着 `readDedupEnabled:true` / `readGuardEnabled:true`，
但真实会话的重复读**没有被守卫拦**（trace 里没有对应记录）。
根因待查（可能是历史会话运行在守卫上线前，或 hook sid 匹配失效）——
**这本身是个比预取更大的 bug，但不在本任务范围**。

## 二、实现

### `tools/static_prefetch.mjs`（新）
- 不做"预测意图"——只对**用户显式提到**的已知高频文件生成摘要
- 当前只支持 `critbank.json`（兼容 bench 旧版 symptom/countermeasure 与 config 新版 tags/lesson）
- 最多 3 文件、摘要 ≤800 字符、明确标注"非全文，需细节请 read"
- 用 mtime 失效（结构上预留，未实测失效逻辑）

### harness 接线
- `cfg.staticPrefetchEnabled: false`（默认关）
- `agent/pre-step` hook：仅 step===1 且未注入过 → 生成摘要 → `createMessage(...,'static-prefetch',s)`
- trace `static_prefetch_injected`：`{step, files, chars}`

## 三、A/B 实测

任务（两组完全相同）：
> "请根据 critbank.json 的教训，列出 C-001 到 C-005 的 symptom 和 countermeasure，
> 并说明哪条教训最适合处理当前会话中反复读同一文件的问题"

| | A 组（无预取）| B 组（有预取）|
|---|---|---|
| session | 491d8c8 | 05826ca |
| 步数 | **3** | **2** |
| 工具调用 | read + **glob** + read（3 次）| **read ×1** |
| 路径探测 | 先猜 `bench/critbank.json` → 失败 → glob 找到 `node_modules/.../config/critbank.json` → 再 read | 摘要直接给出路径 → 一次 read 成功 |
| reasoning | 630 字符 | 800 字符 |

**B 组 step2 直接引用了摘要的格式**：
> "C-001 [重复调用同一工具返回相同结果] → 换工具或换参数，不要原样重试 ..."

说明摘要确实进了上下文并被使用。

### 收益
省 1 步 + 1 次 glob 路径探测。对应到用户设想的"提前准备好"——
**用摘要里带的正确路径消除了路径搜索**，这正是"协同呈递"的一种形态。

### 局限
- B 组仍 read 了 1 次——摘要不能完全替代原文（任务要精确字段）
- 只测 1 次/组，单次结果 ±10%（记忆里的铁律）
- 摘要是"用户提到文件名"才触发——不覆盖"用户没提但 35B 想读"的场景

## 四、决策：保留但默认关（opt-in）

**理由**：
1. 收益真实但小（省 1 步），样本量不足以全量铺开
2. 200 token 摘要对每次会话都有成本，而 `critbank.json` 只在部分会话被提到
3. 当前触发条件是"用户显式提到"——覆盖面窄，全量开启意义不大

**保留价值**：验证了"确定性预取摘要"这条路径可行，未来若要做更广的预取
（静态 import 闭包等），架构已就位。

## 五、诚实边界
- A/B 各 1 次，不能作为统计结论
- 摘要 mtime 失效、多文件上限（3 个）未实测
- 守卫为何没拦真实重复读未查清——这可能是更大的问题
- 本轮未改锚点、未动生产默认行为

## 六、产物
- `tools/static_prefetch.mjs`（新，默认关）
- `index.mjs`：`staticPrefetchEnabled:false` + pre-step 注入分支 + trace 打点
- 实验备份：`index.mjs.bak-before-prefetch`
- 生产：harness=5/llama=2/health 200/无僵尸会话
