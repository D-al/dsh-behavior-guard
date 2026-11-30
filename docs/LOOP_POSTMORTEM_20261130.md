# 复读循环复盘：为什么 harness 没拦住（2026-11-30 21:26+）

> 用户报告 dsh 从 21:26 陷入复读循环，22:45 仍在跑。本文是根因分析，未改代码。
> 结论先行：**这不是 Verifier 回归（该会话 `verifier_verdict`=0 次，Verifier 根本没触发）。
> 根因是"成功态循环"——每一步工具调用都成功，所有失败驱动的守卫全部休眠；
> 唯一能拦的机制要么只打 trace，要么只挡单步，要么被"继续"污染了目标。**

## 一、事实基线

- 会话：`session-a91afe6d`（标题"修复 dsh-hardware-monitor 插件"），21:25 启动
- 原始任务："我希望这个插件的窗口嵌入到窗口里面，就像会话一样，点进去之后充满右侧会话窗，还能点回会话窗"
- 21:26 后 trace 407 行（持续增长到 22:45），step 从 3 涨到 94+，turn 17→18
- **83/91 工具调用成功（91%）**——这是关键：不是失败循环，是成功态循环

## 二、复读模式（三重）

1. **同一目标反复 write**：step 42-67 对 `client.js` 写入 14 次（子代理报 sha 恒定，但我核实 trace 里
   `argsChars` 从 2611→6713 不等，**内容在变但目标与手法不变**——是"反复改同一文件却改不到点子上"，
   不是字节级完全重复。sha 恒定一说待逐字节复核，不作为结论）
2. **命令复读**：`pwsh 633×9`、`grep 138×3` —— 同一命令反复跑
3. **目标退化**：`frame.goal` 从原始需求变成 **"继续"**（所有 tool_call 的 frame 里都是"继续"）

## 三、机制触发表（为什么都没拦住）

| 机制 | 次数 | 代码行为 | 为何无效 |
|---|---:|---|---|
| `fep_cycle` | 22 | 每次 write 后判 `converged:true` | **成功态污染**：22 次 converged 让系统认为每轮都完成了，`fepVerified` 被置位 |
| `step_hard_warn` | 1 (step75) | steer 强提示 | 模型看了继续读 |
| `step_hard_stop` | 1 (step77) | `return {kind:'reject'}` | **只挡单步**——下一步 model 继续调 pwsh/read，直到 step94+ |
| `pattern_lock` | 4 | **trace-only**（`patternLockTraceEnabled` 设计如此） | 按设计不干预，repetition=0.833 只记录 |
| `intent_drift` | 5 | 注入"以【最新指令】为准" | **反效果**：`latest` 已是"继续"，harness 主动让"继续"覆盖原始任务 |
| `control_turn` | 5 | 每 8 步元决策 | snapshot 显示 `verified:true, done:0, rejected:2→4`——系统自相矛盾但不阻断 |
| `safety_gate_block`/anchor | 13 | steer "产物评审未通过，我一直没动手改" | **自述式文案 + 无具体失败维度**——模型不知要改什么 |
| `semantic_check_fail` | 12 | 仅 `pendingInject` | 不强制 |
| `breaker_*`/`d1_probe_guard`/`failure_family_*`/`verify_on_stop`/`verifier_verdict` | **全 0** | 失败驱动 | **工具调用 91% 成功 → 这些机制全部休眠** |

## 四、三个根因（按严重度）

### 根因 1：成功态循环 —— 所有守卫都是失败驱动的
`step_hard_stop` 的注释自己写明了设计意图："所有闸门挂在 turn-stopping（模型想结束时）。
但空转的特征恰恰是从不想结束（read→read→read），闸门一次都轮不到。"
实测印证：83/91 调用成功 → breaker/d1/failure_family/verify_on_stop 全 0。
**唯一为"空转"设计的 step_hardbreak 在 step 75/77 才触发（太晚），且 L2 reject 只挡一步。**

### 根因 2："继续"覆盖目标 —— intent_drift 反成推手
`index.mjs:3999` 的漂移文案："以【最新指令】为准：{s.latest}"。
当 latest 退化成"继续"，harness 主动告诉模型以"继续"为准——
control_turn 的 `bdiGoal` 字段也长期是"继续"。模型失去了"改窗口嵌入"的具体目标。

### 根因 3：criticRejected 粘滞 + 空泛文案
- Critic REJECT 后设 `s.safetyFlags.criticRejected`（3218）
- turn 重置点（1596）清的是 `s.criticRejected`——**清错了对象**：
  `safetyFlags.criticRejected` 只靠"真实写/命令"清除（1842）
- 本会话每次 write 都"成功" → 标志被反复清除又被 Critic 反复设置
- 注入文案"产物评审未通过，我一直没动手改"是**模型自述句**，
  没有告诉模型"Critic 具体哪个维度不通过、差在哪里"——模型盲目重写 14 次同样的内容

## 五、与今天 Verifier 改动的关系（排除回归）

- 该会话 `verifier_verdict` = **0 次**，Verifier 全程未被触发 → 08:25 的 Verifier 全修与本循环**无直接因果**
- 但今天修的 `verifyRan` 宽松置位问题**同类**问题在本次以另一种形式出现：
  `fepVerified` 被 22 次 converged 污染，`control_turn` 里 `verified:true` 与 `done:0/rejected:4` 自相矛盾
- 这说明"成功态 flag 污染"是架构级模式，不是单点 bug

## 六、修复建议（本轮未执行）

### P0：给成功态循环加硬止损
- `step_hardbreak` 提前触发（streak 5→3，reads 11→5），且 L2 不是单步 reject
  而是**会话级熔断**：拒绝后续所有 tool_call 直到用户介入或显式新指令
- 周期检测"内容相同的 write"（sha 重复）——比"读同一文件"更硬的证据

### P1：修 intent_drift 的"继续"污染
- "继续"/"嗯"/"好的"这类**无信息量 latest** 不得覆盖原始目标
- 漂移文案改为"以初始任务为准，除非用户给出新的具体指令"

### P1：修 criticRejected 重置对象
- 1596 行补 `s.safetyFlags.criticRejected = false`（与 clear 路径一致）
- Critic 提示带**具体失败维度**（从 review_verdict trace 里取 `dimensions_checked`/reason），
  不再用"我一直没动手改"这种自述句

### P2：fepVerified 与 verified 状态解耦
- 22 次 `converged:true` 不该让 `verified:true`；FEP 收敛 ≠ 任务完成

## 七、诚实边界
- 未改任何代码；本轮只分析
- 会话仍在运行（22:45 trace 持续增长），根因基于已发生事件，后续可能有新变化
- "write 内容 sha 恒定"来自子代理对 trace/script 的分析，我核实了 write 调用数 22 与 83/91 成功率，
  sha 具体值未逐字节复核（argsChars 不同说明内容有变动，可能与子代理结论有出入——待核实）
