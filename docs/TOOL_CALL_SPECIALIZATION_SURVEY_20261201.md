# 工具调用专用小模型 / 分类器 / 专用工具调研（2026-12-01 18:00）

> 用户："有没有专门处理工具调用和工具调用结果的超小模型或者分类器？或者专用工具？调研一下"
>
> 两路调研 + 本地实测。结论：**有，且分三类**——
> ① 专用小模型（TinyToolRouter / zlm 0.6B）做前置门控；
> ② 专用工具（Headroom / ALTK）做结果压缩与失败自愈；
> ③ 约束解码（Outlines）从源头消灭非法调用。
> 但**本机硬约束决定了可行排序**。

## 一、本机硬约束（本地实测，非调研）

| 约束 | 实测值 | 影响 |
|---|---|---|
| 显存 | **7718 / 8188 MiB**（余 470MiB）| 任何模型只能跑 CPU 或按需切换，不能与 35B 同时驻留 GPU |
| 本地已有 | `Qwen3-0.6B-Q8_0.gguf`（610MB）| 零下载，CPU 起 8 秒 |
| 通用 0.6B 实测 | prefill 20ms、decode **49.4 tok/s** | 速度够，但**默认 thinking 模式吃光 200 token 不出 content** |
| 结论 | 通用小模型 ≠ 可用工具决策器 | 必须专用微调版，或改 prompt 绕开 thinking |

## 二、三类方案盘点

### A 类：专用工具决策小模型（卸载"该不该调/调哪个"）

| 模型 | 大小 | 硬数据 | 判断 |
|---|---|---|---|
| **TinyToolRouter-0.6B** | GGUF Q4_K_M **397MB** | exact 92.21%、**no_tool F1 98.77%**、未见 schema 86.67%（231 例自评）| ⭐ 最适合前置门控——拒绝无关调用 |
| **zlm-v1-tool-decisions** | 0.6B Q8_0 | 工具集准确率 0.88、**调用验证器 1.0**、~100ms/请求、**防工具输出提示注入** | ⭐ 与我们今天的"注入防御"主题直接对口 |
| FunctionGemma | 270M | 需微调才可用（社区微调版 20 工具 22.3%→75.4%）| 零训练不可用，排除 |
| xLAM-2-8b | Q4_K_M 4.92GB | BFCL rank18/54.66、延迟 22.65s | 显存放不下，只能按需切换；cc-by-nc 仅研究 |
| Qwen3-0.6B(FC) | 已有 | BFCL 23.93 但 **irrelevance 95.6**、0.68s | 现成的，可做"拒绝调用"基线对照 |

**关键洞察（BFCL V4 硬数据）**：小模型在"拒绝无关调用"上反而强于大模型
（Qwen3-0.6B irrelevance 95.6）。这与我们今天的发现同构——
**专用小判断器 > 大模型兼顾判断**，正是"卸载不擅长"的实证。

### B 类：工具结果处理专用工具（卸载"回填 token / 失败循环"）

| 工具 | 硬数据 | 适配度 |
|---|---|---|
| **Headroom** | SRE 调试输出 **57%** 压缩、codebase 42%、重复 JSON/日志 >90%；**BFCL 97%@32% 压缩**（工具调用质量不掉）；压缩 0.21ms@10K token | ⭐⭐ 最值得接——可逆（retrieve 按需取回）|
| **ALTK** | Silent Error Review 软失败识别 → micro win rate 近翻倍 + loop 下降；JSON Processor +16% exact match | ⭐ 针对我们的"同参反复调用" |
| **Context Mode** | 99.4% 输出字节不进上下文、快照 ≤2KB；Node.js + MCP | 契合 Node harness，但 ELv2 许可证 |
| **RTK** | 命令输出减 60–90%、<25ms；Rust 单二进制 | shell 类工具直接受益；自定义工具需包一层 |
| lean-ctx | 宣称 60–99% | ⚠️ 二手审计称实际 token 反增 38–59%，需自测 |

