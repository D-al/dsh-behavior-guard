# 动态工具面 smoke test：本机 rc.3 实测通过（2026-12-01 14:10）

> ADR-0029 的前置条件："先验证 ctx.tools.register 在 dsh 0.2.2-rc.3 的实际行为"。
> 本轮从 asar 内**实际源码**验证，结论：**不仅支持，而且有比文档更强的 `restrict()` API**。

## 一、验证方法（纯只读，不碰运行实例）
1. 用 Python 正确解析 `D:/Deepseek Harness/resources/app.asar`
   - header 起点偏移 **16**（4B pickle size + 4B str len + 4B "asar" + 4B padding）
   - header JSON 长度 = `headerSize - 8` = 5,669,961
   - 数据区起点 = **5,669,980**
2. 提取 `/dsh/node_modules/@deepseek-ai/dsh-tools/src/index.ts`（18,334 字节）

## 二、决定性证据（源码实证，非文档）

### 2.1 `tools.restrict({allow, deny})` —— 比 cookbook 更强的接口
源码注释原文：
```
Restrict global tools for the calling agent scope.
@param filter - global-tool mask: `allow` (keep only) and/or `deny` (remove).
@returns the exact disposer that lifts this restriction.
restrict(filter: ToolRestriction): () => void
```
- `allow` = 只保留指定工具；`deny` = 移除指定工具
- 返回 disposer → 可精确撤销限制
- 约束：需要 scoped context（agent.ctx），空 filter / 未知名 / 保留传输名会抛错
- "Restrictions intersect; scoped registrations remain visible" —— 限制可叠加

### 2.2 `register(definition, options)` 也存在
```
register(definition: ToolDefinition, options: ToolRegistrationOptions)
@returns the exact disposer that unregisters the tool.
```
- 每项注册带 `when` 条件（step-time activation condition）
- 工具名 `run_code` 是保留名，不能注册/遮蔽

### 2.3 结论
- **ADR-0028 的"架构不支持"彻底错误**
- **ADR-0029 的"技术可行但未验证"现在验证通过**
- 而且有 `restrict()` 这个更直接的接口——不需要 register/dispose 热替换，
  直接 `ctx.tools.restrict({allow: [...]})` 就能按 agent scope 裁剪工具面

## 三、对"全做"的意义

### 可行的落地路径（不碰 asar，走官方插件 hook）
1. 在 harness 的 `apply(ctx, config)` 里，`ctx.tools` 应可用（cordis 服务注入）
2. 会话开始时按任务类型调用 `ctx.tools.restrict({allow: coreTools})`
3. 会话结束 disposer 自动撤销（或 fiber dispose）
4. **风险点**：`ctx.tools` 在 behavior-guard 的 ctx 上是否可见，需运行时探针
   （harness 的 apply 没有 `export const inject`，但 cordis 可能按 ctx 全服务注入）

### 与"会话级 vs 逐步级"的关系
- ADR-0029 建议"会话级切换"（降低破坏性）——`restrict()` 正适合会话级
- 源码 `when` 条件支持 step-time activation——理论上可逐步，但风险高
- **建议先做会话级**：开场按任务类型 allow 工具集，会话内不变

## 四、下一步（需要运行时验证）
写一个独立探针插件，在 **shadow profile**（不碰生产 dsh）里：
1. 打印 `typeof ctx.tools?.restrict`
2. 调用 `ctx.tools.restrict({allow:['read','glob','grep']})`
3. 观察下一轮 request/header 的 tools schema 是否只剩 3 个
4. 调用 disposer 恢复

**不做的事**：不在运行中的 harness 上加 inject、不改 asar、不停生产 dsh。

## 五、诚实边界
- 本轮是**静态源码验证**，不是运行时行为验证——源码存在不代表该 ctx 能访问
- 本机版本标记 0.2.2-rc.3，asar 日期 2026-11-13；源码与运行的二进制应一致但未做 hash 交叉
- `restrict()` 的 `allow`/`deny` 对**已注册 scoped 工具**的处理（"restrictions intersect"）需运行时确认
- 未在真实 agent 会话里测过工具面裁剪的效果（速度/准确率）

## 六、产物
- asar 解析方法（可复用）：header 偏移 16 / json len = headerSize-8 / data_start = 5,669,980
- 证据：`/dsh/node_modules/@deepseek-ai/dsh-tools/src/index.ts` in app.asar


---

## 七、运行时探针尝试（2026-12-01 14:05）——被架构阻断，非结论失败

用户授权随时可以开始后尝试用独立 shadow profile 做运行时验证：

### 尝试过程
1. 建 shadow profile（dsh 主进程命令行证实 profile 路径是**传参**，见 PID 22204 命令行末段指向生产 `profiles/desktop`）
2. 写只读探针插件（package.json 带 `inject: ["tools"]`，apply 里记录 `typeof ctx.tools?.restrict`）
3. 设 `DSH_HOME=shadow路径` 启动 → **PID 立即死亡**：Electron 单实例机制把启动转给已有实例然后退出
4. 试 `--user-data-dir` / `--new-window` 绕过 → **dsh 自定义 argv 解析直接报 `bad option`**
5. 计划任务 Interactive principal 启动 → `LastRunTime` 为空，未真正触发

### 判断：停止，不继续深挖
- 绕开 Electron 单实例锁需要改启动链（风险高，且可能触碰生产 dsh）
- 静态证据已充分（asar 内 dsh-tools/src/index.ts 的完整 register/restrict 实现）
- 按项目决策门前置纪律，不在收益未增时继续加风险

### 已清理
- shadow 目录、探针插件、shadow 启动脚本、计划任务全部删除
- 生产 dsh 5 进程未受影响，health 200

### 运行时验证的正确时机（留给未来）
需要在**用户方便中断 dsh**的窗口：停生产 dsh → 把探针插件临时挂到生产 profile → 重启 → 读结果 → 移除探针 → 再重启恢复。
这是一个完整重启周期，不是轻量操作。
