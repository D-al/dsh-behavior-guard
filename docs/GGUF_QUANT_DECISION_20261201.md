# 混合精度 GGUF 深度调研与决策（2026-12-01 07:30）

> 用户要求："充分调研这种混合精度GGUF的质量和我们现在用的这个有什么优劣；
> 不止调研这一个，如是否有更好的方案。"
> 4 路并行调研（质量证据 / 方案全景 / agent实证 / 综合）。
> 状态：调研中，持续补充。

## 〇、背景与动机
前面 8 轮实测已否掉所有引擎侧路径（SSD卸载 / cache-ram / KV→CPU / fused dequant /
cache扫参 / DeltaNet状态）。**换 GGUF 是第一个直接减少"每 token 读 550MB 专家字节"这个根因的方向。**

当前：`Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf`（21.28GiB，GGUF v3，753 KV），decode 27.2 t/s。

## 一、agent 场景量化影响（已返回，证据强）

### 关键发现1：Qwen3.6-35B-A3B 对量化相对鲁棒
- **τ²-bench INT4**（arXiv 2607.27275，A100+vLLM，temp0，456 simulations/格）：
  - 35B-A3B INT4：telecom 98.2→96.3、retail 59.9→60.4，**均不显著**
  - 对比 Gemma-4-31B dense：工具名幻觉 **19.51%→38.26%**（2.5×事件数）
  - 但错误预算 K=10 掩盖差异，降到 K=2 时 BF16-INT4 gap **1.3→16.7pt**
- **BFCL 同 harness 对比**（OpenCSG ManiacLabs，llama.cpp mainline --jinja，temp0）：
  - bf16 0.6777 / **UD-Q4_K_XL 0.6696** / Maniac 2bit 0.6338 / UD-Q2_K_XL 0.6000
  - irrelevance（拒调）：0.904 / **0.896** / 0.746 / 0.708 → 2bit 明显伤拒调
  - τ²：Q4 0.651 vs 2bit 0.686（单试噪声）；SWE-bench first100 Q4 0.30 vs 2bit 0.39

### 关键发现2："是否调用工具"比"调哪个"脆弱
- arXiv 2608.06564 Appendix A.5 Table 3（Qwen3-4B，BFCL v4）：
  - multi_turn：q8_0 25.5% / q4_k_m 24.5% / **iq3_xxs 15.0%** / iq2_m 7.5%
  - q4→iq3 **-10pt**，q4→iq2 **-17pt**
- 同论文 Table 1（3-bit 16模型）：whether-to-call flip RTN 47% / GPTQ 21% / GGUF iq3_xxs 10%；
  which-tool flip 11% / 4% / 2% / 0%

### 关键发现3：长链退化存在崩点，不是线性
- arXiv 2611.26157 NariQ（Qwen3.8-27B，DeepSWE 113题，~150 tool calls，中位92K ctx）：
  - UD-IQ4_XS = BF16 的 90%；UD-Q3_K_XL 93%；**GSQ-RCO IQ3_XXS(3bpw) 仅 63%**；
    UD-Q2_K_XL 72%；EXL3 2.2bpw 24%
  - NariQ（agent trace 校准+只算生成token KL）3.0/2.5bpw 追平 BF16 → **配方比比特数更重要**
- 同为 IQ2：Artemis IQ2_XXS 87/111 vs Unsloth UD-IQ2_XXS 75/111（12题差距）

### 关键发现4：DeltaNet 状态精度敏感，但 Cerebellum 保住了
- arXiv 2610.15139（GDN state-only fake quant）：GDN-0.8B NIAH INT5@H=8192→0，
  INT4@H=1024→0.08 → **state cache 不能低比特**
- Minima（arXiv 2609.04098）：量化的是权重不是 state；1% 状态扰动在 delta rule 下衰减
- Cerebellum 配方把**所有 norm 和 SSM 状态参数保 F32** → 方向正确

### 对 Q4_K_XL → Cerebellum 14GB（3.34bpw）的判断
- **没有直接对照数据**（Cerebellum 模型卡只给 HumanEval+/needle，无 BFCL/τ²/SWE）
- 合理外推：短 BFCL **-1~-5pt**；τ² **0~-5pt**；20+轮过程错误 **+10~50%**；
  严格 verifier 下最终成功率最坏 **-5~-15pt**
- **必须本机自测**：最小 120题×3seed（60题×3只够 smoke）

## 二、逐张量结构对比（决定性，直接解析 HF GGUF 头部 733 tensors）

