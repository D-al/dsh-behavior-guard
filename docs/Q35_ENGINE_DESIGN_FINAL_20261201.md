# Qwen3.6-35B-A3B 专用引擎：源码级调研综合与最终方案（2026-12-01 08:20）

> 用户：从第一性原理重新设计引擎（引擎设计师视角），调研所有引擎（Strata/Betelgeuse/
> freetoken/magnitude/llama-modchip/vLLM/SGLang/TRT-LLM），给出含重写算子的详细方案。
> 4 路源码级调研 + 本机硬件实测 + 架构设计文档 `Q35_ENGINE_FIRST_PRINCIPLES_DESIGN_20261201.md`。

---

## 〇、本机硬件实测（决策依据）

| 项 | 实测值 | 来源 |
|---|---|---|
| CPU | i7-12650H，10物理核/16线程，L3 24MB，基频2.3GHz | WMI |
| RAM | 63.7GB（可用30.8GB，生产占21GB） | WMI |
| GPU | RTX 4060 Laptop **8GB(8188MiB)**，sm_89，SM 2370MHz，显存8501MHz | nvidia-smi |
| GPU 功耗 | **15.3W / 115W**（摸鱼） | nvidia-smi |
| 进程线程数 | llama-server **37 线程**（不是 `-t 8` 个） | Get-Process |
| 电源计划 | 卓越性能 | powercfg |
| DDR STREAM（沙箱） | 3.59 GB/s（**沙箱限速，不可信**） | numpy |
| 随机访问延迟 | 357.6ns（含TLB miss，沙箱） | numpy |
| **生产实测有效带宽** | **15.0 GB/s**（550MB/token ÷ 36.8ms） | A/B 反推，最可信 |
| **DDR 理论** | 38-45 GB/s（DDR4-3200 双通道） | 硬件规格 |

**结论：有效带宽只发挥 37%。瓶颈是延迟暴露，不是算力/带宽/线程数。**

---

## 一、4 路源码调研核心结论

### 1.1 项目识别（核实过，非编造）
| 用户给的名字 | 真实仓库 | 性质 |
|---|---|---|
| Strata | `Niko1221/Strata` | C++ 原生 CUDA，49.5k★ |
| betelgense | `Betelgeuse-AI/Betelgeuse` | llama.cpp fork + Inkling 引擎 |
| freetoken | `FlashML-org/FreeToken` | 边缘 MoE serving，arXiv 2608.16157 |
| magnitude | `magnitudedev/magnitude` | Rust autotune kernel（**源码不可抓，关联度低**） |
| llama-modchip | `synchopate/llama-modchip` | ggml CPU kernel patch 集 |

### 1.2 对我们有效的机制（按优先级）

| 机制 | 来源 | 实测收益 | 难度 | 我们的判断 |
|---|---|---|---|---|
| **① 跨层 router lookahead 预取** | Swiftlet + SGLang precopy + Betelgeuse Oracle | 端到端 +11%、exposed PCIe -47% | 中 | **最高优先级**，直接降 CPU matmul 量 |
| **② LRU + 扁平数组 victim 扫描** | Swiftlet | Qwen35@8G LRU **93.2% vs LFU 77.8%** | 低 | **立即做**，我们命中率仅23% |
| **③ 线程亲和/留1核** | llama-modchip + FreeToken | +25-31%（Zen5/DDR5） | 极低 | **本机实测 t7=26.34 vs t8=26.31，无效**；记忆绑核已证伪 |
| ④ 专家 bundled 重排（三矩阵连续） | Strata + moe-stream | moe-stream 1.52-1.61× | 中 | 有价值，但需 sidecar + 21GB 磁盘 |
| ⑤ Q8_K 激活缓存 + 行组映射复用 | llama-modchip | 组合 +77% prefill（非单独归因） | 中低 | 中高收益，改 ggml-cpu.c |
| ⑥ GDN 寄存器驻留 state + 多token共享 | vLLM fused_gdn_decode | 无吞吐数字 | 中高 | 30层特性，但需确认占比 |
| ⑦ 反量化 SIMD 融合（vpmaddwd） | llama-modchip | 86.5→55.8ms（Zen5） | 中 | **ALU仅7-10%，低优先级** |
| ⑧ GPU MoE GEMM/dequant kernel | vLLM/SGLang/TRT | — | 高 | **100%无效**（专家在CPU，不跑这些kernel） |

### 1.3 明确的反面结论（省得重试）
- **GPU 侧任何优化都无效**：vLLM/SGLang/TRT 的 fused MoE、Triton GEMM、grouped GEMM、Q4 dequant 融合——我们的专家在 CPU，这些 kernel 根本不执行。与已证伪的 #31802 fused KV dequant 同一类错误
- **AVX512/VNNI/BF16 全不可用**：i7-12650H 是 Alder Lake，Intel 禁用 AVX512
- **绑核/留核无效**：本机 t7/t8 无差异，历史绑核已证伪
- **全局游标缓存命中率仅 2.97%**（Strata 反面教训）
- **改 router bias 破坏 bit-exact**（Strata route_prior）——不采用

