# 活跃 KV cache 卸载到 CPU 内存评估（2026-12-01 07:10）

> 用户问："把上下文全部卸载到内存，是不是可以省下显存提速？"
> 结论：**可以省显存（-838MiB），但速度大幅变慢（-28%~-43%）。不实施。**

## 一、与 `--cache-ram` 的区别（关键）

| | `--cache-ram`（上一轮测的） | `-nkvo`（本轮测的） |
|---|---|---|
| 对象 | 历史 prompt 缓存（可复用前缀） | **当前活跃 sequence 的 K/V tensor** |
| 参与每步 decode | 否 | **是，每步 attention 都要读** |
| 上一轮结论 | 交叉验证后无收益 | 本轮：-28%~-43% |

## 二、源码证据（llama.cpp v1.1.0）

- `arg.cpp:2409-2416`：`-kvo/--kv-offload` 与 `-nkvo/--no-kv-offload`，默认启用
- `llama-kv-cache.cpp:214-221`：`offload=false` 时 KV buffer type 恒为 CPU
- `llama-graph.cpp:3312-3315`：**关键代价**——`if (!cparams.offload_kqv)` 时，
  KV store 到 attention output 之间的**所有算子都在 CPU 跑**
  → `-nkvo` 不是"KV 在 CPU、GPU 照常算"，而是**KV + attention 一起挪 CPU**
- `-ctk/-ctv` 只改量化（`llama-kv-cache.cpp:233-234`），不改设备位置
- `-ot` 对 KV 无效：KV 是 `ggml_new_tensor_3d` 动态分配（`llama-kv-cache.cpp:233-237`），
  不经过 loader 的 override 流程（`llama-model-loader.cpp:1389-1407`）
- 无 `--kv-cache-device cpu` 这类精细化 flag

### 社区旁证
- Unsloth PR #9675（B200 128K）：**权重 spill 71.63 t/s vs KV spill 3.24 t/s（22×）**
  ——正确方向是 spill 权重、保留 KV 在 GPU，正是本机 `-cmoe/cpu-moe` 在做的事
- Issue #28115 / PR #28117：MTP draft cache 随 KV offload 落 RAM 致每步回拷，
  修后 13.3→21.1 t/s（+58%），但 PR 2026-10-19 以 not planned 关闭
- vLLM `--cpu-offload-gb` offload 的是**权重**不是 KV

## 三、理论账（修正后）

省 780MiB 显存 → MoE cache 1350→2030MiB → slots 19→29 → 命中率 23%→30%（+7pp）
- 每 token 少读约 57MB 专家 → 省 DDR 时间约 **1.4ms**

代价（假设 KV 在 CPU、GPU 算 attention，实际更糟）：
| ctx | 每 token KV 字节 | PCIe 4.0 x8 时间 | 净效果 |
|---|---:|---:|---:|
| 2K | 15.9 MiB | 0.97ms | 理论微赚 |
| 20K | 158.7 MiB | 9.7ms | 净亏 ~8ms |
| 96K | 780 MiB | 47.6ms | 净亏 ~46ms |

## 四、实测（5次/3次中位，固定参数只换 `-nkvo`）

| 档位 | 配置 | prefill | decode | total |
|---|---|---:|---:|---:|
| 2K | 正常 | 570.79 | **26.30** | 11.29s |
| 2K | **-nkvo** | 554.35 | **18.96** | 15.45s |
| 20K | 正常 | 899.93 | **26.31** | 22.03s |
| 20K | **-nkvo** | 898.77 | **14.99** | 29.41s |

- 2K：**decode -28%**（理论微赚被 attention 挪 CPU 的代价彻底抵消）
- 20K：**decode -43%**，total +33%
- 显存确实省了：**7582 → 6744 MiB（-838MiB）**，但换来的是大幅降速

## 五、决策
**不实施。** 生产保持 KV 在 GPU；省显存的正确路径是 spill 权重（`--cpu-moe/-cmoe`），
已经在用，且是社区实证的正确方向（Unsloth 22× 数据）。

服务已恢复：harness=5 / llama=2 / VRAM 7626。

## 六、诚实边界
- 未测 `--no-kv-offload` + 更大 MoE cache 的组合（既然 attention 也挪 CPU，组合无意义）
- 未做"KV 在 CPU、attention 在 GPU"的定制 patch（源码需数百行改动 + 跨 PCIe 拷贝，收益已被证明为负）
- 实测 2K 档有 1 次 EOS 噪声（out=81），已用中位数处理
