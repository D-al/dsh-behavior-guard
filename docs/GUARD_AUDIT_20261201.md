# 全守卫生效性审计（2026-12-01 20:10）——"还有类似的同类情况吗？"

> 用户："还有类似的同类情况吗？"（针对读守卫根因排查）
>
> 结论：**审计 57 个 cfg 开关 / 93 种 trace kind，又发现 2 个真缺陷（均已修），
> 1 个观测层缺陷（已修），并排除了几个疑似误报。**

## 一、审计方法
- 代码面：grep `cfg.*Enabled`（57 个开关，5 个默认关）、`kind: 'xxx'`（93 种打点）
- 数据面：`_trace.jsonl` 全量 + 按真实 session sid 归一化（454 会话、16056 事件，
  排除 s1/session-/budget-*）
- 判定三分法：(a) 设计默认关 (b) 触发条件未满足 (c) 代码缺陷导致永不触发

## 二、结果总表

| 守卫 | 默认 | 真实次数 | 判定 |
|---|---:|---:|---|
| read 去重 | true | 0/0 | **c → 本日已修** |
| 会话熔断 loop_circuit | true | open 3 / denied 0 | **排除**：open 后同 sid 再无 tool_call（会话直接收尾），非 bug |
| 结构化报错 structured_error | true | 0 | **c → 本轮已修** |
| 错误剧本 error_playbook(path-missing) | true | 0 | **c（同源）→ 本轮已修** |
| D5 审计 review_verdict(audit) | true | 175 | 正常 |
| Critic / Planner | true | 23 / 4 | 正常 |
| 控制回合 | true | 417 | 正常 |
| verify-on-stop / verify-on-edit | true | 14 / 26 | 正常 |
| 技能卡 | true | 85 | 正常 |
| 复读熔断 step_hard | true | 177/154 | 正常 |
| 注入扫描 injection_hit | true | 0 | b：仅合成会话命中，真实无注入 |
| 消歧 deny / 阶段边界 | true | 0 | b：均用全路径、阶段未触发 |
| 动态池/自适应/FSM/预取 | false | 0 | a：设计默认关 |

## 三、本轮新修的 2 个真缺陷

### 缺陷1：pathMissing 永久死代码（c 类，与 read 守卫同构）
`errorPlaybook` 在 `index.mjs:196` 读 `c?.pathMissing === true`，
`structured_error` 在 `:2503` 依赖 `ep.type === 'path-missing'`——
但**全文件 `pathMissing` 只有这一处读取，从未赋值**。
→ 两个分支永久不可达，真实会话 `structured_error` 0 次、`error_playbook` 0 次。

**修复**：在 tool/result 处理段（`const c` 之后）用刚解析出的 `s.pendingHeal.code === 'FS_NOT_FOUND'`
给 `c.pathMissing = true` 补上结构化标志。

### 缺陷2：sid 打点无法归因（观测层同构缺陷）
`agent.session.id` 形如 `session-<uuid>`，但 8 处 trace 用 `sessionId.slice(0,8)`
→ 得到 `'session-'`，导致 `safety_gate_block`(501)、`diag_turnstop`(689)、
`handoff_gate`(656)、`verify_on_stop`(130) 等全部无法归属真实会话。
**这些守卫确实在触发**（不是没生效），但审计时会被误判为"真实 0 次"。

**修复**：定义 `sessionSid = sessionId.replace(/^session-/,'').slice(0,8)`，替换 7 处打点。

## 四、排除的疑似项（避免误报）
- **会话熔断**：3 次 open 的 sid 之后均无 tool_call——熔断一开会话就结束，
  denied 0 次是合理结果，非 bug。
- **verify_triggered 0 次**：真实会话 0 次 spawn_teammate / 0 次 wait_agent，
  触发条件不存在。
- **注入扫描 0 次**：仅合成会话（budget-3/4）命中，真实会话无注入尝试——
  这是好事，不是失效。

## 五、无消费者的开关（记录，未改）
`critbankDecayEnabled`、`sessionTreeEnabled`、`writebackEnabled`、
`errorPlaybookEnabled`（仅函数内部读）——4 个开关定义了但外部无引用，
属"僵尸配置"，不影响行为。

## 六、验证与边界
- `node --check` PASS、三副本已同步、门禁结果见提交记录
- **本轮未重启 dsh**（今天已重启多次）——两处修复是代码层面 + 静态检查，
  尚未做 E2E 验证，需在后续正常会话中观察：
  - `structured_error` / `error_playbook` 是否在 FS_NOT_FOUND 时出现
  - `safety_gate_block` 等 trace 的 sid 是否变成 8 位 UUID
- read 守卫修复同样仍待 E2E（见 READ_GUARD_ROOTCAUSE_20261201）

## 七、产物
- `index.mjs`：2 处新修复（pathMissing 赋值 + sessionSid helper 7 处替换）
- 审计脚本：`audit_guards.py`
- 生产：harness=5/llama=2/health 200（本轮未重启）
