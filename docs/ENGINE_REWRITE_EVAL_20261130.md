# 推理引擎深度优化/重写可行性评估（2026-11-30 23:15 草稿）

> 用户诉求：调研社区+论文，深度优化甚至重写推理引擎，用最快语言提速、用最好语言提质量，
> 不介意建设期时间、不介意通用性变窄（Qwen3.6-35B-A3B 是本机能跑的最好模型）。
> 本文综合 5 路调研 + 本机多轮错误归纳。状态：调研中，持续补充。

## 〇、一句话结论（待调研最终确认）

**"用最快语言重写引擎"在本机大概率是伪命题——瓶颈不是语言，是 PCIe 带宽与 8G 显存墙。
真正的杠杆在：① 换卸载策略让热专家常驻显存 ② 用 harness/状态机层解决今天暴露的质量问题
（这些错误 0% 是引擎层能修的）。**

## 一、本机硬约束（不可绕开）

| 约束 | 数值 | 含义 |
|---|---|---|
| 显存 | 8188 MiB，已用 7758，余 **430 MiB** | 21.28GiB 模型 **必然 CPU+GPU 混合卸载** |
| 显存带宽 | ~256 GB/s（128-bit GDDR6） | 非专家权重 2.27GB 每 token 过一遍 → 理论 ~113 t/s |
| PCIe | 4.0 x8 ≈ 16 GB/s（待核实） | 专家权重从内存搬到 GPU 的主通道 |
| 内存带宽 | DDR4-3200 双通道 ~51 GB/s | 专家驻留内存时的读取上限 |
| 实测 decode | 27.2 t/s | 有效带宽仅 53 GB/s ≈ 显存峰值 21% |
| 实测 prefill | 800 t/s | 算力/带宽混合 |

### 关键计算
- 激活权重/token ≈ 1.95 GB（3B 激活 × 4.5bit）
- 纯显存带宽理论上限 = 256/1.95 ≈ **131 t/s**
- 实测 27.2 → 利用率 21%
- **但**：21.28GiB 装不进 8G 显存 → 专家在内存 → 每 token 需 PCIe 搬运 top8 专家
  - PCIe 16 GB/s 下，每 token 搬 0.5GB 专家 ≈ 31ms → **上限约 32 t/s**
  - **这与实测 27.2 t/s 高度吻合 → 瓶颈几乎确定是 PCIe/卸载，不是语言**

## 二、已证伪方向（别重试）
- `moe-cache-cpu-share=1`：decode +37% 但端到端慢 2.4×（增量 prefill 慢 4-5×）
- KV q8_0：显存不够
- ngram 投机
- 电源计划 / 线程数暴力调 / 大页 / reasoning-budget 硬切 / 思考硬切 / 改写历史思维链
- 换语言（待调研最终确认，理论分析已强烈指向无效）

## 三、多轮会话错误 → 归属分类（关键）

### 引擎层能解决的（预计 0-1 类）
- 尚无明确属于"token 生成引擎"本身的错误。今天所有 Verifier/循环 bug 都在 harness 状态机层。

### harness/提示层才能解决的（今天 + 历史）
1. 成功态循环（91% 调用成功 → 失败驱动守卫全休眠）
2. "继续"覆盖目标（intent_drift 文案反效果）
3. verified 污染（FEP converged → verified:true）
4. Verifier 假 PASS（err 优先/多 tag/路径基准）
5. 自检无效（12.7%→11.8%）
6. 中文思维链锚点（自述句有效、祈使句失效）
7. 不能依赖模型元认知（规则驱动）
8. 文档宣称≠代码生效 / 三副本不同步 / trace 假数据污染

**结论**：这 8 类全是**决策逻辑/状态机/提示工程**问题，换推理引擎 0% 帮助。

## 四、两种"语言"的正确分工（待调研确认）

- **速度层**：llama.cpp 已是 C++/CUDA 顶层实现，瓶颈在 PCIe/卸载策略，不在语言。
  真要提速应改**卸载策略/缓存调度**（C++ patch），不是换语言。
- **质量层**：harness 现在是 Node.js mjs（决策）+ Python（工具）。今天 bug 全是状态机设计问题，
  不是 Node.js 表达力不够。**换语言不会自动修复逻辑漏洞**，但 Rust 的类型系统能防某些状态错误（代价大）。

## 五、论文调研结论（2026-11-30，已实证检索）

