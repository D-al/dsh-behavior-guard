# Verifier 验收员真功能 + 反馈路径落地（2026-11-30 08:05）

> 承接 ORPHAN_MECHANISMS_AUDIT_20261130.md，用户"验收员要实现真正的功能；补反馈路径"。
> 结论先行：**Verifier 从"文档宣称"变成真实决策者——present 交付前自动执行独立验收，
> 三态结论真实影响交付（只有 PASS 放行）；反馈路径脚本已产出可行动指标并立刻抓到一个数据质量问题。**

## 〇、现状纠正（不是"零实现"，是"触发极窄"）

审计时说"验收员代码 0 实现"过于绝对，实际核实：
- `runVerifyAgent()` 函数**已实现**（index.mjs:2812，调 verify_agent.py，无历史、temperature=0）
- 但只在 **spawn 验收子智能体连续超时** 时才作为兜底代执行（:4032）
- 真实 trace 0 次 = 触发条件极窄，不是代码不存在
- `verify_agent.py` 工具真实存在（tools/ + bench/ 各一份）

## 一、Verifier 改造：从兜底到常规

### 1.1 核心改动（index.mjs D4 present-gate）
**原来**：present 交付时只 steer"你应该去验收"——模型听不听是它的事（无真实决策权）
**现在**：harness 直接执行独立验收，结论影响交付：

```
present 声明交付 + 无独立验收痕迹
  → ① 确定性预筛（产物不存在/空 → 直接 FAIL，不浪费 35B 调用）
  → ② runVerifyAgent()（无对话历史、temperature=0、真实调 35B）
  → ③ verifier_verdict trace 打点（之前完全没有）
  → ④ 结论分叉：
       PASS         → 标记 verifyRan，放行收尾
       FAIL         → 拦截，要求修正后重新 present
       INCONCLUSIVE → 拦截，明确"不等于 PASS"
```

### 1.2 新增模块 `tools/verifier.mjs`（可单测）
- `preScreen()`：确定性预筛（无路径/不存在/不是文件/空文件 → FAIL）
- `normalizeVerdict()`：只允许三态，异常/非法值/缺失一律 INCONCLUSIVE（fail-closed）
- `canDeliver()`：**只有 PASS 放行**（INCONCLUSIVE 绝不当 PASS）
- `canSpend()`：每会话最多 2 次独立验收（每次调 35B，成本控制）

### 1.3 复活死开关
`verifyEnabled`（审计确认为死配置）现在是 Verifier 总开关；新增 `verifierMaxPerSession`/`verifierTimeoutMs`

### 1.4 兜底路径也补打点
原有 spawn 超时代验收路径（:4032）也补 `verifier_verdict` trace（带 `via: 'spawn-timeout-fallback'`）

## 二、反馈路径：`tools/guard_feedback_report.py`

给审计出的高频孤儿 kind 补**效果分析**（不是只看计数），产出 `_guard_feedback.json`：

| 指标 | 实测结果 |
|---|---|
| healer 自愈成功率 | **83.5%**（158 heal / 26 同类复发） |
| d1_probe 后续动作率 | 90.0%（270 次） |
| handoff 后续动作率 | 0.0%（213 次）⚠ sid 缺失，可信度低 |
| safety_gate 后续动作率 | 0.0%（418 次）⚠ sid 缺失，可信度低 |
| step_hard_warn 后续动作率 | 82.4%（170 次） |
| evidence_cited 后续动作率 | 68.4%（335 次） |
| 技能卡覆盖 | **2/11（18%）**——按 names 字段精确统计 |
| verifier | 0（新功能未触发） |

### 一个立刻抓到的数据质量问题
初始报告显示 handoff/safety_gate 后续动作率 0%——**差点误判守卫失效**。
排查发现这些 trace 的 sid 全是 `"session-"`（旧版截断 bug，记忆里记过），无法用 sid 配对。
修正：无有效 sid 时用 60s 时间窗配对，并在报告里标注 `⚠N次sid缺失(可信度低)`。
→ **0% 不是守卫无效，是数据不可判定**。这是反馈路径的第一份真实产出。

## 三、验证（三层，按项目铁律）