---

## 二、修正后的第一性原理架构

### 2.1 原架构的错误假设（已修正）
我在初版设计里写"8 个线程空闲，可组预取组"——**实测 llama-server 有 37 个线程**，`-t 8` 只是计算线程池大小。线程不是稀缺资源，**预取不应该靠"空闲线程"，而应该靠异步 I/O + 独立 stream**。

### 2.2 最终架构：三层专家流水线（HEP-v2）

```
┌────────────────────────────────────────────────────────────┐
│ 预测层：跨层 router lookahead（零训练）                       │
│  第 L 层 attention 后拿 x → 用 L+1 层 router 算 top-8        │
│  → 提前 1 层发起预取；预测错只影响性能，fallback 保证正确      │
└─────────────────────────┬──────────────────────────────────┘
                          │
┌─────────────────────────▼──────────────────────────────────┐
│ 缓存层：LRU 扁平数组 + 批原子保护                             │
│  keyToSlot 字典 + slotLastUse[]/slotFreq[] 扁平镜像           │
│  victim = min(freq, lastUse)；批内 protectedSlots 防自驱逐    │
│  prefill union demote：lastUse = tick - 2^40 保护decode热集   │
│  ⚠ 必须实测我们当前 ClassLRU 是否已等价于 Swiftlet LRU        │
└─────────────────────────┬──────────────────────────────────┘
                          │
┌─────────────────────────▼──────────────────────────────────┐
│ 搬运层：异步预取 + 窄 stream + 双缓冲                         │
│  pinned staging buffer + cudaMemcpyAsync + stream query 自旋 │
│  窄 grid（24 SM 机器取 ~12 blocks，SGLang 实测半SM开销最小）   │
│  当前层计算与下一层搬运重叠；MTP 4 token 取专家并集            │
└─────────────────────────┬──────────────────────────────────┘
                          │
┌─────────────────────────▼──────────────────────────────────┐
│ 算子层：保留 ggml AVX2 Q4_K kernel（已近最优，不重写）          │
│  仅加 ⑤ Q8_K 激活缓存 + MUL_MAT_ID 行组映射复用               │
│  GDN：评估 vLLM 寄存器驻留 state 方案（30层，优先级次）         │
└────────────────────────────────────────────────────────────┘
```

---

## 三、详细实施方案（分 Phase，每 Phase 有决策门）

### Phase 1：缓存算法改进 —— ❌ 已否决（2026-12-01 10:05，源码核对）

**源码核对结果**：llama.cpp v1.1.0 的 ClassLRU（`llama-moe-cache.cpp:22-178`）已经是
Swiftlet 方案的**加强版**，不是 LFU：
- 8 个频率类 + CRF（半衰期128 token，跨驱逐保留）
- `victim()` = max(age/2^class) = 最久未用 + 低频（Swiftlet 是 min(freq,lastUse)）
- `plan()` 第133行注释明确"当前 plan 选中的专家不能被驱逐"= Swiftlet 的 protectedSlots
- `last_use[]`/`clock[]` 已是扁平数组

Swiftlet 的 93.2% vs 77.8% 是 **LRU vs LFU** 对比；我们已是 LRU+频率。照搬会退化。
**决策门未进入即终止，不浪费一周。** 教训：调研结论必须核对本机源码版本。

#### （原计划，保留作决策记录）
**目标**：命中率 23% → 提升（Swiftlet 实证 LRU 比 LFU +15.4pp）
1. 读 `src/llama-moe-cache.cpp:22,790` 当前 ClassLRU 实现
2. 加 `slotLastUse[]` 扁平数组 + 每 token tick
3. 改 victim 选择为 min(lastUse)（先纯 LRU，不加 freq）
4. 加 `prefetchIssued/prefetchUsed` trace 计数器
**决策门**：命中率提升 <5pp → 停止，恢复 ClassLRU

### Phase 2：跨层 router lookahead —— ❌ 核心假设被本机数据否决（2026-12-01 10:10）

**我之前把两个概念搞混了**：
- moe-stream/Betelgeuse 报的 84% 命中是 **跨 token 同层** 预测（用 L 层 stale router 预测下一个 token 在 L 层选谁）
- 我设计的是 **跨层 同 token**（用 L 层 router 预测同一 token 在 L+1 层选谁）——**这是不同的问题**