**Anthropic 官方可抄的实践**（非工具但硬数据）：
- `response_format: concise|detailed` 枚举 → 206 tokens→72（1/3）
- Tool Search Tool 省 85% token、准确率 49%→74%
- Programmatic Tool Calling 43,588→27,297 tokens（37%）
- **代码执行编排**：让模型写一次代码编排 20 次工具调用，省 19 次推理往返——
  这是比压缩更根本的杠杆

### C 类：从源头消灭非法调用（约束解码）

| 工具 | 能力 | 判断 |
|---|---|---|
| **Outlines** | 生成时约束解码，结构必然合法（invariant 而非概率）；支持 llama.cpp | 最彻底，但需控制推理服务——我们是 router + 自编 b12244，改造成本高 |
| instructor / Guardrails | Pydantic 校验 + 自动重试 | Python 侧校验层，增量小 |
| 关键区分 | 约束解码保证**语法合法**，不保证**语义正确**（路径越界等仍需规则）| 与我们的 `classifyDanger` 互补 |

## 三、落地排序（按本机约束 + 收益/风险）

### P0：Headroom 库模式（零下载、纯本地、可逆）
- `pip install "headroom-ai"`（不用 `[ml]`，避开 PyTorch 冷启动）
- 在 tool-result 回填 35B 前调用 `compress()`；保留 `retrieve` 按需取回
- 预期：SRE/日志类 57–90% token 节省，BFCL 类不掉质量
- 风险：统计压缩可能丢长尾关键细节 → 必须启用 retrieve；新增工具改变选择分布需重测

### P1：TinyToolRouter-0.6B 前置门控（397MB，CPU）
- 加载为独立 llama-server（CPU，-ngl 0），只做"该不该调工具"二分类
- no_tool F1 98.77% → 减少 35B 的无效工具决策
- 风险：多一次 CPU 推理（~100-500ms），但比 35B 决策（秒级）便宜

### P2：ALTK 的 Silent Error Review（解决同参循环）
- 只启用规则式语法层 + 软失败识别，不用生成式 reflector
- 挂 post-tool hook，检测"HTTP 200 但 body 是 No results found"类软失败
- 与现有 `tool_failure_healer.mjs` 的失败码枚举互补（后者只认结构化错误码）

### P3：约束解码（Outlines）——观察，不急做
- 改造 llama.cpp 推理栈成本高；且只解决语法合法，不解决语义

## 四、与今天体系的关系

今天我们把 harness 的功能分为"引导模型擅长的"和"卸载模型不擅长的"。
这批工具正是**卸载层**的具体实现：
- 工具结果压缩 → 卸载"长上下文处理"（模型不擅长）
- 专用小模型门控 → 卸载"该不该调工具"（不该让 35B 兼顾判断）
- Silent Error Review → 卸载"软失败识别"（规则可判）
- 约束解码 → 卸载"语法合法性"（从源头消灭）

**这比今天试的锚点扩展有效得多**——锚点试图引导模型做判断（已证伪），
而工具类方案是把判断整个拿走。

## 五、诚实边界
- 所有工具数据来自云端模型/coding agent 场景，**无一针对本地 35B-A3B Q4 + 自研 Node harness**
- TinyToolRouter 的 92.21% 是 231 例自评，非独立基准
- Headroom 的 BFCL 97%@32% 是官方 benchmark，未在 dsh 工具集上验证
- 通用 0.6B 的 thinking 问题是我本机实测——专用微调版是否也有此问题未验证
- 本轮**未安装/接入任何工具**，纯调研 + 本地实测

## 六、产物
- 调研来源：BFCL V4 leaderboard、各 HF 模型卡、arXiv 论文（详见正文 URL）
- 本地实测：0.6B CPU 起停 + 延迟数据（临时实例已停）
- 生产未变：harness=5/llama=2/health 200