### 瓶颈定位修正：主要是 CPU 内存带宽，不是 PCIe/显存带宽
- RTX 4060 Laptop 8G = 256 GB/s；i7-12650H DDR4-3200 双通道 = 51.2 GB/s（有效 ~40-45）
- Q4_K_XL ≈ 4.86 bit/param → 激活 3B ≈ 1.82 GB/token
- 显存余量 457MiB ⇒ 约 **27/41 层在 CPU**；CPU 侧 per-token 读 ≈ 1.82×27/41 ≈ **1.20 GB**
- CPU 带宽理论顶 = 51.2/1.20 ≈ **42 t/s**；按有效 40 GB/s ≈ **33 t/s**
- **实测 27.2 t/s 已达有效带宽 82% → 换语言/引擎 0 收益**（arXiv:2512.01644 / 2510.02675 HALO：batch1 decode 90% 时间花在 DRAM）
- 若全层驻留 GPU 理论 140 t/s，但装不下

### 唯一有论文支撑能突破硬顶的路径
1. **量化降字节数**：Q3_K_M/IQ3_XXS 预计 decode +20-40%，代价 perplexity 上升（零工程量可测）
2. **MoEpic 专家垂直切分**（arXiv:2509.08342）：只缓存 top 段，延迟降 37.5-65.7%，同延迟显存省 37-50%
3. **Pre-Attention Expert Prediction**（arXiv:2511.10676）：Qwen3-30B 预测精度 94.7%；本机 31 层 DeltaNet 提供更长预测窗口
4. **DeltaNet 状态其实可能可压**：论文 2602.02195 发现高秩头冗余、零训练剪枝减 38.9% cache 精度基本不变；2603.05931 实测 GDN 状态应约 2MB/层×31=62MB，与我们记录的 377MiB 差 6×——**差额可能是 conv state/scratch 缓冲，值得 profile 拆分**（中等工程量）
5. **GDN 4bit 误差不累积**（arXiv:2609.04098）：注入 1% 状态误差数百 token 内被 delta rule 擦除 → 状态降 FP16/FP8 风险低

### 明确不适用本机
- EAGLE3/Scylla（需训练+GPU余量）、chunked prefill（batch=1）、NSA/MoBA/MLA（需重训）、NVFP4/FP4 量化（Ada 无 FP4 Tensor Core）、KV q8_0（显存不够，已证伪）

### 语言选型实证（决定性）
| 方案 | 实测 | 来源 |
|---|---|---|
| Rust candle（同GGUF同线程） | 227 t/s vs llama.cpp 250 → **慢10%** | github.com/togatoga/karukan/pull/107 |
| Rust mistral.rs（M3 Max） | decode 71.44 vs llama.cpp 76.87 → 慢 | HF blog EricB/mistralrs-v0-5-0 |
| **反例 Frink** | M2 Pro Metal 快，但 RTX3090 CUDA prefill **慢25-43×** | 同语言结论相反→语言非变量 |
| Triton kernel 融合（同款4060 Laptop） | 52.55→70.14 t/s (**+33%**)，launch 660→429 | github.com/Shashwatpandey4/fast_llm |
| MoE cache 4GiB + share 0.95 | decode 21.5→37.0 t/s (**+77%**) | strata-vs-llama-load/llama-optimized.md |
| **ik_llama.cpp（本机已测）** | 24.1 vs llama.cpp 27.3 t/s；prefill 513 vs 950 | 项目已证伪 |

**判定：语言贡献 <10%，kernel/调度/缓存贡献 30%-200%。**

⚠ **冲突待处理**：外部数据说 moe-cache-cpu-share 0.95 有 +77%，
但本机已证伪 share=1 端到端慢 2.4×（增量 prefill 慢 4-5×）。
差异可能来自：外部测试 cache 4GiB（拐点）vs 本机 1350MiB；share 0.95 vs 1.0。
**方案必须把它列为受控 A/B 实验，而非直接采用。**

### 本机错误归纳（决定性）
- 24 项 harness 错误根因分布：**状态机 9（38%）/ 配置口径 7（29%）/ 正则判据 3 / 架构 3 / 时序 2**
- **重写引擎对这 24 项解决率 = 0%**
- 最高杠杆：状态机与验证契约单一真相源（覆盖 9/24 且直击 HARD_STOP 主链）
- 已证伪清单 18 条（含 ik_llama、0.6B 侧车、递归自进化等）

### 质量侧调研
- 今天做的三件事（进度账本/成功态熔断/意图锁）正是社区推荐方向 → 方向已被验证
- 新增高价值点：**工具面动态检索**——RAG-MCP 13.62→43.13%；Anthropic advanced tool use 77K→8.7K token、Opus4 49→74、示例 72→90%
- 外部验证替代自检（Self-Correction Bench 盲点 64.5%）；触发式 TTS 而非全程
- 温度 0.7 保持；纯自检/"多想久点"不优先

