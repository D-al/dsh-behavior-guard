# 引擎优化阶段 2+3 实施结果（2026-12-01 01:05）

> 用户"继续，结合阶段3一起做"。结论：**两个阶段都不切换生产。
> 阶段 2 用新 TRACE 拿到真实命中率数据（23%），证明物理锁死；
> 阶段 3 fused KV dequant 在本机零收益且反而多吃 160MiB 显存。
> 生产保持已验证的 v1.1.0（7778397），服务已恢复 health 200。**

## 一、阶段 2：MoE cache 扫参 —— 用真实数据否决

### 突破：v1.1.0 新增 LLAMA_MOE_CACHE_TRACE
历史上"命中率拿不到"是因为 `log_stats()` 在析构函数里，强杀不触发。
v1.1.0 源文件 `src/llama-moe-cache.cpp:534` 新增 `LLAMA_MOE_CACHE_TRACE` 环境变量，
导出每次查表的专家选择（MCT1 二进制格式）。

本次实验：设 TRACE → 3 次 20K 请求 → **CTRL_BREAK_EVENT 干净退出**（v1.1.0 也修了这个，#32080）
→ rc=0，trace 文件 1,171,652 字节，12856 条记录，254240 次专家访问。

### 真实命中率（分 group LRU 模拟，工具 `tools/moe_cache_trace.py`）
| cache | slots/group | 命中率 |
|---:|---:|---:|
| 512 | 7 | ~10% |
| 1024 | 14 | ~17% |
| **1350（当前）** | **19** | **~23%** |
| 1830 | 26 | ~29% |
| 3072 | 44 | ~36% |
| 256 slots（需约18GB显存） | 256 | 99.8% |

### 结论
- cache 命中率仅 23%，远未饱和——**但物理上放不下更多**（每专家 68.9MiB）
- 即使 cache 翻倍到 3072MiB 也只到 36%，而历史上 2736MiB 在真实 20K-59K 上下文下会**冻结**
- 阶段 2 的"扩 cache 提速"假设被真实数据否决，**不扫参**

## 二、阶段 3：#31802 fused KV dequant —— 零收益且负显存

### 实施
- PR #31802 open 未合并，作者分支 `diabluz/llama.cpp@feat/fused-quant-kv-mma`
- 最新 commit `84d4eee`（2026-11-30），只差 1 commit，4 文件 +668/-33
- 独立 worktree `D:/llama-fused-src`，两个补丁（autoparser 2行 + moe-cache-tune 3%）已打
- 编译成功：338/338，耗时 23.5 分钟（fused kernel 大量 CUDA 实例化）
- 有 `GGML_CUDA_FATTN_MMA_FUSED` 运行时开关：0=禁用，1=启用，2=强制

### A/B 实测（20K，5-7次中位，固定参数只换开关）
⚠ 两组都有 2 次输出提前 EOS（99/95 token），已过滤只比较 out=256 的完整样本：

| 配置 | prefill | decode（完整样本） | 显存 |
|---|---:|---:|---:|
| fuse=0 | 877.89 | 26.50 | **7658 MiB** |
| fuse=1 | 869.17 | 26.57 | **7818 MiB** |

- decode **+0.3%**（噪声内），prefill -1%
- **显存反而多占 160MiB**，与官方"省 480MiB/GPU"完全相反

### 为什么与官方数据不符
官方数据是 3-4× RTX 2000 Ada + kv-unified 多 slot + np4 + 32k 上下文。
本机是单 GPU 单 slot + 96K 上下文 + `K=q8_0/V=q4_0`。
更根本的原因（11-23 第一性原理调研）：**本机瓶颈在 CPU 侧专家 matmul（CPU 590%满载、GPU 仅 12-29%带宽利用率）**，
优化 GPU 侧 FA kernel 的 dequant 对 CPU-bound 场景无效。

### 组合路径物理不可行
原本设想"fused 省 480MiB → cache 1350→1830"，但实测 fused 反而多吃 160MiB。
若强行扩 cache 到 1830：8188 - 7818 - 480 = **-110MiB** → 必然冻结。
**阶段 2+3 的组合假设不成立。**

## 三、决策
- **不切换 fused 版本**到生产
- 生产保持 v1.1.0（7778397），已在上一阶段验证并切换
- 已重启 dsh 恢复服务：harness=5 / llama=2 / VRAM 7648 / health 200
- fused 实验产物保留在 `D:/llama-fused-src`（可回滚/再测），不污染生产

## 四、新增资产
- `tools/moe_cache_trace.py`：MCT1 trace 离线分析工具（分 group LRU 命中率曲线）
- 本次 trace 样本：`D:/tmp/dsh-investigate/moe_trace.bin`（1.17MB，可作基准）

## 五、诚实边界
- 命中率用 LRU 模拟，真实实现可能是 ClassLRU/LRFU（v1.1.0 内建），数字有偏差但趋势可靠
- fused A/B 有 EOS 噪声（2/7 次提前结束），已过滤但样本量偏小
- 未测 60K/96K 长上下文档位的 fused 收益（官方数据显示收益随上下文深度增长）
- 未测 fuse=2 强制路由模式（仅用于正确性验证，非性能）

## 六、整体结论（阶段 0-3）
| 阶段 | 结果 |
|---|---|
| 0 零成本纠正 | 已纳入生产配置 |
| 1 升级 v1.1.0 | ✅ 已切换（decode +4~5% 噪声内，主因 228 bug 修复） |
| 2 MoE cache 扫参 | ❌ 真实命中率数据否决，物理锁死 |
| 3 fused KV dequant | ❌ 零收益 + 负显存，不切换 |

**引擎侧优化到此触及硬件天花板。真正的剩余杠杆在质量层（harness 状态机/工具面），
不在推理引擎——这与 5 路调研和 24 项错误归纳的结论完全一致。**
