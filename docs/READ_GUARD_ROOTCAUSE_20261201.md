# 读守卫失效根因排查（2026-12-01 19:50）——"查到底"

> 用户："查到底"（针对上一轮发现的"1230 次真实重复读，守卫 trace 0 次"）
>
> 结论：**查到两个确定性 bug，已修复**。端到端验证受限于本机 35B 的路径错误，
> 但根因有确凿 trace + 离线数据证据，修复经过单测。

## 一、证据链（怎么查到的）

### 1.1 确认"守卫确实没生效"
- trace 中 `read_dup_detected` = **0**、`read_dedup_stub` = **0**、`read_denied` = 164（全是测试假数据）
- 但直接从 session 事件流统计：426 个含 read 会话中 276 个（64.8%）有重复读，共 **1230 次**
- **守卫配置明明是 `readDedupEnabled:true` + `readGuardEnabled:true`**

### 1.2 受控实验
发任务让 35B 连续读同一文件 3 次 → 工具调用 `['read','read','read']`，守卫 trace 零新增。

### 1.3 插桩定位（关键）
在写入路径逐级插 DEBUG trace，得到决定性数据：

```
FINALDBG sid cdc4f84b nm 'read'  txt 33586  fp0 ''        fullArgs ''    ← 失败案例
FINALDBG sid c7aec0f5 nm 'read'  txt 33586  fp0 'D:/...'  fullArgs '{"file_path":...}'  ← 成功案例
```

同一段代码，为什么 `fullArgs` 一会空一会对？
**因为写入端用 `s.trail.filter(x=>x.kind==='call').pop()` 取"最后一个 call"——
当 tool/result 到达时，trail 里最后一个 call 可能不是本次 read 的 call**（并行/交错调用、或系统注入的 call），
取到空 fullArgs → `fp0=''` → `nb0=''` → `if (nb0 && ...)` 恒假 → **readFacts 从不写入**。

而 tool_result 事件里**根本没有 `name` 字段**（data keys 只有 `turn/step/message/meta`），
完全依赖从 trail 反查——这个名字字段缺失是根因的根源。

### 1.4 第二个 bug：hash 判重口径错误
离线重放 159 组"同文件多次读"：
- hash 稳定仅 25 组，**不稳定 134 组（84%）**
- 样本：同一 `index.js` 有 15 个不同 hash，`collect.ps1` 33 个
- 原因：**offset/limit 不同 → 读到不同片段 → 完整 txt 的 hash 不同**
- 即使修好 bug1 让写入发生，`prev0.hash === h0` 也会因片段差异几乎永远为假

## 二、修复（两处）

### 修复1：用 toolCallId 精确关联 call
```js
// trail.push 时存 callId
s.trail.push({ kind:'call', ..., callId: String(event.data?.callId ?? ''), ... })

// 写入端按 toolCallId 精确查找，不再取"最后一个"
const _tcid = String((event.data?.message || {}).toolCallId || event.data?.callId || '')
const cCall = (_tcid && s.trail.find(x=>x.kind==='call' && x.callId===_tcid))
  || s.trail.filter(x=>x.kind==='call').pop() || {}
```
`callId` 确实在 `message.toolCallId`（离线验证 tool_result 的 message keys 含此字段）。

### 修复2：复合键 (basename|offset|limit)
```js
const _seg0 = String(a0.offset ?? '') + '|' + String(a0.limit ?? '')
const key0 = nb0 + '|' + _seg0
readFacts.set(key0, {...})
```
读取端 `tools/pre-execute` 的 dedup stub 同步改为复合键，且**带 offset>0 的分段读取直接放行**
（否则修好后反而会误拦合理的分段读）。

## 三、验证

| 验证项 | 结果 |
|---|---|
| `node --check` | PASS |
| 复合键单测：同片段两次→DUP，不同 offset→独立 key | PASS |
| 三副本同步 + template_sync 守卫 | PASS |
| 生产 health | 200，harness=5/llama=2 |
| **端到端 35B 会话** | **未能完成** |

### 端到端为何没完成
35B 在验证会话里反复把路径读错：
- `D:/publish/dsh-behavior-guard/...`（丢了 `Brain`）
- `D:/Brain/dsh-data/profiles/node_modules/...`（丢了 `desktop`）
- 相对路径 `config/critbank.json` 也找不到

这不是修复的问题——**恰恰印证了用户最初的直觉：35B 在路径参数上确实经常出错**。
但这使得"让模型连续读同一文件两次"的受控实验无法稳定复现。

### 端到端插桩还发现一个"设计阈值"而非 bug
短文件验证（probe_guard.txt，18 字节）两次读的内容完全相同，但 tool_result 包装后
只有 **160 字符 < readDedupMinChars(200)** → 不写入 readFacts。
这是设计阈值（避免为 trivially short 内容建缓存），不是 bug，但意味着
"小文件重复读"永远不会被守卫拦——1230 次重复读里的这部分的确救不了。

## 四、修复后的预期行为（代码层面可推导）
1. tool/result 到达 → 用 `message.toolCallId` 精确找到对应 call → `fp0` 正确 → `nb0` 非空 → 写入发生
2. 同文件同片段第二次读 → hash 相同 → `read_dup_detected` 触发
3. 跨 step 同片段重复读 → `read_dedup_stub` deny（带 digest 要点）
4. 不同 offset/limit → 不同 key → 不误拦

## 五、诚实边界
- 端到端未跑通，上述预期是代码推导 + 单测，**不是完整 E2E 证据**
- 修复可能引入新行为（守卫开始真正拦截）——需要后续在正常会话中观察误拦率
- 35B 的路径错误是独立问题，本次未处理（见 PARAM_OFFLOAD_ANALYSIS）
- 插桩 trace 已全部移除（FINALDBG/LASTDBG/TMPDbg/DEBUG_readfacts 残留 0）

## 六、产物
- `index.mjs`：两处根因修复 + static_prefetch（默认关）
- 备份：`index.mjs.bak-before-prefetch`
- 分析脚本：`verify_hash_stability.py`、`real_repeat_reads2.py`、`analyze_param_errors2.py`
- 生产未变默认行为：harness=5/llama=2/health 200

## 七、下一步建议
1. **在正常任务中观察守卫是否开始工作**（trace 中 `read_dup_detected` 是否出现）
2. 若出现误拦（模型需要分段读却被 deny），调 `offset` 放行逻辑
3. 独立处理 35B 的路径错误问题——这才是用户原始直觉指向的真问题