**本机 trace 实测**（`moe_trace.bin`，12856 条记录）：
| 预测方式 | 专家集重合度 |
|---|---:|
| 跨层（同 token L→L+1，n=4368） | **3.0%** ← 完全不可预测 |
| 连续 token 同层 layer0 | 10.7% |
| 连续 token 同层 layer10 | 38.1% |
| 连续 token 同层 layer20 | 57.7% |
| 连续 token 同层 layer30 | 46.4% |

跨层只有 3%——**用当前层预测下一层等于随机猜**，P2 原设计投入数百行代码毫无意义。

**唯一残存可能**：跨 token 同层（深层 46-58%）+ MTP draft 一次验证多 token →
在 MTP 验证批里预取同一层多个 token 的专家并集。但这要求改 MTP 验证路径，
且我们已实测 nmax3 有 near-tie 分叉（TIRA_REPO_REVIEW）——**风险高、收益未证**。

**决策**：P2 否决。不投入数百行改动去实现一个 3% 命中率的预测器。
教训：外部论文的"84% 预测精度"必须核对**预测的是哪个维度**，不能想当然套用。

#### （原计划，保留作决策记录）
1. 在第 L 层 attention 输出 x 后，用 L+1 层 router 权重算 top-8
2. 异步填充 cache；`cudaMemcpyAsync` + pinned staging + stream query 自旋
**决策门**：decode 提升 <10% 或显存增长 >100MiB → 回滚

### Phase 3：专家 bundled 布局（中风险，2周）
**目标**：减少 IO seek（moe-stream 1.52-1.61×）
1. 离线工具：每层 256 专家重排 gate/up/down 为连续 blob（Strata `expert_blob()`）
2. 加载器 hook：优先读 sidecar，fallback 原 GGUF
3. bit-exact 验证（1000 token hash 对比）
**决策门**：无 ≥10% 收益 → 停止（省 21GB 磁盘）

### Phase 4：Q8_K 激活缓存 + 行组复用（中低风险，1周）
**目标**：减少重复量化/索引构造（llama-modchip 组合 +77% prefill）
1. 在 `ggml-cpu.c` 加 thread-local 8-slot Q8_K 激活缓存
2. 跨 `up_exps`/`gate_exps` 复用 MUL_MAT_ID 行组映射
**决策门**：decode 提升 <5% → 回滚

### Phase 5：GDN kernel 优化（高风险，可选）
**目标**：30 层 recurrent state 更新加速
1. 评估 vLLM `fused_gdn_decode_kernel.cu` 的寄存器驻留 state tile + cp.async 双缓冲
2. sm_89 支持 cp.async，不支持 SplitV cluster（源码 `major<9 return 1`）
3. 先 profile 确认 GDN 占 decode 时间比例 >10% 才做
**决策门**：占比 <10% → 不做

---

## 四、收益预估（诚实版）

| Phase | 单独收益 | 叠加后 decode | 可信度 |
|---|---|---|---|
| 基线 | — | 27.2 t/s | 实测 |
| P1 缓存LRU | +5-15% | 28.6-31.3 | 中（Swiftlet 实证+我们命中率23%低基） |
| P2 预取重叠 | +10-25% | 31.5-39.1 | 中（Betelgeuse +11%实证） |
| P3 bundled | +10-20% | 34.6-46.9 | 中（moe-stream 实证） |
| P4 激活缓存 | +5-10% | 36.3-51.6 | 低（组合收益非单独归因） |
| P5 GDN | ? | ? | 未知（需先profile） |
| **现实预期** | | **35-45 t/s** | 理论上限 70-80，实际打折 |

**正交叠加**：若后续换混合精度 GGUF（减字节25%），理论再 ×1.33 → 47-60 t/s。

---

## 五、诚实边界
- 4 路调研数据来自**其他硬件**（Zen5/A10G/3090/M4/5070Ti），本机 i7-12650H+4060Laptop 需实测
- Swiftlet 是 Metal/Swift，代码不能搬，只借算法思想
- Betelgeuse Oracle 需训练模型专属预测器（AVX-VNNI，本机不支持）——**跨层 router lookahead 是其零训练替代**
- Phase 2 的 pinned buffer 会增加 RAM 占用（当前可用 30.8GB，够）
- 所有收益是外推，每个 Phase 都有决策门，不达标就停
- 沙箱 DDR 带宽测量被限速（3.59GB/s 不可信），以生产反推的 15GB/s 为准

---

## 六、与已有文档的关系
- `Q35_ENGINE_FIRST_PRINCIPLES_DESIGN_20261201.md`：初版架构（含"8线程空闲"错误假设，本文已修正）
- `ENGINE_REWRITE_EVAL_20261130.md`：阶段0-3 引擎调优全证伪
- `GGUF_QUANT_DECISION_20261201.md`：换权重的路线（正交，可叠加）
- `TIRA_REPO_REVIEW_20261201.md`：数值门禁方法论
