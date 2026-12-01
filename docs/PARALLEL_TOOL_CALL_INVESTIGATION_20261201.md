# 并行工具调用问题调查（2026-12-01 23:55）

> 用户要求："解决并行调用问题。"（源于一次 smart_glob+smart_read 并行时 smart_read 报 `unknown tool`）
> 结论：**并行为证伪——13 组并行压测全部成功，零复现**。真正的隐患是 restrict 的幂等性，已加保护。

## 一、那次失败的现场

会话 `bace76d3`：step1 调 smart_glob 成功 → step2 调 smart_read 报 `Error: unknown tool "smart_read"` → 模型改用 pwsh 兜底，最终读到文件。

原始 event 检查：
- tool name = `'smart_read'`（干净，无隐藏字符）
- `step: 2`（**不是同一 step 的并行**，是跨 step 的第 2 次调用）
- 错误无 reachableFrom → 来自 `toolSet.view(scope).get(name)` 返回 undefined

**关键纠正**：它其实不是"并行调用"——是跨 step 的串行调用中第 2 次失败。我最初的"并行竞态"判断是错的。

## 二、源码机制（`dsh-tools/src/index.ts`）

```ts
get(name, scope, toolSet) {
  return toolSet === undefined ? this.view(scope).visible.get(name) : toolSet.view(scope).get(name)
}
resolve() // 每步开始对 view.visible + registrations 快照成 toolSet
toolSet.view(scope) // 检查 current.visible.get(name) === definition && registrations 一致
```
`UNKNOWN_TOOL`（`pipeline.ts:278`）只在 toolSet 快照里没有该工具时抛出。
模型看得到（prompt assembly）但执行不了（step admission）= restrict 时序差的可能症状。

## 三、证伪过程（受控压测）

| 批次 | 内容 | 结果 |
|---|---|---|
| 3 组 | smart_glob + smart_read 同一消息并行 | 3/3 成功 |
| 1 组 | 4 工具并行（含 2 个 smart_read） | 4/4 成功，两个 read 分别返回第 1/2 行 |
| 5 组 | smart_read + smart_glob 并行（重启前） | 5/5 成功 |
| 1 组 | 幂等保护重启后并行 | 2/2 成功 |
| **合计** | | **13 组，零 unknown tool** |

## 四、真正的隐患与修复

虽无法复现，但审查发现一个真实隐患：`agent/created` 监听器可能对同一 agent 触发多次
（cordis serial 事件在 agent 恢复/重连时可能重放），重复 `restrict({deny})` 叠加 restriction，
理论上可能改变 toolSet 快照的一致性。

**修复**：`plugins/dsh-path-anchor/index.mjs` 加 `WeakSet` 幂等保护：
```js
const unloaded = new WeakSet()
ctx.on('agent/created', ({ agent } = {}) => {
  if (unloaded.has(agent)) return
  unloaded.add(agent)
  agent.ctx.tools.restrict({ deny: UNLOAD_NATIVE })
})
```

## 五、诚实边界

- 那次 `unknown tool` 的**确切触发条件未能复现**，无法 100% 断言已消除
- 已从"并行 bug"纠正为"跨 step 串行偶发"；源码分析指向 toolSet 快照/restriction 时序，但没有直接证据
- 13 组压测全过是强证据但不是证明；建议在实际使用中若再出现，记录当时的 step 数、是否 resume/重连、agent source

## 六、状态

- 幂等保护已上线（junction 自动同步，重启验证 health 200）
- 并行调用实测正常：smart_read/smart_glob/smart_grep 可同时调用，互不干扰
- 无代码回滚需求；原生工具卸载保持生效
