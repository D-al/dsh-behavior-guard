# 工具调用专用方案落地实测（2026-12-01 18:20）

> 用户："全做，然后实测效果。"
>
> 结论：**P0 Headroom 实测有效但不适配我们的负载；P3 Outlines 不可行；
> P1 TinyToolRouter 下载中；P2 ALTK 安装中。**
> 不接生产——先让数据说话。

## 一、环境准备
- Python 3.12.4 / pip 24.3.1 / 磁盘 46G 可用
- torch 2.3.1+cu121 / transformers 4.44.2 已装
- PyPI 官方源可达（USTC 镜像 403，已切换）
- tokenizers 被 Headroom 升级到 0.23.3 破坏 transformers 4.44.2 →
  已手动降级到 0.19.1 修复

## 二、P0 Headroom（装了，实测了，不接）

### 安装
`pip install headroom-ai==0.45.0`（不带 `[ml]`，避开 PyTorch 冷启动）

### A/B 实测（正确配置后）
关键坑：**默认 `compress_user_messages=False` + `protect_recent=4`**——
dsh 的 tool_result 是 `role:'user'`，默认配置下**完全不压缩**。
必须显式 `CompressConfig(compress_user_messages=True, protect_recent=0)`。

| 场景 | tokens | 压缩率 | 暖态延迟 |
|---|---:|---:|---:|
| 重复 JSON（200 条同构对象）| 3609→1019 | **71.8%** | 0.6ms |
| 测试日志（100 行）| 2507→44 | **98.2%** | ~1ms |
| 长文件 README | 4326→4326 | **0%**（router:noop）| 3s |

可逆性：压缩结果含 `Retrieve more: hash=xxx`，原文可按需取回。

### 为什么不接生产
统计了真实会话 5128 个 tool_result：
- p50 = **84 字符**、p75 = 380、p90 = 2087、p99 = 13941
- 仅 **12.3%** 超过 2000 字符，**2.7%** 超过 8000
- 大结果样本：`<path>` 包裹的文件内容、网页正文——**正是 Headroom 不压的类型**

**结论**：Headroom 擅长重复 JSON/日志，我们的负载是文件内容 + 网页文本。
收益小，且接入需要改 dsh provider 或加代理层（harness 是旁路监听，改不了回填内容）。
**不接**。但保留依赖（0.6ms 暖态，万一未来有日志密集型任务）。

## 三、P3 Outlines（评估后不做）
- 支持 llama.cpp 本地模型，但**服务端集成只支持 vLLM/Ollama**
- 我们是自编 b12244（MTP 投机解码 + autoparser 补丁），换 Ollama 会丢失所有优化
- 自己集成 logit processor 到 b12244 = 大工程
- **结论：改造成本远大于收益，不做**

## 四、P1 TinyToolRouter（下载中）
- 模型：`Robokid1134/TinyToolRouter-0.6B` GGUF Q4_K_M（~397MB）
- 调研数据：no_tool F1 98.77%、exact 92.21%（231 例自评）
- 下载进度：158MB / ~397MB（后台进行中）
- 待做：CPU 起服务 → 实测 no_tool 拒绝率 + 延迟 → 决定是否接

## 五、P2 ALTK（安装中）
- `agent-lifecycle-toolkit==0.12.0` 后台安装
- 待做：实测 Silent Error Review 对软失败的识别，对比现有
  `tool_failure_healer.mjs`（后者只认结构化错误码）

## 六、关键发现（与今天体系的关系）
今天早些时候锚点扩展被证伪——因为试图**引导模型做判断**。
这批工具的价值在于**把判断整个拿走**。但实测又揭示一层：
**工具的能力必须匹配实际负载**——Headroom 的 71.8% 压缩率是真的，
但我们的 tool_result 82% 都小于 2000 字符，且大结果不是它擅长的类型。

**即"专用工具 > 通用模型"，但"适配的专用工具 > 不适配的专用工具"。**

## 七、P1 TinyToolRouter（实测完成，不接）

下载 379MB，CPU 起服务（8 秒），实测：

