# dsh 插件生态替代性调研：哪些功能可被市场插件替代（2026-11-29）

> 用户问："我们已实现的功能和正在实现的想法里，有哪些是市场上存在的 dsh 插件（不包括我们做的）可以完美替代的？"
> 方法：3 路并行调研（官方生态 / 社区 hook 生态 / 跨生态对照）+ WebFetch 实测核实关键插件。
> star 数以 GitHub API 实测为准（第一路），第三方聚合站数字严重失真，不采信。

## 〇、一句话结论

**严格意义上"完美替代"（功能等价 + 稳定维护 + 可直接装）的：一个都没有。**
原因：dsh 治理类插件清一色创建于 2026 年 8–11 月、star 多为 0–105、多数单次提交，
处于"新生儿"阶段。**没有任何单一插件打包本地 13 项功能。**

但分档看，结论很有行动价值：

| 档 | 功能 | 行动 |
|---|---|---|
| 🟢 强替代（多成熟方案） | 会话桥、审批委托、压缩存档 | **可评估替换**，但注意自研版有自己的增量 |
| 🟡 强功能但重集成 | 真值校验/完成闸门（dsh-verification） | 功能远超本地，**但需打上游 seam 补丁**，不是即插即用 |
| 🟠 官方内置，可砍自研 | todo 闹钟 / 提醒 | **需本机验证** dsh 版本是否真有 |
| 🔴 社区确无现成品 | 结构化报错、目标等价、意图漂移、L0-L3 分级、假阳性运行时审计、按参数账本 | **保留自研**（这是差异化价值） |

## 一、dsh 插件机制（决定"可替代"的可行边界）

- 架构：everything-is-a-plugin，基于 Cordis（emit/waterfall/parallel/serial/bail）
- 安装：`dsh plugin --profile <...> add <npm|github|git+URL>`，需重启 profile
- 扩展缝：`tools.guard()`（单调守卫，拒绝不可撤销）、`tools/pre-execute`、`tools/post-execute`、
  `agent/pre-step`、`agent/turn-stopping`、`approval/request`、`core/subagent`、`skill`
- 覆盖配置写 `cordis.patch.yml`（写 settings.yaml 无效）
- ⚠ dsh 处于 Developer Preview，插件契约会破坏性变更；各插件锁定不同 dsh 版本

## 二、逐项对照表（13 项本地功能）

star 为 GitHub API 实测（2026-11-29）。证据：A=官方仓库/README直核，B=多第三方交叉，未发现=多轮检索无果。

| # | 本地功能 | 可替代 dsh 插件 | star/时间 | 档 | 证据 |
|---|---|---|---|---|---|
| 1 | 工具断路器 | `MrWeiCodes/dsh-loop-guard`（硬止损）；官方 `repeat-tool-reminder`（仅提醒）；`hashgraph-online/hol-guard-plugin`（fail-closed 前置闸） | 44★/11-27 | 🟠部分 | A/B |
| 2 | 行动账本（按参数） | `disyli/dsh-tool-call-stats`（0★，无参数维度）；`dsh-verification` 证据账本 | 0★/08-16 | 🔴部分 | A |
| 3 | 真值校验 | **`bpc-oss/dsh-verification`**（契约权威+真实工具证据+T0-T4+召回100%/误报0%/172测试）；`KrimsonSun/dsh-result-check`（纯代码零模型调用） | 2★/08-26 | 🟡强功能/重集成 | A（WebFetch实测） |
| 4 | 结构化错误提示 | `dsh-tool-normalizer`（97.7%自愈率/15,460样本）；官方 `timeout-policy` | 0.5.2版 | 🟠部分 | A/B |
| 5 | 目标等价（换工具绕路） | **未发现**专门插件；`dsh-verification` 契约五元组仅间接覆盖 | — | 🔴不可替代 | 未发现 |
| 6 | 假阳性审计（门控误拦率） | `PHM-Audit/dsh-action-guard`（0★，benign FP=0）；`dsh-verification` bench 0%误报。均**无运行时误拦率统计** | 0★/11-09 | 🔴部分 | A |
| 7 | L0-L3 早收尾守卫 | `GreenLv/dsh-completion-guard`（任务契约+完成认证，缺证据扣住不放行）；`dsh-wrapup-guard`；分级语义**未发现** | ~2★/11-17 | 🟠部分（分级缺失） | A/B |
| 8 | 多角色审计 | `yangdcm/dsh-expert-team`（12角色/9阶段/qa-reviewer强制裁决）；`dsh-review`。精确 triad 未发现 | 未核验 | 🟠部分 | B |
| 9 | todo 闹钟 | 官方 `schedule/reminders`（after/at/cron）；`dsh-proactive`（18★，jitter/静默时段/日预算） | 18★/10-26 | 🟢强替代 | A |
| 10 | 压缩存档 | 官方 `core/compaction`；`dsh-smart-compact`/`compaction-weave`/`dsh-context`（1375★） | 多方案 | 🟢强替代 | A/B |
| 11 | 意图漂移检测 | `dsh-goal-ledger`（0★，作者自述 embedding 距离低可靠性且已实测误判）；专门检测器**未发现** | 0★/11-19 | 🔴不可替代 | A |
| 12 | 会话桥 | **`tonyzdev/dsh-session-messaging`（105★/12fork，生态最成熟）**；`heartmove/dsh-session-bridge`（11★）；`Jason25417/dsh-external-bridge` | 105★/11-04 | 🟢强替代 | A/B |
| 13 | 审批委托 | `Jiao-XXX/dsh-auto-approve`（22★，sandboxed-auto 档）；官方实验性 Auto review；≥7 个独立实现 | 22★/10-02 | 🟢强替代 | A/B |

