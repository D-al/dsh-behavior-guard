# MACaQ-R 模型实测（2026-12-01 13:00）

> 用户："换 MACaQ-R 模型实测一下质量怎么样。"
> 结论：**质量持平（工具调用 83.3% vs 83.3%），但模型不含 MTP 层导致速度掉 20%——不切换。**

## 一、下载（打通了 HF 通道）
- 之前 curl 访问 `huggingface.co` 失败（HTTP=000），**根因：直连不通**
- **解决：用 `hf-mirror.com` 镜像**——API 和下载都可用
- 模型：`huawei-csl/Qwen3.6-35B-A3B-MACaQ-R-Q4_K_XL.gguf`
- 文件：`D:/GGUF_Download/Qwen3.6-35B-A3B-MACaQ-R-Q4_K_XL.gguf`（22,360,455,968 字节）
- 下载 17 分钟，平均 20.5 MB/s，文件大小与 API 报告完全一致
- GGUF v3，733 个 KV（与 UD-Q4_K_XL 一致）

## 二、致命发现：MACaQ-R 不含 MTP 层
直接 `--spec-type draft-mtp` 启动失败：
```
llama_init_from_model: context type MTP requested but model doesn't contain MTP layers
common_speculative_init_result: failed to create MTP context
server_run_i: exiting due to model loading error
```
量化时把 MTP 头（blk.40，0.84B 参数）丢了。只能用 `--spec-type none` 启动。
**这意味着"同尺寸同布局同速"的前提错了——少了 MTP 就少了 +23% 的投机收益。**

## 三、质量实测（21 题工具调用 × 2 次，温度 0.7）
| 类别 | UD-Q4_K_XL（MTP on nmax3） | MACaQ-R（MTP off） | 差异 |
|---|---:|---:|---:|
| **总计** | **35/42 = 83.3%** | **35/42 = 83.3%** | **持平** |
| params（参数精确） | 9/10 = 90% | **10/10 = 100%** | +10pp |
| multi（多工具） | 7/8 = 87.5% | 7/8 = 87.5% | 0 |
| single | 8/10 = 80% | 8/10 = 80% | 0 |
| negative（不该调用） | 6/6 = 100% | 6/6 = 100% | 0 |
| ambiguous | 5/8 = 62.5% | 4/8 = 50% | -12.5pp（小样本噪声） |

**关键**：MACaQ-R 在 **MTP off** 下达到与基线 MTP on 相同的 83.3%——
无投机还持平，说明基础质量确实不差（params 甚至更好）。

## 四、速度实测（20K prompt，5 次中位）
| 指标 | UD-Q4_K_XL（MTP on nmax3） | MACaQ-R（MTP off） | 差异 |
|---|---:|---:|---:|
| decode | **28.59 t/s** | 22.91 t/s | **-19.9%** |
| prefill | 993 t/s | 1049 t/s | +5.6% |
| total | 19.93s | 21.77s | +9.2% |

显存：MACaQ-R 6727 MiB（比生产 7541 少 814MiB——少了 MTP 缓冲）。

## 五、决策
**不切换生产**，理由：
1. 质量持平（83.3% vs 83.3%），没有净收益
2. 速度掉 20%（无 MTP），对 agent 循环是实质性退步
3. params +10pp 是唯一亮点，但 ambiguous -12.5pp 抵消，且样本太小（10/8题）

**保留模型文件**（22GB，E 盘有空间）作为备选：如果未来 MTP 头能被补回
（比如从原模型提取 blk.40 合并进去），MACaQ-R 的 KL -15% 质量优势才值得切换。

## 六、诚实边界
- 工具调用只 21 题×2，83.3% vs 83.3% 的差异小于测试分辨率（1 题 = 2.4pp）
- 未测中文/长上下文 needle（时间所限）
- 官方 KL -15% 数据未经本机验证（需要跑 PPL 基准，本机没现成工具）
- MACaQ-R 无 MTP 是量化时的设计取舍还是遗漏，未查证
- 公平性问题：基线 MTP on vs MACaQ MTP off——这是模型固有限制，不是测试不公

## 七、产物与经验
- **HF 下载通道打通**：`hf-mirror.com` 可用，`huggingface.co` 直连不通
  → 以后所有 HF 下载走镜像，命令：
  `curl -L -o <file> "https://hf-mirror.com/<repo>/resolve/main/<file>"`
- 测试脚本：`start_macaq_server.py`（spec-type none）
- 服务已恢复：harness=5/llama=2/VRAM 7541
