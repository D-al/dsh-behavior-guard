# 复读循环修复落地（2026-11-30 23:00）

> 承接 LOOP_POSTMORTEM_20261130.md，用户"全部修复"。
> 结论先行：**4 项修复全部落地，新增 21 单测 + 10 套既有全绿；
> 受控实测触发了会话级熔断，turn/end=blocked——空转被真正止住。**

## 一、修了什么

### P0 会话级复读熔断（核心）
**问题**：`step_hard_stop` 返回 `{kind:'reject'}` 只挡单步，模型下一步继续调工具，实测从 step 77 空转到 94+。

**修法**：
1. 新增 `s.loopCircuitBroken`（会话级，不随 turn 重置）
2. L2 step_hard_stop 触发时置位 + `loop_circuit_open` trace
3. `tools/pre-execute` 钩子开头检查该标志 → 返回 `{kind:'deny'}` **拒绝所有工具调用**
4. 只有**真实用户新指令**才解除（`event.type==='user/message' && source.kind==='user'`），
   且指令必须有信息量（长度≥12 且不是"继续/嗯/好的/OK"）→ `loop_circuit_reset` trace

### P1 "继续"不得覆盖目标
**问题**：intent_drift 原文案"以【最新指令】为准"，而 latest 已退化成"继续"——harness 主动用"继续"覆盖原始任务。

**修法**：
- 用户消息处理里，`_substantive` 为 false 时不更新 `frame.goal`/`bdi.goal`/`goalRestatedStep`
- 漂移文案分叉：有信息量新指令 → 以最新为准；无信息量 → **"以初始任务为准，不要被它带偏"**

### P1 criticRejected 重置 + 具体失败维度
**问题**：
- Critic 设的是 `s.safetyFlags.criticRejected`（3218），turn 重置（1596）清的是 `s.criticRejected`——**清错对象**
- 闸门文案只有"产物评审未通过"自述句，模型不知道改哪里 → 盲改 14 次同一文件

**修法**：
- turn 重置补清 `safetyFlags.criticRejected`/`forceStop`/`handoffBlocked`
- REJECT 时存 `state.criticDetail = {reasons, fix, at}`
- 闸门文案带"评审具体原因：…；建议修正：…"

### P2 FEP 与 verified 解耦
**问题**：22 次 `fep_cycle converged:true` 让 `verified:true`（done:0/rejected:4 却显示已验证），
`fepVerified` 使 verify-on-stop 全程休眠。

**修法**：`_fepVerified` 只认 `state.stateReadbackOk`（确定性状态回读），不再用 `fepVerified` 跳过验证。

## 二、验证

| 层 | 结果 |
|---|---|
| 单测 | 新增 test_loop_fixes **21 PASS**；verifier_p0 29 / verifier 24 / guard_feedback 14；既有 10 套全绿 |
| 语法/同步 | index.mjs OK；运行版 sha256 一致；重启 harness=5/llama=2 |
| 受控实测 | 发"反复读同一文件 8 次不写"任务 → **`step_hard_warn` step3 → `step_hard_stop` step5 → `loop_circuit_open` step5 → `turn/end reason.kind="blocked"`** |

### 实测 trace 证据
```
14:58:52 step_hard_warn  step=3  streak=9  reads=9
14:59:09 step_hard_stop  step=5  streak=11 reads=10
14:59:09 loop_circuit_open step=5 streak=11 reads=10
turn/end {"reason":{"kind":"blocked"}}
```
从原来的 step 75/77 提前到 step 3/5，且**会话被 blocked 终止**，不是模型自己收尾。

## 三、诚实边界
- 熔断解除逻辑（真实用户新指令）由单测+代码路径验证，**未做真实会话解除实测**
- 触发阈值仍是 streak=5/reads=3（原配置），本轮未进一步调低——实测已能在 step 5 触发，够用
- `loop_circuit_denied` trace 在本次实测中未出现（会话在 open 后立即 blocked，
  没走到下一次工具调用）——说明"挡住下一步"是有效的，但 deny 分支本身未被真实触发
- 原循环会话 `a91afe6d` 已刹停（22:47），其产物状态未清理，用户可自行决定后续

## 四、产物
- 改 `index.mjs`：熔断（配置/pre-execute/L2置位/用户解除）、intent_drift 文案、
  criticRejected 重置+criticDetail、FEP 解耦
- 新 `tools/test_loop_fixes.mjs`（21 PASS）
- 新 `docs/LOOP_FIX_APPLIED_20261130.md`
- 同步运行版 + 重启 + 受控实测