### 社区引擎生态（决定性）
- **b12244 = commit d5bbcd1，早于 v1.0(b12359, 11-13)/v1.1.0(11-26)**——我们缺 token-aware parsing、GDN replay、slot 调度重构
- **v1.1.0 已合并 #29307 token-aware parsing**：Qwen 用 special token 解析，64k 每 token 1014µs→1.1µs；**可撤本地 autoparser 2 行补丁**
- **#31802（未合并）量化 KV fused dequant**：官方 Qwen3.6-35B-A3B 32k decode **+20.5%(spec-off)/+6%(MTP)**，省 480MiB；RTX 2000 Ada 同为 sm_89——**最值得自编译的实验**
- **#29949 GPU-resident LRU（未合并）**：7900XTX 9.7→37.2 t/s，但 Windows pinned memory 风险高，不建议生产
- MoE cache tune：官方脚本扫 `--moe-cache-mib` / `--moe-cache-cpu-share`，cache 512/1024/1536/2048，share 0/0.5/0.8/0.95
- **竞品全部不适用**：ik_llama 本机已证伪(24.1<27.3)；vLLM CPU-offload 可低至 3 t/s；SGLang 需 23-70GB 权重；TRT-LLM 格式不匹配；Ollama 粒度粗

## 六、最终分阶段方案（按 ROI 排序）

### 阶段 0：零成本纠正（1 天，无风险）
1. **保留温度 0.7、保留 MTP nmax5、保留 CTX_CHECKPOINTS=2**——已有最优，别动
2. 关闭 CUDA Graph（`GGML_CUDA_GRAPH_OPT=0`）——多轮 GDN 重录图会暴跌 10-13 t/s
3. 路由 `--models-max 1`、`memory-margin 512~1024`——显存余量仅 430MiB
4. 质量层保持 Node.js+Python，用 llama.cpp 原生 GBNF 替代 Outlines（避免跨语言税）

### 阶段 1：升级 + 官方能力替换（2-3 天，低风险，预期 decode +3~20%）
1. **编译 v1.1.0**（b12359+）；用官方 token-aware parsing **撤掉本地 autoparser 补丁**（每次升级重打的坑消失）
2. 重打 autoparser 补丁仅作备份对照——v1.1.0 若无该 bug 则彻底移除
3. 验证 GDN replay 对 31 层 DeltaNet 的实际收益；slot 调度重构对 router 的影响
4. **A/B 判据**：≥3 seeds、warmup 2-3 次、5 次取中位；端到端 P4/P5 而非单点 decode

### 阶段 2：受控 MoE cache 扫参（2-3 天，中风险，预期 0~20%）
⚠ **本机已证伪 share=1 端到端慢 2.4×**——外部 +77% 数据来自 cache 4GiB，本机只有 1350MiB。
1. 用官方 `scripts/moe-cache-tune.py` 扫 cache 512/1024/1536/2048 MiB × share 0/0.5/0.8/0.95
2. **必须先释放显存**：降 ctx 到 32K 或换 IQ4_XS(~17GB) 才有空间给 4GiB cache
3. **判据必须是端到端**（P4/P5），不是单点 decode——这是踩过的坑
4. 若 share>0 端到端仍慢，接受现状，不硬上

### 阶段 3：自编译 #31802 补丁（3-5 天，中风险，预期 decode +5~10% + 省 480MiB）
1. 该 PR 是 KV fused dequant in CUDA MMA FA，官方同架构(sm_89)数据 +20.5% spec-off
2. 本机已用 MTP，预期 +6% 左右，但**省下的 480MiB 可用于阶段 2 的 MoE cache**——组合收益可能 >15%
3. 需回归测试：token-aware parsing + MTP + router 全链路

### 阶段 4：DeltaNet 状态 profile（2-3 天，中工程量，潜在回收数百 MB）
1. 论文算 GDN 状态应约 2MB/层×31=62MB，我们记录 377MiB——**差 6×，怀疑是 conv state/scratch**
2. profile 拆分状态构成；若 scrap 可回收，多放 1-2 层或扩大 MoE cache
3. 论文 2602.02195：高秩头冗余、零训练剪枝减 38.9% cache 精度基本不变

