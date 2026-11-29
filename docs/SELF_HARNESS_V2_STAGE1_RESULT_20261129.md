# Self-Harness v2 阶段 1 落地结果（2026-11-29 10:30）

> 承接 [SELF_HARNESS_V2_THRESHOLD_REVIEW_20261129](SELF_HARNESS_V2_THRESHOLD_REVIEW_20261129.md)。
> 阶段 1 = 水位触发 + 循环开关 + 三级分诊；**只做门控和留痕，不启动 35B、不接异族 reviewer**（那是阶段 2/3）。

## 一、落地了什么

### 1.1 新模块 `tools/harness_loop.py`（纯函数，零 I/O）
- `load_loop(path)`：读 `_harness_loop.json`，**文件不存在/损坏 → 默认停机（fail-closed）**
- `triage(signatures, seen_before)`：三级分诊
  - P0（10 条高危签名）：verify 短路/误拦突增/连续硬停/交付绕过 → 立即
  - P1（8 条中低危）：重复探测/工具绕路/真值冲突 → 攒批
  - P2：偶发/已归档 → 只记 trace
- `should_wake(state, new_sigs, new_traces, wake_cfg, loop)`：
  - **零新增恒 False**（no_new_data）
  - running=false 恒 False（loop_paused）
  - P0 命中 → p0_immediate；否则水位达标 → water_mark；否则 below_water_mark
- `should_propose(triage, p1_queue, batch_size=5)`：P0 立即 / P1 攒够 5 条 / P2 从不
- 水位阈值（`DEFAULT_WAKE`）：20 新签名 或 50 新 trace（经验起点）

### 1.2 改 `tools/learn_watcher.py`
- **零新增立即 return**：不读 trace（原来每轮全读 15467 行）、不 consolidate
  → 直接消除用户指出的"定时扫盘浪费"
- deep 巩固改为"有新数据 + v2_propose + 每 20 轮"三重条件，原"无新数据也巩固"删除
- 沉淀层（crit_hit 结算 / digest）保留，不受开关影响（ADR-0017：学习信号只进隔离区）
- 零新增也写 `v2_last_decision` 留痕（可审计）

### 1.3 新开关 `D:/Brain/workspace/bench/_harness_loop.json`
```json
{"running": false, "paused_by": "human", "ts": "...", "note": "人只改running布尔"}
```
默认停机。人唯一的动作 = 改这一个布尔。

## 二、验证结果

| 验证 | 结果 |
|---|---|
| `test_harness_loop.py` | **22 PASS / 0 FAIL** |
| 语法检查 | index.mjs OK / learn_watcher.py OK / harness_loop.py OK |
| watcher `--once` 冒烟 | `[v2] idle: no new data, skip entirely` |
| 门控真值表 | 零新增→no_new_data；P0→p0_immediate；水位→water_mark；停机→loop_paused |
| 计划任务重启 | LearnWatchDaemon 已在跑（PID 1576，10:28:21 启动）|
| 运行态留痕 | `v2_propose=False, v2_last_decision={reason:'no_new_data', wake:False}` |
| 既有 JS 回归 | 91 PASS / 0 FAIL（6 个关键模块）|

## 三、诚实边界

- **阶段 1 不启动 35B**：`propose` 门通过后只写日志，阶段 2 才接 proposer/reviewer
- 水位阈值 20/50 是经验起点，未在真实 35B 会话上标定
- P0 高危签名列表（10 条）来自历史 trace 命名推断，覆盖面需实测确认
- `running=true` 时目前仍不会自动提案（阶段 2/3 未接）——这是**有意的渐进**，不是 bug
- 未改 harness 主脑（index.mjs）；只改了 watcher + 新增纯函数模块

## 四、同步状态

- 权威源：publish/dsh-behavior-guard/tools/{learn_watcher.py, harness_loop.py, test_harness_loop.py}
- bench 运行版：三文件 sha256 一致（计划任务指向 bench/learn_watcher.py）
- `_harness_loop.json` 在 bench 目录，默认 `running=false`

## 五、下一步（阶段 2）
接异族 reviewer：先由 WorkBuddy 手工审几个真实候选，验证它能 reject
"统计通过但改错根因"的候选；通过后再把 reviewer 接入闭环。
