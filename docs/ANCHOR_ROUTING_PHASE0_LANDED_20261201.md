# 锚点路由阶段 0 落地：修掉预设陷阱 + 回读短路（2026-12-01 15:25）

> 用户："锚点恰恰是引导行为的最强杠杆，触发条件太机械导致浪费；善加利用能补弱点、
> 替代一大堆拦截。梳理并思考怎么利用和修复。"
>
> 本轮：**阶段 0 已落地**——锚点从"带预设"改为"条件句+退出句"，
> 并修复了确定性回读被 safety gate 短路的结构 bug。实测写文件任务从 9-13 步降到 4 步，
> 幻觉任务归零。

## 一、做了什么（三处改动）

### 1. 运行版 + 权威源 template 同步（sha 从漂移改为一致 `8c10f286`）
`bench/chat_template_zh.jinja` 第 246 行：
- 旧：`嗯，我得先确认刚才那次改动到底生效了没有，`（带存在性预设）
- 新：`嗯，若存在待核实的事，我先看证据；否则继续当前任务，`（条件句 + 退出句）

依据：false-premise 研究（arXiv:2411.07457 / 2504.11373）——
强预设会把正常任务变成验证任务；条件句把存在性判断交给证据。

### 2. 修复 `deterministicReadbackCount` 不按轮重置
`index.mjs` turn/start 段加 `s.deterministicReadbackCount = 0`——
此前只在 state 初始化时置 0，每轮只能回读一次且往往发生在写入前。

### 3. 把确定性回读前移到 safety gate 之前（关键结构修复）
在 verifyFail 结算前同步跑 `deterministicStateReadback`（0 LLM）：
- 根因：回读门在 3450 行，但 safety_gate 的 `return`（3178 行）在它之前——
  **回读永远走不到** → `stateReadbackOk` 恒 false → verifyFail 反复注入 8-14 次
- 修复：gate 前先回读，文件确实落盘就置 `stateReadbackOk=true` → `_fepVerified` 跳过 verifyFail

## 二、实测效果（同一个写文件任务，三次会话）

| 版本 | 步数 | 工具调用 | 思维链特征 |
|---|---:|---|---|
| 旧锚点（069abf6f） | 13 | 9 | step2 起"我得先确认刚才那次改动"，反复验证 |
| 新锚点未修回读（62d16db0） | 9 | 6 | 幻觉消失，但重复"看证据"4 次 |
| **新锚点 + 回读前移（1284a602）** | **4** | 3 | step2-4 简短，无虚构，回读 trace 确认 ok=true |

**决定性 trace**：
```
verify_state_readback ok=true via=pre-gate
evidence: anchor_fix3.txt: exists=1 fresh=1 bytes=2
```

## 三、调研依据（一手）

### 支持锚点路由
- 单 token/短 prefix 干预可改变后续行为，早期干预改变整条轨迹（arXiv:2610.04967，2026）
- 推理轨迹开头高度相似；前 8 token 训练达 RFT 相近效果，成本 -99%（arXiv:2503.02875，2025）
- Prefix Guidance：外部分类器触发 → 设置输出前几个 token，3模型5攻击有效（arXiv:2408.08924，2024）
- Shepherding：proactive 延迟 +7.32ms vs reactive 1163ms（arXiv:2601.22132，2026）

### 必须保留事后拦截（反证）
- reactive 在质量上普遍优于 proactive（同上）——完全替代不成立
- prefix 对 safety/math 有利，coding/factuality 持平或变差（arXiv:2601.01624）
- 强纠正提示显著误报：Cancer-Myth 最强模型纠正错误预设不超 43%，
  monitor agent 65% 正常问题误报（arXiv:2504.11373）

**结论**：分层而非替代——锚点管高频机械纠正，事后 gate 保留作低频高风险兜底。

## 四、从本轮提炼的锚点设计原则
1. **不预设事实**：❌"刚才那次改动" ✅"若存在待核实的事"
2. **必须有退出句**："否则继续当前任务"——给模型"不用做事"的合法出口
3. **自述句**：第一人称 + 现在时（模板自身铁律）
4. **短**：≤30 字
5. **动作导向**：指向下一步，不评判过去
6. **TTL**：纠正态只作用下一轮，消费后清除（调研最重要建议）——**本轮未实现，列为 P1**

## 五、诚实边界
- 只测了 1 个任务类型（写文件）×3 次，未做 21 题工具调用基准 A/B
- step2-4 仍有轻微重复锚点（4 步 vs 理论 2 步），说明其他 gate（效率提示 535 次等）
  还在注入——完整路由表未实现
- "虚构任务归零"基于 3 个会话的思维链，非全量统计
- template 改了权威源和运行版两处且 sha 一致，但 setup/install 脚本还指向旧逻辑，
  未来重装可能覆盖——需跟进 install-restore-config.ps1

## 六、下一步（阶段 1）
按 `docs/ANCHOR_ROUTING_DESIGN_20261201.md` 的路由表：
- 15 种 `[harness]` 注入 → 结构化 `anchorHint` → template 选对应锚点
- 加 TTL=1 消费清除（杜绝永久命中）
- 先做 3 个最高频状态：效率提示/控制回合/强制停止

## 七、产物
- `bench/chat_template_zh.jinja`（新锚点，权威源已同步）
- `index.mjs`（两处修复，运行版 sha `5cca8678` 一致）
- 备份：`*.bak-before-anchor-fix-20261201`
- 验证脚本：`D:/tmp/dsh-investigate/extract_reasoning.py`
- 生产：harness=5/llama=2/health 200/无僵尸会话
