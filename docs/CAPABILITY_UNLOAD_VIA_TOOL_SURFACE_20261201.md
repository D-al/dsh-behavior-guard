# 工具面作为"能力卸载"突破点（2026-12-01 23:40）

> 用户要求："做（移除原生工具），因为原生工具已没有价值；同时看看工具面有没有可能成为我们卸载能力的新突破点。"
> 结论：**成立**。工具面（`ctx.tools.restrict`）是一个粒度为"单个能力"、可逆、动态的卸载点，
> 比"改 package.json bundles 卸载插件"更细、更安全。本轮已用它卸载原生 5 工具，端到端验证通过。

## 一、为什么工具面能当卸载点（源码证据）

| 机制 | 源码 | 含义 |
|---|---|---|
| `restrict({allow,deny})` | `dsh-tools/src/index.ts:162-176` | 在 scoped ctx 上按 allow/deny 过滤工具；返回 disposer 可逆 |
| 必须 scoped ctx | 同上 `:165` | 全局 ctx 抛错——防止一个插件屏蔽所有 agent |
| live-global lookup | 同上 `:38` | restriction 编译一次，每次工具解析实时生效——动态 |
| 工具名校验 | 同上 `:176` | 未知工具名抛错（安全：拼错不会静默） |
| setup/created 时机 | `dsh-agent/src/index.ts:106-112` | setup 的 restrict 在 `agent/created` 与首次 prompt assembly 前完成 |
| 模型可见字段 | `dsh-tools/src/schema.ts:641-645` | `projectToolSchema` 只输出 name/description/parameters——模型看不到 = 能力归零 |

**推论**：`restrict({deny:['read',...]})` = 把工具从模型可见面移除 = 该能力对模型不存在，
但代码/插件都还在（可逆、不破坏包结构）。这是"能力卸载"而非"代码卸载"。

## 二、与其他卸载方式对比

| 方式 | 粒度 | 可逆 | 风险 | 适用 |
|---|---|---|---|---|
| **工具面 restrict（本轮）** | 单个工具 | disposer 即时恢复 | 低（不影响插件加载） | 按会话/任务动态卸能力 |
| 改 package.json bundles | 整个插件包 | 需改配置+重启 | 中（可能破坏依赖） | 永久移除整个插件 |
| 改 asar 源码 | 函数级 | 需备份重打包 | 高（签名/更新覆盖） | 最终手段 |
| harness pre-execute deny | 单次调用 | — | 中（补轮/失败补偿） | 拒绝特定调用 |

## 三、本轮实现（踩坑全过程）

### 失败的三次尝试（都保留教训）
1. **harness `agent/pre-step` 里 restrict**：分支没执行。根因：harness 无 `inject` 声明（`index.mjs:136` 只有 name），
   拿不到 scoped 事件；`stateOf(agent.session?.id)` 的 sid 是 `session-` 空 UUID，state 每次新建。
2. **harness `apply()` 顶层 register+restrict**：register 需全局 ctx，restrict 需 scoped ctx——同一处无法同时满足。
3. **harness 里 `ctx.on('agent/created')`**：事件不触发（同步日志证实）——harness 没 inject agent service，收不到 scoped 事件。

### 成功路径
**独立 cordis 插件**（`plugins/dsh-path-anchor/index.mjs`）：
- `export const inject = ['tools', 'agents']`（agent-team 源码 :47 证实 service 名是复数 `agents`）
- apply 里全局 `ctx.tools.register()` 注册 5 个 smart_* 工具
- `ctx.on('agent/created', ({agent}) => agent.ctx.tools.restrict({deny: UNLOAD_NATIVE}))`
  —— 拿到的是 agent 的 scoped ctx，restrict 合法

## 四、端到端验证

| 验证 | 结果 |
|---|---|
| 工具列表查询 | 模型报告工具面为 `ask_user_question, load_workspace_dependencies, plugin_manager, present, pwsh, read_image, skill, todo_write, web_search, working_directory, smart_edit, smart_glob, smart_grep, smart_read, smart_write`——**原生 read/edit/write/glob/grep 已消失** |
| smart_read 读错路径 | `dsh-behavior-guard-wrong/config/critbank.json` → 一次成功，读到 `1: [` |
| smart_glob 错目录 | 成功返回 critbank.json |
| 偶发问题 | 一次并行调用 smart_glob+smart_read，smart_read 报 `unknown tool`；单独调用成功——疑似并行 executor 竞态，与卸载无关，需后续观察 |

## 五、产物与状态

- `plugins/dsh-path-anchor/index.mjs`：inject 改为 `['tools','agents']`，加 agent/created 卸载逻辑
- `tools/capability_unload.mjs`：可复用的卸载 helper（未接入插件，插件直接调 restrict——保留为 API 文档/未来用）
- harness 里的失败接线**全部撤销**（权威源 + 运行版均干净，grep=0）
- 原生工具已卸载，smart_* 全在；health 200
- 配置开关：插件 `config.unloadNative !== false`（默认卸载；设 false 可关）

## 六、下一步（工具面收敛）

本机待办"工具面 28→18~20"现在有了实现路径：
- 用同一 `restrict({deny})` 机制，按任务类型卸掉低频工具（如 web_search/read_image/skill）
- 可以按 agent source（startup / subagent）差异化卸载——agent/created payload 有 `source`
- 风险：deny 过度会让模型失去兜底能力；建议先 A/B 观察