## 三、关键判断（逐档展开）

### 🟢 强替代：可以直接评估替换的 3 项
1. **会话桥**：`tonyzdev/dsh-session-messaging` 105★，工具集几乎一致（session_list/send_message/create）。
   我们的自研版优势是"api() 每次重读 descriptor 跟随重启后 token/port 变化"——替换前需确认对方也有。
2. **审批委托**：`Jiao-XXX/dsh-auto-approve` 22★ + 官方实验性 Auto review，语义一致。
   我们自研版已稳定运行，替换收益主要是"少维护一个插件"，需权衡迁移风险。
3. **压缩存档**：官方 core/compaction + 多个社区增强。**但本机无法验证 dsh 版本是否真内置**
   （本体 asar 打包，node_modules 里 grep 不到）。→ 先验证再决定，不要盲砍。

### 🟡 强功能但重集成：dsh-verification
这是功能上最能"降维打击"本地真值校验+verify-on-stop+交付闸门的插件：
- 服务端 mint 契约（模型不能自定验收标准）← 比本地 `verify-on-stop` 更硬
- selector 冻结（工具+参数哈希）+ 真实工具输出作证据 ← 比本地 `verify_evidence.mjs` 更严
- 完成闸门 deny + 缺陷清单 + append-only 可重放 ← 比本地交付闸门更完整
- 召回 100% / 误报 0% / 172 测试全绿

**但**：需打上游 GoalTransitionGuard seam 补丁（vendor + pnpm overrides），
明确警告"不得装任何 @deepseek-ai/dsh-* 运行时依赖"（符号分裂会崩）。
→ 这是**重集成**，不是"装个插件"。适合作为未来架构升级选项，不适合现在换。

### 🔴 社区确无现成品：本地差异化价值所在（5 项）
结构化报错规范化 / 目标等价（换工具绕路）/ 意图漂移专门检测 / L0-L3 分级守卫 / 假阳性运行时误拦率统计 / 按参数行动账本
—— 多轮检索确认无专门插件，社区只有单点近似品。**这些是本地自研的合理性证明。**

## 四、数据陷阱（必须知道）
- 第三方聚合站（dshpluginhub.ai / deepseekharnessai.com 等）动辄报数千 star，
  GitHub API 实测治理类插件只有 0–105 star。**不可作为维护度证据。**
- `zriyox/dsh-verify-judge`：GitHub API 404（已删/改名）
- `dsh-plugins/dsh-approve-for-me`：archived、0★
- dsh 处于 Developer Preview，插件与宿主版本强绑定，落地前必须逐仓库做兼容性+安全审计

## 五、最终建议
1. **不追求"完美替代"** —— 不存在，且本地 13 项是统一编排的治理层，拆成 6 个单点插件反而更脆。
2. **立即行动的唯一项**：验证本机 dsh 版本是否内置 compaction/reminders；
   若是，砍掉本地重复实现（P0 压缩存档 / todo 闹钟）。
3. **可评估替换**：会话桥（105★）比自研成熟——但需确认"跟随重启 token/port"特性。
4. **战略选项**：dsh-verification 作为下一代验证层候选，排期做兼容性 PoC，不急。
5. **保留自研**：5 项社区空白 + 统一编排能力，这是本地插件的核心价值。

## 六、诚实边界
- 第三路（跨生态对照）尚未返回，跨生态层待补
- star 以第一路 GitHub API 实测为准；第二路部分数字来自第三方快照未实时核验
- 本地 node_modules 只有 8 个插件，其中 `dsh-session-recycle-bin` 是市场插件（Seetraum/harness-session-delete），其余多为自研
- 本轮只调研，未安装/卸载任何插件
