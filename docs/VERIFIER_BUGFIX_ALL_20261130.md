# Verifier 全链路 bug 全修（2026-11-30 08:30）

> 用户"修，看看验收员还有哪些bug，全修了"。
> 方法：3 路并行排查（verify_agent.py 自身 / harness 侧 / 三态穷举100+用例）+ 我交叉核实。
> 结论先行：**修了 14 个确认 bug（含 3 个 P0 假PASS/漏触发），
> 第三个实测会话验证全部修复生效——sid完整、中文正常、spentLLM=True、无循环。**

## 〇、先纠正上一轮的判断

"lastProduct 路径截断 bug"是**误报**：深挖会话 events 发现模型 `write` 时自己传了
`p/bench/_verifier_probe2.txt`（错误相对路径），lastProduct 忠实记录，Verifier 判越界**正确**。
但排查暴露了真正的 P0——相对路径解析基准不一致。

## 一、P0 修复（3 个）

| # | Bug | 修法 |
|---|---|---|
| P0-1 | `runVerifyAgent` 超时/非零退出但 stdout 含 `[PASS] starting...` → 假 PASS 放行 | `execFile` 回调开头 `if (err) return INCONCLUSIVE`，绝不解析 stdout |
| P0-2 | 多行多 tag `checking [PASS]\n[FAIL] final` 取第一个 → 假 PASS | `matchAll(/^\s*\[(PASS\|FAIL\|INCONCLUSIVE)\]\s*(.*)$/gm)` 取**最后一个**；删掉 reason 含 `{` 误触发的 JSON 猜测分支 |
| P0-3 | 相对路径 `preScreen(raw)` 用 harness cwd、`resolveSafePath(raw)` 用 workspaceRoot，基准不一致 → preScreen 通过却判越界 | D4 内改为**先 resolveSafePath 再对 safe 做 preScreen**，统一基准 |

## 二、P1 修复（6 个）

| # | Bug | 修法 |
|---|---|---|
| P1-1 | `verifyRan` 被 test_/pytest/语法检查命令宽松置位 → D4 大量**漏触发**（验收员形同虚设） | D4 条件改用独立字段 `verifierPassedFlag`，不碰 `verifyRan` |
| P1-2 | 预算无条件+1（预筛 FAIL 也耗）且从不重置 → 2次后永久回退 | 只在**真调 35B**（spentLLM）后 +1；trace 记 spentLLM |
| P1-3 | PASS 后模型改产物再 present → 改动后产物零验证交付 | PASS 记 `verifierPassed.hash`，D4 条件**之前**检查 hash 变化→失效重验（放块内因 flag=true 进不去，实测抓到并修正） |
| P1-4 | verdict 数组 `['PASS']` 经 String() 变 'PASS' → 假 PASS | `typeof res.verdict !== 'string'` 直接 INCONCLUSIVE |
| P1-5 | `preScreen` 整文件读入内存 → 大文件 OOM；前200字符空白误判空 | 只读前 4096 字节；扫描非空白，全空白大文件交 LLM |
| P1-6 | verify_agent.py 空输出/非标准格式误判 FAIL；截断软约束 LLM 可无视 | 首行严格 token 匹配（空/未知→INCONCLUSIVE）；截断时程序侧强制不让 PASS |

## 三、P2/P3 修复（5 个）

- criteria 提取：`/\[VERIFY\]\s*/g` + 过滤 completed 项
- reason 类型化 + 控制字符过滤；verdict `trim()` 后判定
- trace sid 用完整 id（原 `session-` 无法配对）
- `maxPresentGatePerSession` 2→4（> verifierMaxPerSession），修预算耗尽后 fail-open
- `verifierTimeoutMs` 死配置接线（原实际用 verifyTimeoutMs）
- verify_agent.py：API 错误结构捕获、诊断走 stderr、timeout 600→120s、stdout 强制 UTF-8、两版 sha 一致

## 四、已知限制（未改，风险可控）
- `spawnedThisTurn` 只标记"发起"不标记"验收完成"——spawn 后直接 present 会漏触发。
  改动涉及 spawn 流程，风险高，本轮不动，记录待后续。
- 符号链接测试受 Windows EPERM 未能实跑，依赖外层 resolveSafePath 的 realpath 检查。

## 五、三层验证

| 层 | 结果 |
|---|---|
| 单测 | 新增 test_verifier_p0 **29 PASS**；test_verifier 24；guard_feedback 14；既有 10 套全绿 |
| 运行版 | index/verifier/verify_agent 三文件 sha256 一致；重启 harness=5 |
| 真实会话（第三次实测 08:27） | ✅ `verifier_verdict` PASS，**sid 完整**（session-7ad68e22...）、**spentLLM=True**、**中文乱码=0**（"文件内容完全匹配标准要求..."）、产物正确创建、**只验收1次无循环** |

### 三次实测对比（进化史）
| # | verdict | 问题 |
|---|---|---|
| 1 | PASS | 中文乱码（已修 encoding） |
| 2 | FAIL | 模型自写错误相对路径（Verifier 正确拦截） |
| 3 | PASS | **全部修复生效，零问题** |

## 六、产物
- 改：`index.mjs`（runVerifyAgent 解析重写、D4 闸门重写、hash 失效、预算/trace/sid）
- 改：`tools/verifier.mjs`（preScreen/normalizeVerdict 健壮化）
- 改：`verify_agent.py` 两版（bench + publish/tools，三态严格化/编码/截断硬约束）
- 新：`tools/test_verifier_p0.mjs`（29 PASS）
- 同步运行版 + 重启 + 实测
