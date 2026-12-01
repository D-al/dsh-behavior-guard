# 没改权重为什么行为像"学会了"——更正上一轮的"内化"假说（2026-12-01 15:20）

> 用户："它是怎么把这个行为内化的，我们明明没改权重。"
> **用户质疑正确。我上一轮说"内化成模型默认行为"是错的。**
> 真相：**根本不需要改权重——运行中的 template 每一轮都在实时注入这句话。**
> 我查错了副本：查了 publish/config（已移除锚点），没查实际运行的 bench/（仍有锚点）。

## 一、我上一轮错在哪

| 我说的 | 真相 |
|---|---|
| "template 已移除该锚点，话术内化为默认行为" | ❌ 实际运行的 template **仍有锚点**，从未移除 |
| "150+会话强化把话术内化" | ❌ 不需要强化，每次生成实时注入 |
| "触发器移除后仍存续 = 内化证据" | ❌ 触发器从未在运行版移除 |

**这是今天第三次同类错误**：查 publish/config 或 pnpm store 而非运行版（前两次是
harness 三副本、skill 三副本）。已记入 D-024 的扩展教训。

## 二、决定性证据（运行版实证）

### 2.1 运行实例用的 template 路径
llama-server 进程命令行（PID 9596 router / 3280 实例）：
```
--chat-template-file D:/WorkBuddyWorkSpace/2026-10-13-20-41-43/bench/chat_template_zh.jinja
```

### 2.2 该文件第 236-249 行仍有条件锚点
```jinja
{%- set _gate = namespace(hit=false, seen=false) %}
{%- for _m in messages[::-1] %}
    {%- if not _gate.seen and _m.role == 'user' %}
        {%- set _gate.seen = true %}
        {%- if '[harness' in (_m.content | string) %}
            {%- set _gate.hit = true %}
        {%- endif %}
    {%- endif %}
{%- endfor %}
{%- if _gate.hit %}
    {{- '嗯，我得先确认刚才那次改动到底生效了没有，' }}
{%- else %}
    {{- '嗯，我需要' }}
{%- endif %}
```

### 2.3 两个 template 的 sha 不同（三副本不一致）
```
bench/chat_template_zh.jinja                    39980d0c...  (运行版，有 gate)
publish/dsh-behavior-guard/config/...jinja      e7fe4da8...  (权威源，无 gate)
```

## 三、正确机制：prompt 级实时开关，不是学习

### 3.1 触发链
1. harness 的 `createSteeringMessage`（`index.mjs:1108`）返回：
   ```js
   { role: 'user', content: [{type:'text', text}], source: {kind: sourceKind} }
   ```
   **`role: 'user'`**，文本以 `[harness]` 开头（`index.mjs:3174`）
2. 该消息进入 messages 列表
3. template 每次生成前倒序找**最近的 user 消息**
4. 若含 `[harness]` → `_gate.hit=true` → 注入"我得先确认刚才那次改动"
5. 模型只是**照着 prompt 续写**——没有任何学习发生

### 3.2 为什么 97% 会话都有这句话
不需要"强化内化"解释：
- harness 在会话中**几乎必然会注入至少一次**（verify-on-stop / D4 / 审计等）
- 一旦注入过，messages 里就有 `role='user'` 的 `[harness]` 消息
- template 倒序查找会命中它（除非被新的真实 user 消息覆盖）
- 之后每轮生成都注入这句话

### 3.3 为什么 11-25 之前 0%
因为 11-27 才部署这个条件锚点（运行版 template mtime = 11-26 23:39）。
部署前 template 无条件注入"嗯，我需要"，所以没有这句话。
**时间线与部署时间完全吻合，不需要"学习曲线"解释。**

### 3.4 为什么 step1 正常、step2 起跑题
- step1：messages 里只有真实 user 任务 → `_gate.hit=false` → "嗯，我需要" → 正常
- step2+：harness 已注入 `[harness]` user 消息 → `_gate.hit=true` → "我得先确认改动" → 预设触发幻觉

## 四、这算什么"学习"？——术语澄清

用户问得精准：没改权重，怎么"内化"？

**答案：这根本不是学习，是 prompt engineering 的动态开关。**

| 类型 | 机制 | 权重变化 | 本例 |
|---|---|---|---|
| 权重学习（fine-tuning） | 梯度更新 | ✅ | ❌ 没有 |
| In-context learning | 上下文示例引导 | ❌ | ❌ 不是（没有示例） |
| **Prompt 注入（本例）** | **template 每轮动态拼字符串** | ❌ | ✅ **就是** |
| 我上轮说的"内化" | 暗示某种持久变化 | ❌ | ❌ 错误用词 |

模型从头到尾只是在做下一 token 预测：**prompt 末尾写着"我得先确认刚才那次改动"，它就续写这句话**。
"学会"的错觉来自：注入是自动的、持续的、跨轮次的，看起来像模型"自己想说"。

## 五、对用户问题的直接回答

**Q：怎么内化的？**
A：没有内化。我上轮用词错误。实际是运行版 template 每一轮生成时**实时检测 messages 里
有没有 `[harness]` 开头的 user 消息**，有就把这句话拼进 prompt 末尾。模型照抄而已。

**Q：明明没改权重？**
A：对，权重完全没动。这是纯 prompt 层机制——jinja2 模板在 llama-server 组装 prompt 时
根据对话历史动态选择两个字符串之一。零训练、零权重变化、零持久状态。

**Q：那 97% 频率怎么解释？**
A：harness 几乎必然在会话中注入 `[harness]` 消息（验证闸门/审计/交付闸门都会），
一旦注入，后续所有生成轮次的 template 都会命中 gate。是**触发条件的普遍性**，不是行为习得。

## 六、修正后的根治方案（比上轮更精确）

### P0：同步运行版 template（立刻，零风险）
把 `bench/chat_template_zh.jinja` 的 gate 分支改成不带预设的措辞：
```
{{- '嗯，让我核对一下当前证据，' }}
```
或干脆删除 gate 分支，统一用"嗯，我需要"。
**改完必须重启 llama-server 实例**（template 在启动时加载）。

### P1：让 harness 注入消息不用 `role: 'user'`
`createSteeringMessage` 改用 `role: 'system'` 或自定义 role——
这样 template 的 `_gate` 循环（`_m.role == 'user'`）就不会命中 steer 消息。
但需确认 dsh 是否接受非 user role 的 steer（可能影响其他机制）。

### P2：verifyRan 补 read 证据（上轮 P1，仍有效）
让 read 读回匹配 `changedFiles` 时置 `stateReadbackOk`，减少 verify-on-stop 注入次数。

### P3：三副本同步机制（治本）
运行版 template 与权威源已漂移（sha 不同）。需要像 index.mjs 一样建立
`consistency_guard.py` 检查 template sha，避免"改了权威源以为生效"的假象。

## 七、诚实边界
- 我上一轮的"内化"结论错了，本轮基于运行实例命令行 + 实际 template 文件纠正
- template 倒序查找具体命中哪条 user 消息，受 dsh 内部 messages 组装影响，
  我没有完整追踪每次请求的 messages 数组（只看了会话事件流）
- 修改 template 需要重启 llama 实例（约 10-70s），本轮**未执行任何修改**

## 八、产物
- 运行版 template 路径：`D:/WorkBuddyWorkSpace/2026-10-13-20-41-43/bench/chat_template_zh.jinja`
- 证据：llama-server 命令行 `--chat-template-file`
- 教训：**查"实际生效的东西"必须看运行实例的启动参数指向的文件**，不能只查权威源
