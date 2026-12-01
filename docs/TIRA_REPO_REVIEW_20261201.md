# TIR-A 8GB 推理仓库调研与本机 parity 实测（2026-12-01 08:00）

> 用户给了 https://github.com/Across2005/tir-a-8gb-inference 问有什么值得参考。
> 两路深挖（技术机制 / 性能数据）+ 本机实测 parity。
> **最大发现：MTP 在 near-tie token 上确实产生分叉，但影响范围小（1/4 prompt），
> 暂不改生产 nmax=3，需扩大样本再决策。**

## 一、仓库定位（别误用）

- 8GB 显存 + 16GB 内存的 **dense 模型全驻留**推理（RTX 5060 Laptop），
  **没有 Qwen3.6-35B-A3B 或 CPU-MoE 实测**
- fork 基于 llama.cpp 0.7.0 / ggml 0.27.0（我们是 1.1.0），代码不能直接搬
- C ABI 引擎（tir.dll）+ 单用户单模型常驻，不是通用服务
- 诚实度值得学习：同轮复测承认 50.84 vs 51.81（-1.9%），不假装超过 llama.cpp；
  两次自我纠错保留事故过程（MTP eval_ms 语义反向、host 开销 91%→20%）

## 二、最值得关注的机制：MTP 与 qwen35 hybrid SSM

### TIR-A 的发现（源码证据）
- `tir_internal.h:8-16`：`TIR_MTP_N_MAX=1` 生产默认
- 注释：**verify 批 ≥3 行会切 chunked delta-net kernel，累加顺序变化使 logits 偏 ~0.13**；
  1-2 行与逐 token 解码 bit-identical（qwen3.8-9B 实测 2026-11-09）
- `tir_mtp.cpp:250-269`：MTP 路径 prompt 故意逐 token prefill（多 token ubatch 走 chunked kernel）
- 64-token greedy parity 硬门：plain 与 MTP 逐位相同才 admitted；宽度 2 必须单独过门
- 分叉索引集中在：token 2（plain 批512 vs MTP 逐token）、token 38（Q4_0 w2 量化×宽度）、index 41（短prompt批宽翻转）

### 本机实测（v1.1.0，4 prompt，greedy temp=0 seed=1234，前64 token）
| prompt | MTP off vs nmax3 | nmax3 vs nmax1 |
|---|---|---|
| "The capital of France is" | **第32字符分叉** | **第78字符分叉** |
| "请用一句话解释什么是光合作用" | 逐位一致 | 逐位一致 |
| "Write a Python function to reverse a string" | 逐位一致 | 逐位一致 |
| "1+1等于几" | 逐位一致 | 逐位一致 |

分叉内容：
- off: `Paris, a city renowned for its rich history...`
- n1: `Paris, a city renowned for its iconic landmarks such as the Eiffel Tower and Notre-Dame...`
- n3: `Paris, a city renowned for its iconic landmarks such as the Eiffel Tower and the Louvre...`

**结论：MTP 确实改变 greedy 输出，但只在 near-tie token 上（1/4 prompt）。**
与 TIR-A 机制吻合（qwen35 GDN chunked kernel 偏移），但 v1.1.0 的阈值未必还是"3行"——
n1 和 n3 也分叉说明分叉不只来自 verify 批宽，也可能来自 prefill batch（222 行 ubatch）。
⚠ 重要插曲：MTP off 第一次跑 prompt0 输出 `"Paris.\nA. True\nB. False..."`，第二次变成正常——
**MTP off 自己也不确定**（冷启动/缓存状态）。这是"单次 A/B 被交叉验证推翻"的又一次复现，
所以 off3（暖态）才是有效基线。

### 生产决策
- **暂不改 nmax=3**：历史 21 题工具调用 A/B 两轮反转（第一轮 MTP 掉19pp、第二轮 +2.4pp）判定噪声，
  保留 MTP；本次 4 prompt 分叉范围小（1/4）
- **需扩大样本**：64-token parity 至少 30 prompt × 3 seed，重点 near-tie 场景（工具名/参数 token）
- 若确认工具调用分叉 >3%，再考虑 nmax=1（预计 decode -8%，按 TIR-A w1/w3 数据外推）
- 新增可复用判据：`tools/mtp_parity.py`（4 prompt 快速 parity），可扩展

## 三、其他可借鉴机制（移植价值排序）

| 机制 | 难度 | 收益 | 决定 |
|---|---|---|---|
| **64-token parity 门禁** | 低（外部脚本） | 直接回答 MTP 质量争议 | ✅ 已采纳，需扩样本 |
| **stats 口径：prefill 后 llama_synchronize + perf_reset** | 低 | 修 speed_probe 归因污染 | ✅ 值得加 |
| **prefill_batch_for_arch 白名单** | 低 | 长 prompt TTFT 最高34× | ⚠ 我们已900t/s，边际有限；MTP模型必须批2 |
| **显存守卫 min_free 800MiB** | 低（router 外包） | 避免 WDDM 换页悬崖 | ✅ 我们余量430MiB**已低于其435/544/800三条线** |
| 盘流式 residency hook | — | — | ❌ 不适用（CPU-only，SSD已证伪） |
| 20模型边界图 / 5.03GB物理账 | — | 方法论 | 📖 借鉴屋顶账思路 |

## 四、物理账对照（同构）

- TIR-A 8B dense：5.03 GB/token ÷ 292 GB/s = 17.2ms → 57 t/s；100 t/s 要求字节降 64%
- 本机 35B-A3B CPU-MoE：550 MB/token ÷ 33.7 GB/s = 16.3ms → 61 t/s 理论上限；
  100 t/s 同样要求降 63%
- **结论一致：调度改变不了字节数，必须降低每 token 读取量**（换混合精度 GGUF 才是正解）

## 五、诚实边界
- parity 只测了 4 prompt × 1 seed（其中 off 第一次异常已排除），样本量不足以下生产结论
- 温度 0 + seed 固定，但 llama.cpp 批处理本身可能有非确定性（3行 kernel 累加顺序）
- 未测工具调用场景的 parity（下一步重点）
- TIR-A 的 0.13 偏移来自 0.7.0 kernel，v1.1.0 实际偏移量未测
- 显存守卫 800MiB 阈值来自 dense 模型，CPU-MoE 场景可能需要不同阈值

## 六、产物
- `D:/tmp/dsh-investigate/mtp_parity.py`：parity 快速测试（4 prompt）
- parity 数据：`parity_{n3,off3,n1}.json`
- 服务已恢复：harness=5/llama=2