### 阶段 5：质量层（与引擎并行，最高 ROI，持续）
**这部分不依赖任何引擎改动，且直击 24 项错误中 67% 的根因**
1. **已完成**（今天）：会话级熔断、意图锁、Verifier 三态、criticDetail、FEP 解耦、反馈路径
2. **工具面动态检索**（社区强证据：RAG-MCP 13.62→43.13%、Anthropic 77K→8.7K token）：
   保留 3-5 热工具常驻，其余按需曝光——直接缓解 28 工具面风险
3. **验证契约单一真相源**：所有 flag（verifyRan/verifierPassedFlag/fepVerified/stateReadbackOk）
   收敛到一个 `verificationState` 枚举，杜绝今天的 verified 污染类 bug
4. **进度账本强化**：产物 diff/hash + 工具覆盖度替代 converged（今天 FEP 污染的根治）
5. **触发式 TTS**：只在可验证点做 best-of-N，不做全程（Self-Correction Bench 盲点 64.5%）
6. 建立**端到端错误率 A/B 机制**（≥3 seeds、Holm 校正），替代"trace 命中/代码 grep"验收

### 明确不做（已证伪或原理不适用）
- ❌ 换 Rust/Mojo/Go 重写引擎（<10% 收益）
- ❌ ik_llama.cpp（本机 A/B 更慢）
- ❌ vLLM/SGLang/TRT-LLM/Ollama（显存门槛/格式不匹配/CPU-offload 更慢）
- ❌ EAGLE3 训练、chunked prefill(batch=1)、NSA/MoBA/MLA(需重训)、FP4(Ada 无 Tensor Core)
- ❌ moe-cache-cpu-share=1 直接上（已证伪端到端慢 2.4×，必须先扩 cache 再扫参）

## 九、SSD/NVMe 卸载评估（2026-12-01 补充）

### 本机实测硬约束
- **E 盘实为 KIOXIA KBG40ZNS512G 492GB**（不是记忆里的 1.9T），PCIe3.0 x4 入门盘
- 实测顺序读 **2450 MB/s** / 写 **1106 MB/s**；DDR4-3200 有效 **38-45 GB/s** → **SSD 慢 16 倍**
- 专家权重访问模式是 1.72MB 随机块——SSD 随机读更慢

### 三路调研一致结论：**不能带来质的飞跃，不实施**
1. **llama.cpp 上游无 KV→NVMe 路径**：`--cache-ram` 严格 RAM-only；NVMe 相关 PR
   #31469/#30772/#33235 全部关闭未合入；Hypura 仅 macOS/Metal；kvmem 是独立 fork
2. **LMCache/FlexGen/vLLM KV connector 都挂 vLLM 生态**，llama.cpp 不实现该协议；
   且实测单机单用户 SSD 反而更慢（LMCache 4K in/1K out：GPU 0.52s / CPU 0.55s / SSD 0.68s）
3. **1M 上下文 KV 仅约 8.1GiB**（当前 96K 是 780MiB）——**64G DDR4 装得下**，
   容量瓶颈是 430MiB 显存余量，不是 SSD。正确第二层是 CPU DRAM
4. **逐 token decode 绝不能走 SSD**：1M ctx 每 token 读 8GiB KV，DRAM ~0.2s/token（5t/s），
   NVMe ~1.3s/token（<1t/s）
5. **Windows 无 GPUDirect Storage**（仅 Linux/Quadro/数据中心卡），NVMe→GPU 必经 CPU bounce buffer
6. **WDDM 换页悬崖**：工作集超物理显存 → 1013x 降速（记忆里的"余量186必卡1-2t/s"正是此坑）

### SSD 唯一有价值的场景（本机不适用）
- 冷启动恢复超长前缀（8GiB/2.45GB/s≈3.3s vs 1M prefill 1000s+）
- 跨会话长期缓存 / 高并发排队隐藏 SSD 延迟（vLLM 2×H100 并发>128 才 >2x 重算）
- 本机是单会话 batch=1，无并发可隐藏延迟

### 可试的"邻近方案"（非 NVMe）
- `--cache-ram -1`：用 64G DDR4 做 KV prompt cache（当前 `--cache-ram 0` 关闭）
  ——对重复上下文场景零成本有效，这是唯一值得试的
- `--load-mode dio` + 模型放 E 盘：DirectIO 绕 page cache 省 RAM（权重层，非 KV）

## 七、诚实边界
- 所有性能数字来自论文/社区实测，**本机未验证的都标注为"预期"**；必须 A/B 后采信
- 阶段 1-4 的收益估计有不确定性，尤其 MoE cache 在 8G 卡上可能与社区 24G 卡结论相反
- 质量层收益估计来自社区数据 + 本地单次观察，需端到端 A/B 确认
- 本轮只调研+写方案，未改任何引擎代码/配置