| 张量组 | UD-Q4_K_XL（现用） | Cerebellum 14GB |
|---|---|---|
| ffn_gate/up_exps | Q4_K×39 + Q5_K×1 | **Q2_K** |
| ffn_down_exps | **Q5_K×36 + Q6_K×4** | Q4_K |
| ffn_*_shexp | Q8_0 | **Q2_K** |
| attn_qkv | Q8_0 | Q4_K×28 + Q5_K×2 |
| ssm_out | Q8_0 | **Q3_K** |
| attn_gate | Q8_0 | Q2_K |
| ssm_alpha/beta | F32 | **Q2_K** |
| output.weight | Q8_0 | Q6_K |
| norm / SSM state | F32 | F32（301个，norm 131） |

**Cerebellum 把主要容量普遍压到 2-4bit，UD 在同位置是 4-8bit。**

### 作者消融（PPL 7.1758 baseline，单组降 Q2_K 的增量）
- ssm_out **+0.2374（最脆）** / ffn_down_exps +0.1378 / attn_qkv +0.1008
- ffn_up_exps +0.0864 / ssm_alpha −0.0005（几乎无影响）
- 反向消融：恢复 attn_qkv 收益最大（−0.1375）→ 解释 14GB 为何优先保 ffn_down_exps

### 质量数据（证据强度分明）
- **Cerebellum 14GB**：HumanEval+ 90.2 / HumanEval 93.3（**作者自测**，RTX3090，greedy，n=164）
  - 反超 16GB uniform Q3_K_M（89.0）和 17.3GB Base（89.0）
  - **无 BFCL / 多轮 agent / 中文基准**；作者门禁只测 ARC/HellaSwag/MMLU/HumanEval+
  - 卡面 ARC 95.8/HellaSwag 92.3/MMLU 75.0 是 **v3 11GB 的数**，不是 14GB（别混读）
- **UD-Q4_K_XL**：PPL 6.735 / KL mean 0.0134（**第三方** LocalAI team，llama.cpp b8797）
  - BFCL composite 0.6696（**第三方** OpenCSG ManiacLabs，同 harness 对比）
  - Agent Workflow 78.0（LLM judge，方差 57-91）

### 社区风险信号
- **Theo 2026-05-13**：Cerebellum *"very good at one shot tool calls"* 但 *"looping propensity in general"*
  ——**这正是本项目最痛的成功态循环**。作者初判 v1 把 attn_qkv+experts 全压 Q2_K 所致，
  14GB 已修正但**无针对循环的复测**
- club-3090 第三方（**11GB v3**，非14GB）：det-5-pack 63/75，toolcall 13/15、dataextract 9/15
- Theo 2026-06-02："other languages is mostly untouched"（唯一中文/外语反馈，无量化分数）
- 14GB 档**无 vision projector**（v3 才有）——本机用 mmproj-F16 独立加载，需确认兼容

## 三、方案全景排名（收益/质量风险）

| # | 方案 | 体积 | 预期速度 | 质量风险 | 本机 |
|---|---|---|---|---|---|
| 1 | 引擎 `--n-cpu-moe 999 --fit on` | 不变 | 社区同文件 8.8→18.4 t/s | 零 | **待本机核实** |
| 2 | ByteShape CPU-3 / CPU-5（KQ混合） | 14.7/18.3GB | i7 CPU-only 15.1 t/s | 低(0.965/0.992) | 标准GGUF ✅ |
| 3 | ManiacLabs 2-bit | 11.8GiB | +30~50% | 中(BFCL 0.634 vs 0.670) | 需 ik_llama |
| 4 | **MACaQ-R Q4_K_XL** | 22.36GB | 同速 | **零，KL -15%** | 直接替换 ✅ |
| 5 | Cerebellum 14GB / Edge0 top4 | 14.0GB | +30% | 中/高 | 前者✅ |

