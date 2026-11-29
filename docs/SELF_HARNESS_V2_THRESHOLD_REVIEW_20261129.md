# Self-Harness 闭环 v2：阈值触发 + 异族审查 + 人只管开关（2026-11-29 10:25）

> 用户在 v1 方案（L2→L3 中间地带）基础上提出三点修正：
> ① watcher 不该定时，应累计到一定量再判"立即修 vs 顺带修"；
> ② 人审交给更强的异族 Agent（如 WorkBuddy）；
> ③ 人只决定循环何时暂停、何时开始。
> 本文融合这三点，给出可直接落地的架构。承接 [ADR-0018](../decisions/0018-self-harness-two-stage.md)
> 和 [AUTONOMY_AND_SELF_HARNESS_20261122](AUTONOMY_AND_SELF_HARNESS_20261122.md)。

## 〇、一句话

**把"定时扫盘 + 人逐条审"改成"水位触发 + 异族 Agent 审 + 人只按暂停键"——
审批从每次动作上移到循环开关，同时用异族 reviewer 消除 35B 自证偏差。**

## 一、为什么要改 v1（用户修正的证据基础）

### 1.1 定时扫盘确实浪费（代码实证）
`tools/learn_watcher.py`：
- `INTERVAL=30`（每 30s 心跳）
- `CONSOLIDATE_EVERY=20`（每 20 轮 ≈10 分钟）`deep=True`
- 第 328 行：**无新数据也要周期性巩固（索引/诊断）**

→ 35B 不跑时 trace 零新增，watcher 仍每 10 分钟跑一次索引/诊断。
用户判断正确：这是空转。应改为**数据水位驱动**，无新增即完全休眠。

### 1.2 异族审解决自证偏差（调研实证）
- DISC (arXiv:2606.21724)：**跨模型角色分配（强 verifier/judge + 弱 generator/corrector）
  可减轻自我证实偏差**；nano judge 虽看出矛盾却仍判 NO_MISTAKE 会使系统失效