| 层 | 结果 |
|---|---|
| ① 运行版 index.mjs 真实打点 | ✅ `verifier_verdict`×2 / `_verifyPreScreen`×2，sha256 一致 |
| ② 产物 mtime | ✅ `_guard_feedback.json` 07:58:10 新生成 |
| ③ 真实 trace 触发 | ⚠ **尚未触发**——重启后无新会话，新打点没数据 |
| 单测 | ✅ verifier 24 PASS + guard_feedback 14 PASS；既有 10 套回归全绿 |
| 同步重启 | ✅ 2 文件 sha256 一致；harness=5/llama=2；无 mode 文件污染 |

**诚实结论**：逻辑正确性和接线已验证，但**端到端效果未验证**——需要真实会话触发 present 交付闸门，
看到 `verifier_verdict` trace 出现且结论真的拦截/放行，才能说"验收员真的在工作"。

## 四、成本与风险
- 每次独立验收调 35B 一次（max_tokens 3000，~10-20s）→ 预算限制每会话 2 次
- 确定性预筛避免对空产物浪费 LLM
- INCONCLUSIVE 严格不等于 PASS（防止"无法判定"被当通过）
- ⚠ 风险：present 交付可能因此变慢；需观察是否引发"反复验收-失败"循环
- ⚠ 未验证：真实 35B 会话里 verify_agent.py 的三态判定准确率

## 五、端到端实测（2026-11-30 08:02–08:12）

用会话桥发了两个"写文件 + 直接 present（禁止 verify/spawn）"的任务，
**Verifier 真实触发了 2 次**——从"文档宣称"变成可观测事实：

| # | 时间 | verdict | preScreen | reason | 效果 |
|---|---|---|---|---|---|
| 1 | 08:04:45 | **PASS** | false（真调 35B） | 中文**乱码**（28 个 U+FFFD） | 验收结论注入会话，模型收尾 |
| 2 | 08:08:08 | **FAIL** | false | "产物路径越界，拒绝验收"（编码正常） | 模型**没直接收尾**，step 12 跑 pwsh 验证文件，之后才完成 |

### 实测链路（第一次，完整证据）
write → read → present → D4 present-gate 触发 → harness 自动跑 `runVerifyAgent()`
→ `verifier_verdict` trace 出现 → `[harness 独立验收·PASS]` 注入会话（event seq 44/48）
→ 模型看到后收尾（turn/end completed）。

### 实测抓到并修复的 bug：中文乱码
第一次 reason 是 `����...`——根因：`verify_agent.py` 输出**正确的 UTF-8**
（直调验证："产物内容为完整标识符..."），但 node `execFile` 默认按 latin1 解码。
**修复**：`execFile` 加 `encoding: 'utf8'`（index.mjs），同步运行版+重启。
第二次实测 reason 乱码数 = **0**，修复生效。

### 实测发现的新问题（未修，记录）
第二次 verdict=FAIL 是因为模型传的产物路径是 `p/bench/_verifier_probe2.txt`
（路径被截断，应为 `D:/Brain/workspace/bench/...`），`resolveSafePath` 判越界拒绝验收。
**这是 Verifier 的正确行为**（无效路径必须拒绝），但暴露了 `lastProduct` 提取路径的 bug
——属于既有问题，非本轮 Verifier 改造引入。

### 实测验证了什么
- ✅ Verifier 真实被调用、真实打点、真实影响决策（FAIL 阻止直接收尾，模型被迫去验证）
- ✅ 编码修复生效
- ✅ 三态里 FAIL 路径工作正常（INCONCLUSIVE/PASS 已由单测覆盖）
- ⚠ 路径截断 bug 待修（lastProduct 提取）

## 六、产物
- 新模块 `tools/verifier.mjs` + `tools/test_verifier.mjs`（24 PASS）
- 新脚本 `tools/guard_feedback_report.py` + `tools/test_guard_feedback.py`（14 PASS）
- 产物 `bench/_guard_feedback.json`
- 改动 `index.mjs`（D4 present-gate 重写、兜底路径补打点、DEFAULTS 复活开关）
- 同步运行版 + 重启 dsh