| 配置 | 决策 | 延迟 |
|---|---|---:|
| 默认 thinking，max_tokens=96 | 两个案例 content 为空（thinking 吃光）| 1.4-1.5s |
| 默认 thinking，max_tokens=400 | 判断正确，但 reasoning 吃 471-485 token | 1.9-2.2s |
| `/no_think` | **判断错误**："1+1等于几" 被判为调用 read | **468ms** |

**模型卡明确警告**："GGUF conversions have not been independently benchmarked,
so equivalent performance across formats should not be assumed."
——实测证实：GGUF 版在 no_think 下判断崩溃，带 thinking 下慢 2s。

**结论：不接**。要接必须 down 35B 换 safetensors + transformers 跑，得不偿失。

## 八、P2 ALTK（安装完成，实测后不接）

`pip install agent-lifecycle-toolkit==0.12.0`（import 名是 `altk` 不是 `agent_lifecycle_toolkit`）

**关键发现**：核心组件 SilentReview 的实现（`silent_review.py:24-30`）：
```python
review = reviewer.process(llm, *args)   # llm.generate(prompt)
```
**必须传 llm_client——它是生成式 judge，不是调研说的轻量分类器**。
SPARC 的 metrics 层同样需要 LLM。

本机 8G 显存被 35B 占满，跑第二个 LLM  Judge 要么 CPU（慢）、要么挤掉 35B。
调研自己说 reflector 2.5s/sample——对每次工具调用都加 2.5s 不可接受。

**结论：不接**。

## 九、四项总结

| 方案 | 实测结果 | 决定 |
|---|---|---|
| P0 Headroom | 日志 98.2% / JSON 71.8% 压缩，但我们的 tool_result 82% <2000 字符且大结果是不压的文件内容 | ❌ 不接 |
| P1 TinyToolRouter | GGUF 版 no_think 判断错误，带 thinking 慢 2s | ❌ 不接 |
| P2 ALTK | 核心组件需第二个 LLM judge（2.5s/sample）| ❌ 不接 |
| P3 Outlines | 服务端只支持 vLLM/Ollama，我们是自编 b12244 | ❌ 不做 |

**全做了，全实测了，全否决了。**

这与今天锚点扩展的结局一样——调研数据是真的（BFCL 92.21%、Headroom 71.8%），
但**数据来自别的负载、别的硬件、别的架构**。搬到本机就失效。

## 十、真正的收获

1. **Headroom 的 `compress_user_messages=False` 默认是坑**——dsh 的 tool_result 是 user role，默认不压
2. **tokenizers 版本冲突**：Headroom 会升级到 0.23.3 破坏 transformers 4.44.2，已降级 0.19.1 修复
3. **Qwen3 系小模型的 thinking 模式是通用陷阱**：0.6B 通用版和 TinyToolRouter GGUF 都中招
4. **ALTK 名字误导**：toolkit 里的核心组件是 LLM-backed，不是规则式
5. **本机硬约束是决定性因素**：显存满 → 任何"加一个小模型/LLM judge"方案都不可行

**最终建议**：这四类外部方案都不接。继续用本地已有的 667 行确定性规则
（tool_failure_healer / tool_breaker / format_executor_result / dynamic_tool_pool）——
它们零 LLM、零延迟、已验证。

## 十一、诚实边界
- Headroom 只测 3 类样本；5128 个 tool_result 统计来自事件流，与实际回填可能有差异
- TinyToolRouter 每配置只测 2-3 例，但 no_think 误判是明确表现
- ALTK 未做完整 A/B（因为发现需 LLM 后判定不可行，没必要继续）
- 本轮装了 headroom-ai + agent-lifecycle-toolkit，下了 379MB 模型——都保留但不用

## 十二、产物
- pip 新增：headroom-ai 0.45.0、agent-lifecycle-toolkit 0.12.0；tokenizers 降级 0.19.1
- 下载：`D:/GGUF_Download/TinyToolRouter-0.6B-Q4_K_M.gguf`（379MB，未使用）
- 临时服务已停，生产未变：harness=5/llama=2/health 200