### 关键事实
- **Dynamic 3.1 不存在于本模型**：截至 2026-11-30，3.1 只给 Qwen3.8-Flash-Next/27B/DeepSeek-V4.1；Qwen3.6-35B-A3B 仍是 **Dynamic 2.0**
- **IQ 系列在 CPU-bound 下更慢**：UD-IQ4_NL 13.05 vs UD-Q4_K_XL 18.37 t/s（K-quant 快 41%）；bartowski 明确写 "I-quants slower on CPU"
- **MACaQ-R（华为 CSL）**：22.36GB，733 张量布局与 UD-Q4_K_XL **完全一致**，KL 0.0157→0.0134（-15%）——**同尺寸免费质量升级**，零速度风险
- **非 GGUF 全部不可用**：NVFP4 需 Blackwell sm_100+（本机 Ada sm_89）；AWQ/GPTQ/W4A16 需 16-18GB 全驻留显存
- **换模型没有更快的**：workhorse-llm-bench i5-10500H+1650 RAM-bound：Qwen3.6-Q4XL 18.0 t/s 且 0% 幻觉引用，其他 35B-A3B 要么更慢要么质量崩（Ornith 26% 幻觉、occamy 泄密）
- **降 top-k 无现成 GGUF**：Edge0 top4 需专用引擎+重训 router，工程 2-4 人周
- **MTP 在 RAM-bound 场景是负收益**：drafter 实测 -37~-49% 任务速度（与本机"MTP on 更快"的实测冲突——本机场景不同，需保留）

### 本机历史冲突需注意（记忆）
- 记忆 2091：`-ncmoe 40` = 全部专家在 DDR；社区 `-ncmoe 28/29` = 后 11-12 层专家在 GDDR
- 记忆 2191：全 host 布局 95% 配对实验 **优于** NCMOE40（e2e 14.51 vs 20.67s，CI 显著）
- 调研的 8.8→18.4 t/s 是**别的机器/场景**，不能直接套用 → **必须本机 A/B**

## 四、本机即时实测：`--fit on + n-cpu-moe 999`（调研的路线1）

社区数据说同文件 8.8→18.4 t/s（+109%），本机实测：
| 档 | prefill | decode | total |
|---|---:|---:|---:|
| 生产（正常） | 899.93 | **26.31** | 22.03s |
| fiton+ncmoe999 | 689.41 | **25.06** | 19.88s |

- **没有 +109%**：prefill -23%，decode -5%（在噪声内），total 略快是因为 EOS 缩短了输出
- 显存 5332 MiB（比生产 7582 少 2250MiB）——**fit 把参数改了**，与记忆 2026-10-20 "fit 把约一半层丢CPU走慢路径" 吻合
- **判定：不适用本机，不切换**

## 五、最终决策（综合）

### 结论：**先不换模型；唯一零风险升级是 MACaQ-R，但需先解决下载**
按"收益/质量风险"排序的行动建议：

1. **不换 Cerebellum 14GB**
   - 逐张量证据：主要容量从 4-8bit 压到 2-4bit；ssm_out Q3_K 是作者消融里最脆的一组
   - 社区有"looping propensity"反馈（正是本项目最痛的成功态循环）
   - 作者无 BFCL/中文/多轮数据；HumanEval+ 90.2 是**作者自测**且不能外推 agent
   - 换它需 120题×3seed 严格 A/B 才能确认，成本高

2. **MACaQ-R Q4_K_XL 是唯一零质量风险的升级**（华为 CSL）
   - 22.36GB，733 张量布局与当前 UD-Q4_K_XL **完全一致**
   - KL 0.0157→0.0134（-15%），同体积同速
   - 但本机 `curl` 无法访问 HF，**下载可行性待确认**

3. **Cerebellum 的正面价值**：编码 HumanEval+ 90.2 反超更大模型，needle 90K+，agent 烟测 verify-full 9/9
   — 如果将来要试，必须用本机 28 工具中文套件做 120×3 门控，且 ctx≥64K

4. **引擎侧已到天花板**：本轮实测 fit on 也证伪，无需再动引擎

### 若决定试 Cerebellum（用户拍板后执行）
1. 下载 `Qwen3.6-35B-A3B-Cerebellum-14GB.gguf`（14GB）+ 确认 mmproj 兼容
2. 独立实例跑 `toolcall_bench.py`(21题) + `agentlab.py`(7任务) + `projectlab.py`(P1-P5)，3 seed
3. 判据：BFCL 下降 ≤3pt、agent 完成率下降 ≤5pt、循环次数不增加、中文 needle 通过
4. 不达标 → 保留 UD-Q4_K_XL（一键回退）

## 六、诚实边界
- 4 路调研中 agent/质量/全景三路返回，综合路（本任务）自己完成
- 无 Cerebellum vs UD-Q4_K_XL 同集硬数据，判断基于结构+间接证据
- 本机 curl 访问 HF 失败，下载可行性未验证
- MACaQ-R 只有第三方 KL 数据，无 agent 实测
- 所有预期速度来自其他机器，本机必须实测
