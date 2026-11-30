# 质量层批量实施（2026-12-01 01:20）

> 用户："做；DeltaNet 状态 profile、验证契约单一真相源、产物 hash 替代 converged 这些都做"。
> 结论：**3 项完成（其中 2 项做了实测验证），1 项（工具面收敛）调研后只做了可安全实施的部分。**

## 一、DeltaNet 状态 profile —— 结论：物理锁死，无可回收

### 精确构成（源码 + 日志实证）
每 seq/层：
- `cache_s` [524288,1] f32 = **2MiB**（真实 recurrent 状态 S_t）
- `cache_r` [24576,1] f32 = 96KiB（conv 历史）
- `spk/spv/spgb` 仅 rs_replay 时共 97KiB（回放暂存）

30 个 GDN 层 × **6 序列** → S=360MiB + R=16.875MiB = **376.875MiB**（与记录 377MiB 完全吻合）。
日志实证 4seq=251.25MiB（`_archive_backups_20261118/.../run-1856-0.log:222`）。
论文算的 2MB/层是**单序列**，6 倍差异来自 `-np 6` 预留，不是冗余。

### 回收路径评估
1. `-np 6→1` 省 314MiB——**生产已是 `--parallel 1`**，无空间
2. S 改 BF16 省 188MiB——需 patch `src/llama-model.cpp:3397` + CUDA 核，精度漂移风险
3. 低秩剪枝——需改模型重训
4. 真正的 scratch 是 compute buffer 442+48.5MiB，与 377 无关

**判定：不实施，记录为已证伪。**

## 二、验证契约单一真相源 —— 完成并实测

### 问题
10+ 个散落 flag（verifyRan / verifierPassedFlag / fepVerified / stateReadbackOk /
verifiedThisTurn / verifyEvidence / e2eVerifiedThisTurn ...）用 OR 合成 `verified`，
导致成功态循环里 `verified:true, done:0, rejected:4` 的自相矛盾。

### 实施
新模块 `tools/verification-state.mjs`，统一枚举：
- `NONE`（默认）
- `COMMAND`（跑过验证命令——**弱证据，不算 verified**）
- `READBACK`（确定性状态回读）
- `INDEPENDENT`（独立验收员 PASS）

规则：
- `verified` 只认 READBACK / INDEPENDENT
- FEP converged 绝不进验证状态
- 产物 hash 变化 → 回退 NONE + `verification_state_reset` trace
- 每轮 turn 重置到 NONE（会话级 verifierPassed/hash 保留）
- 所有置位点同步 `vsUpgrade`（6 处），消费点统一 `vsIsVerified`

### 实测（抓到一个真 bug）
第一轮会话 `4500d8f7`：FEP trace 显示 `observed.verified=true`——
我改了 `s.fepVerified` 存储，但**没改 FEP 的观测源**（还在读 `verifyRan||verifiedThisTurn`）。
这正是"文档宣称≠代码生效"铁律的又一次复现。
修复后第二轮 `8dbc7ed7`：`observed.verified=False, verificationState=NONE` ✅

### 单测
- `tools/test_verification_state.mjs` **23 PASS**（枚举/升级/迁移/hash回退/交付门）
- `tools/test_verification_wiring.mjs` **16 PASS**（源码接线验证，含 FEP 观测源断言）

## 三、产物 hash 替代 converged —— 完成

- FEP `converged` 不再写任何验证状态；改记 `s.fepLastProductHash`
- 删除死字段 `fepVerified`（仅剩重置点，已清理）
- 产物 hash 变化时：`verifierPassedFlag=false` + `verificationState=NONE` + trace
- control_turn snapshot 新增 `verificationState` 字段

## 四、工具面收敛 —— 调研完成，只做可安全实施部分

### 真实工具分布（3824 次调用，全在近 7 天）
| 工具 | 次数 | 占比 |
|---|---:|---:|
| read | 1925 | 50.4% |
| pwsh | 698 | 18.3% |
| glob | 405 | 10.6% |
| grep | 220 | 5.8% |
| write | 200 | 5.2% |
| todo_write | 116 | 3.0% |
| edit | 69 | 1.8% |
| working_directory | 64 | 1.7% |
| present | 55 | 1.4% |
| ask_user_question | 26 | 0.7% |
| **top10 合计** | — | **99.3%** |
| web_fetch | 4 | 禁用但仍被调用 |
| spawn_teammate | 4 | |
| 其余（subagent_*/team_task_*/wait_agent/workflow） | **0** | 根本没出现 |

### 关键发现
1. **harness 没有工具 schema**——工具由 dsh 平台提供，`index.mjs` 只有 `DISABLED_TOOLS` 提示集合
2. 调研建议移除的 10 个工具在 trace 里 **0 次出现**——移除它们不改变任何行为，收益为 0
3. 真正的 schema token（25.2K→13.7K）需要改 dsh 平台配置，harness 层动不了
4. 记忆铁律：静态禁用无效（web_fetch 仍 4 次）——因为原实现只 inject 不 block

### 已实施：S22 禁用工具从"只提示"升级为"接口级 deny"
在 `tools/pre-execute` 钩子里对 `DISABLED_TOOLS`（job_output/job_kill/web_fetch）
返回 `{kind:'deny'}` + 替换建议，并打 `disabled_tool_denied` trace。
依据：同一钩子的 read 门控实测 55→7 次调用（-87%），机制已验证。

## 五、全量验证
- 新增 23+16=39 单测，既有 10 套 + guard_feedback 全绿
- 运行版 sha256 一致，重启 harness=5/llama=2
- 真实会话两轮：第一轮抓到 FEP 观测源 bug，第二轮验证修复生效

## 六、诚实边界
- DeltaNet BF16 状态未实测（需改 CUDA 核，风险高，本轮不动）
- 工具面 schema token 缩减未实施（需 dsh 平台层改动，超出 harness 权限）
- 禁用工具 deny 未做真实会话触发实测（web_fetch 低频，未等到自然触发）
- 验证契约会话 `8dbc7ed7` 截至文档写作时仍在运行，但 FEP 观测已验证

## 七、产物
- 新 `tools/verification-state.mjs` + 2 套单测
- 改 `index.mjs`：枚举接线（6 置位点 + 3 消费点）、FEP hash、hash 回退 trace、禁用工具 deny
- 新 `tools/moe_cache_trace.py`（上一阶段）+ 本文档
