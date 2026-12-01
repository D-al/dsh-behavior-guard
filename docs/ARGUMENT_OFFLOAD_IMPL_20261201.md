# 参数外包实现与实测（2026-12-01 21:15）

> 用户要求：分析已有实现 → 评估差距 → 全做 → 实测效果。
> 两次纠偏：(1) "工具不支持就改造工具本身，让工具适配模型，争取一次成功"；
> (2) "把改造好的工具放进 harness 插件，用工具面约束替换不好用的工具"；
> (3) "测试时故意犯之前犯过的错（若从源头解决就不用）"。
>
> **最终结果：✅ 源头解决，端到端实测通过——三类历史错误路径全部一次调用成功。**

## 一、已有实现盘点
L0 部分（示例只在 AGENTS.md）、L1 无、L2 有 70% 零件（executeReadOnly/path_fuzzy/ambiguity/pre-execute）无装配、L3 无、L4 不做、L5 部分（deny 通道）。

## 二、走过的弯路（如实记录）
1. **harness pre-execute 里 deny 回问**：端到端成功（trace `arg_offload_path` + 模型用正确路径重调 + 读到 11 条），
   但这是"失败后补一轮"——用户否定的方向。
2. **harness 里改写 exec.parameters**：dsh 源码 `pipeline.ts:159` 明确 `deepFreeze(detached)`，
   探测证实 `Cannot assign to read only property 'file_path'` → 架构封死。
3. **harness apply() 顶层 `ctx.tools.register`**：工具列表里没出现 smart_read（注册时机/scope 不对）。
4. **pre-step hook 里 `agent.ctx.tools.restrict`**：分支未执行（三级探测确认）。

## 三、最终方案（成功）
**独立 cordis 插件 + 工具面注册**（bridge 同款加载模式）：
- 插件目录：`plugins/dsh-path-anchor/`（package.json + index.mjs + smart_read_tool.mjs）
- `export const inject = ['tools']` 保证 service 就绪；`export function apply(ctx, config)`
- `ctx.tools.register(makeSmartReadTool(...))` 注册 `smart_read`
- 关键格式（对比 bridge 才发现的坑）：
  - package.json 必须有 `exports["./package.json"]` + `dsh` 元数据
  - **不要** `export default`（bridge 只有命名导出 apply）
  - import 用插件目录内的相对文件（junction 后相对路径仍指向真实目录）
- profile 接入：`cordis.patch.yml` 追加 insert 条目 + `package.json` bundles 加 `dsh-smart-tools`
- junction：`node_modules/dsh-smart-tools -> plugins/dsh-path-anchor`（Windows symlink 需特权，junction 不需）

## 四、故意犯错实测（用户要求）
| 输入路径（历史上必失败）| 之前行为 | 现在 |
|---|---|---|
| `bench/critbank.json` | glob 搜索 + 重试 | ✅ smart_read 一次成功，读到 11 条 |
| `critbank.json`（纯文件名）| 找不到 | ✅ 一次成功 |
| `p/bench/critbank.json`（错误前缀）| 找不到 | ✅ 一次成功 |
| `D:/publish/dsh-behavior-guard/config/critbank.json`（丢目录段）| 找不到 | ✅ 一次成功 |

最后一个合集测试：模型在同一 step 连续调用 3 次 smart_read，三个 tool_result 都返回 `1: [`（文件第一行）——**全部命中同一真实文件**。

## 五、安全性
- 只锚定 **basename 唯一命中且真实存在** 的文件；多解/无解 → 返回明确错误，不猜
- 曾实测模糊匹配阈值 0.82 会把 `probe_nope.txt` 错配到 `probe-a.txt` → 已改成只接受大小写差异的精确匹配（Windows 语义）
- `smart_read` 是新增工具，原生 `read` 未被移除（fail-open）；模型看到它并主动使用

## 六、产物
- `plugins/dsh-path-anchor/`：可复用的工具面插件（注册改造工具的模式）
- `tools/smart_read_tool.mjs`：工具侧锚定实现（单测通过）
- `tools/path_resolver.mjs`、`tools/locator_resolver.mjs`：解析/定位模块（单测通过）
- `tools/tool_surface.mjs`：早期尝试（未用，保留）
- harness 里 `argOffloadEnabled`（默认关，deny 路线）+ `smartToolSurfaceEnabled`（默认关，未成功的 harness 内注册路线）——**都不影响生产**
- 生产插件已生效：smart_read 在工具列表中，模型实际使用

## 七、诚实边界
- old_string 定位器（`locator_resolver.mjs`）只做了单测，未做端到端——需要模型使用带 locator 参数的 schema，下一步可注册 `smart_edit` 工具
- `smart_read` 的输出格式自己定义（行号 + 截断），与原生 read 的 presentation 不完全一致
- 插件通过 profile patch 接入；dsh 更新覆盖 profile 时需重新应用（patch 文件已备份）

## 七·五、门禁最终确认
首次门禁出现 79/25（比基线多 2 个 test_falsegreen_fixes / test_tool_breaker），
单独跑这两个测试均为 PASS；重跑门禁恢复 81/23，与基线完全一致 → 并发假阴性，非本次改动引入。

## 八、下一步
按同样模式注册 `smart_edit`（接受 line_range/symbol 定位器，工具侧从真实文件取 old_string），
即可从源头解决 old_string 14.5% 失败率。