- Zhang et al. (ACL'24 Findings)：小模型可当 refiner，**不能自当门控 verifier**；
  配强 verifier 时增益显著
- 本地历史教训：Apple 9 judge≈2 票（弱 judge 放行强 actor 错误）
→ 35B 提案、35B 审 = 弱 judge 审弱 actor，双重不可靠。
**异族 Agent（WorkBuddy，不同权重/不同训练/更强）当 reviewer 是正解。**

### 1.3 人只管开关是 ADR 的自然延伸
ADR-0018 说"把审批从每次动作上移到规则/边界层"；
用户进一步：**边界就是循环本身**——人只按 run/pause，不碰单个候选。
这不违反 ADR-0015/0018（人仍控制部署节奏），只是把审批粒度从"每次补丁"变成"整个循环的启停"。

## 二、架构：双水位 + 三级分诊 + 异族审查

### 2.1 触发机制：从定时改为水位
废弃 `INTERVAL/CONSOLIDATE_EVERY`，改为监听三个水位：

```
水位 = {
  pending_learn 新增行数,        # 现有 _pending_learn.jsonl
  outcome 新增行数,              # 现有 _outcome.jsonl
  failure_cluster 新增数,        # weakness_miner 聚类出的新失败签名
}
```
- **零新增 → 完全休眠**（不扫盘、不巩固、不提案）——直接消除用户的浪费担忧
- 达到 `wake_threshold`（建议 20 条新签名或 50 条新 trace）才唤醒一轮
- 唤醒后仍走增量 offset，幂等不变

### 2.2 分诊：立即修 vs 顺带修（用户核心诉求）
唤醒后先做**三级分诊**（确定性规则，零 LLM）：

| 级别 | 判据 | 动作 |
|---|---|---|
| **P0 立即修** | 高危签名：verify 闸门被短路 / 误拦率超阈值 / 连续硬停≥3 / 交付闸门被绕过 | 立即生成候选，走异族审查 |
| **P1 顺带修** | 中低危：重复探测、工具绕路、措辞问题 | 入队攒着，等下次唤醒**合并提案**（一个候选改一个 surface，但一次唤醒可提多个候选） |
| **P2 归档** | 偶发、已在 critbank、无复现 | 只记 trace，不提案 |

关键：**P1 不立即启动 35B**——这正是用户"留到下一次修的时候顺带修"的意思。
只有 P0 才触发即时提案。这样 35B 的启动次数从"每次唤醒"降到"仅高危时"。

### 2.3 异族审查（替代人逐条审）
审查分两层，**各司其职**：

```
候选 patch
   ↓
① 确定性 gate（self_harness_gate.py，零 LLM）
   双 split / 方差<10% / 任一不退化且至少一个提升
   → 统计上是否值得
   ↓
② 异族 Agent reviewer（WorkBuddy，不同权重）
   审三件事：是否与白名单一致 / 是否对准根因而非症状 / 是否触碰安全边界
   输出：accept | reject | needs-revision + 理由（不改代码）
   → 意图上是否安全
   ↓
③ 人：只按 run/pause
```
- gate 管"数字有没有变好"，异族 reviewer 管"改动该不该"——互补，不可互相替代
- reviewer **不产生 patch**（避免它变成第二个 proposer），只判定
- 这正好规避 DISC 的 nano-judge 陷阱：异族 Agent 足够强，不会"看出矛盾却判 NO_MISTAKE"

### 2.4 人只管开关：一个文件
新建 `D:/Brain/workspace/bench/_harness_loop.json`：
```json
{"running": false, "paused_by": "human", "ts": "2026-11-29T10:25:00"}
```
- `running=false`：watcher 继续累计水位**但不提案、不启动 35B**（只记 trace）
- `running=true`：允许 P0 立即提案 + P1 批量提案
- 人唯一的动作：改这一个布尔值。暂停即停，无需逐条审

## 三、完整闭环（一次唤醒的流程）

```
[35B 会话产生 trace]
   ↓ 水位累计
[watcher 检测到水位 ≥ 阈值 且 running=true]
   ↓
[分诊：P0 立即 / P1 入队 / P2 归档]
   ↓
[P0 或队列攒够 → 35B proposer 产候选（隔离目录，单 surface）]
   ↓
[确定性 gate 双 split 验证]
   ↓ reject/no-op → 丢弃，记 trace
   ↓ accept
[异族 Agent reviewer 意图审查]
   ↓ reject → 丢弃，记理由
   ↓ needs-revision → 退回 proposer 一次（最多 1 轮）
   ↓ accept
[生成 patch，写入待部署区，通知人]
   ↓
[人按需 pause 循环 / 手动部署]
```
注意：即使 reviewer accept，仍**不自动部署到运行版**——补丁落在待部署区，
部署动作保留给"循环开关"的 run 状态或一次性人工确认。这是 ADR-0018 第4条的底线。

## 四、与已有机制的关系（不重复造轮子）

| 已有 | v2 里怎么用 |
|---|---|
| `learn_watcher.py` 增量 offset | 保留，改触发方式（水位替定时） |
| `weakness_miner.py` 失败聚类 | 保留，作为水位来源之一 |
| `self_harness_proposer.py` | 保留，仅在 P0/队列触发时调用 |
| `self_harness_gate.py` | 保留，作为审查层① |
| `surfaces.json` 白名单 | 保留，reviewer 校验依据 |
| ADR-0015/0018 审批 | 保留精神，审批粒度上移到循环开关 |
| 异族 Agent reviewer | **新增**（本方案核心） |
| `_harness_loop.json` 开关 | **新增** |
| 分诊规则 | **新增** |

## 五、安全边界（不可退让）

1. **白名单外一律禁改**（surfaces.json）：安全预设 / approval-delegate / L0-L3 硬规则 /
   verify 闸门 / GWT/FEP 通道 —— 与 ADR-0018 第3条一致
2. **reviewer 不写码**，只判定；proposer 仍是唯一能改的
3. **人掌握循环开关**：任何时候 `running=false` 立即停止提案（已生成的候选不自动部署）
4. **零新增即零动作**：不扫盘、不启动 35B、不消耗 token
5. **学习信号不占运行时注入通道**（ADR-0017）：候选与反馈只走隔离目录
6. 每次唤醒/分诊/审查/部署全部 trace 留痕，可审计

## 六、分阶段落地（继承 ADR-0018"一波没验收不开始下一波"）

- **阶段 1（最小改造）**：watcher 改水位触发 + `_harness_loop.json` 开关 + 三级分诊
  验收：零新增时 watcher 零动作；水位达标才唤醒；pause 后不提案
- **阶段 2**：接入异族 reviewer（先由 WorkBuddy 手工审几个真实候选，验证判据）
  验收：reviewer 能正确 reject 一个"统计通过但改错根因"的候选
- **阶段 3**：P1 批量提案 + 待部署区 + 通知
  验收：P1 不立即启动 35B，攒够才批量；人不审单条也能控制节奏

## 七、诚实边界
- 本轮只出方案，**未改任何生产代码**
- 异族 reviewer 的可靠性依赖 WorkBuddy 的判断质量，需阶段 2 用真实候选校准
- 水位阈值（20 签名/50 trace）是经验起点，需实测调
- P0 高危签名列表需要先从 trace 统计确认覆盖面
- 仍不追求 L4 无审批自写回 / L5 自改路线图

## 八、相关
[ADR-0018](../../publish/dsh-behavior-guard/decisions/0018-self-harness-two-stage.md) ·
[AUTONOMY_AND_SELF_HARNESS_20261122](AUTONOMY_AND_SELF_HARNESS_20261122.md) ·
[CORRECTOR_SURVEY_20261129](CORRECTOR_SURVEY_20261129.md)（异族审的论文依据）·
`tools/learn_watcher.py` · `tools/self_harness_gate.py` · `tools/surfaces.json`
