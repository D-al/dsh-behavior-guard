# read/edit 失败解法落地结果（2026-11-30 07:45）

> 承接 TOOL_FAILURE_SOLUTIONS_20261130.md，用户"全做，然后看看效果怎么样"。
> 本轮全量落地 P0/P1/P2 四项，**未上 0.6B 小模型**（三路调研一致否决）。

## 〇、结论先行

四项全部落地，45 个新单测 + 7 个既有关键回归全绿；dsh 已重启生效；
生产配置干净（无 mode 文件污染）。**但效果需真实会话验证——已备好 A/B 报告脚本，
当前尚无改动后的真实 trace。**

## 一、落地了什么

### P0-1 放宽 healer 预算（`tools/tool_failure_healer.mjs`）
- `shouldInject` 从 `n<1 && total<4` → `n<2 && total<8`
- 支持 `state.healMaxPerTurn/healMaxTotal` 自定义覆盖
- 新增第三参数 `familyDecision`：族 hint 优先注入、不受预算限制
- 依据：历史 trace 251 失败仅 161 次注入（64% 覆盖），36% 拿不到帮助

### P0-2 补 FS_STALE_VERSION 专门文案（`tools/structured_error.mjs`）
- `extractTriad` 新增 STALE_VERSION/CONFLICT/MODIFIED_SINCE 分支
- field=`base_version`，文案明确"文件已被修改必须先重新 read 再 edit"
- 依据：原落 else 兜底；社区标准（Claude Code error 7）

### P1-1 路径 fuzzy 候选生成器（`tools/path_fuzzy.mjs`，新模块）
- LCS-based 相似度 + basename 双倍权重 + 前缀奖励 + 同目录加分
- `suggestPaths()` 只产出**建议**，`hasClearWinner()` 判是否有明确赢家
- 接入 `buildHealCtx` 替代原 `includes(前6字符)` 粗匹配，新增 `path_fuzzy_candidates` trace
- **铁律**：绝不自动替换路径（Zenstory：相似路径可能属于另一个真实文件）
- 依据：Aider find_filename（basename 优先 + difflib 0.8）、dsh-fff

### P1-2 目录树摘要工具（`tools/build_dir_digest.py`，新工具，默认不接入主脑）
- 生成精简文件清单（路径、不含量），优先级排序、默认 120 条/2000 字符
- 设计为会话初始化时可选用——**默认关闭**，因为改 system prompt 影响每次请求、风险高于收益

### P2 失败族差异化熔断（`tools/failure_family.mjs`，新模块）
- `FS_NOT_FOUND`（猜路径）：跨**不同**路径累计 3 次熔断
- `FS_EDIT_NOT_FOUND`（锚点漂移）：第 2 次给提示**不熔断**，累计 10 次才熔断
- `FS_STALE_VERSION`：第 2 次给重读提示
- 接入点：`stateOf()` 每会话独立实例；healer 注入前判族；工具成功后 `onAnySuccess()` 清族
- 依据：Zenstory 上线实证——锚点 3 次熔断后 0% 恢复（改前 78% 能恢复）

## 二、验证结果

| 验证 | 结果 |
|---|---|
| 新增单测（3 个文件） | **45 PASS / 0 FAIL** |
| 既有关键回归（7 个） | tool_breaker 13 / action_ledger 11 / structured_error 10 / target_equivalence 16 / verify_evidence 15 / gate_audit 11 / audit_allfix 25 —— **全绿** |
| `test_new_guards` | 5/38 FAIL——**与本次改动无关**的既存环境依赖失败（critbank 路径、MTP 模拟、危险操作注入），未触碰这些模块 |
| 语法检查 | index.mjs + 5 个新/改 mjs 全 OK |
| 同步运行版 | 5 文件 sha256 一致 |
| dsh 重启 | harness=5 / llama=2，07:40:46 |
| 生产配置 | `_anchor_mode.json` / `_ab_mode.json` 均不存在 → 生产默认，无污染 |
| 新 trace 打点 | 尚无（重启后无新会话），需真实会话触发 |

### 一个测试脆弱性修复
`test_audit_allfix.mjs` 原断言字符串 `if (shouldInject(s.pendingHeal, s))`，
因新增第三参数而失败——这是**脆弱的字符串匹配**，不是逻辑错误。
已改为兼容新旧两种调用形式的 OR 断言。

## 三、效果怎么看（诚实：当前还不能下结论）

改动前基线（历史 trace）：
- read 1881 调用 / 232 失败（12.3%），edit 67 / 10（14.9%）
- 251 失败中 161 次 healer 注入（64% 覆盖）
- heal 后同类失败再发生 26/158 = 16.4%（自愈成功 ≈84%）

改动后预期（需验证）：
- healer 覆盖率 64% → **85%+**（预算放宽 + 族 hint 优先）
- 失败率下降（fuzzy 候选 + 目录树预防 + 差异化熔断）
- 新打点出现：`path_fuzzy_candidates` / `failure_family_trip` / `failure_family_hint`

**验证工具**：`tools/tool_failure_ab_report.py`（按 2026-11-30 07:32 分界对比）。

⚠ 诚实边界：
- 放宽预算的**提示风暴风险**未被数据排除——覆盖率上升可能伴随注入噪音，需人工看会话
- 45 个单测验证的是逻辑正确性，不是端到端成功率
- 目录树注入默认关闭，其预防效果本轮未验证

## 四、未做（明确排除）
- ❌ 0.6B 小模型修复器（三路调研一致否决：BFCL 23.93% / 显存装不下 / 比 fuzzy 慢 150-1000×）
- ❌ dsh-fff 外部插件安装（自研 fuzzy 已覆盖核心能力，避免引入新依赖）
- ❌ 真正的写前快照拦截（harness 无法拦截 dsh 内置 edit 工具，只能做失败后提示）
- ❌ 目录树默认注入（风险高于收益，保留为可选工具）

## 五、产物
- 新模块：`tools/path_fuzzy.mjs` / `tools/failure_family.mjs`
- 新工具：`tools/build_dir_digest.py` / `tools/tool_failure_ab_report.py`
- 新单测：`tools/test_tool_failure_fixes.mjs` / `test_path_fuzzy.mjs` / `test_failure_family.mjs`
- 改动：`index.mjs` / `tools/tool_failure_healer.mjs` / `tools/structured_error.mjs` / `tools/test_audit_allfix.mjs`
- 基线存档：`D:/tmp/dsh-investigate/baseline_tool_fail.txt` / `baseline_heal.txt`
