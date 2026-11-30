# NVMe/SSD 卸载可行性评估（2026-12-01 01:35）

> 用户问："缓存能不能卸载到 SSD（E盘）？上下文和速度会不会有质的飞跃？"
> 三路调研（KV卸载实现 / MoE SSD论文 / 工程实现）+ 本机实测。
> **结论：不能。不实施 SSD 卸载。唯一值得试的是 `--cache-ram -1`（CPU DRAM，非 SSD）。**

## 一、本机实测硬约束

### E 盘真实身份（记忆错误）
- **记忆写"E: 1.9T NVMe"是错的**
- 实测：**KIOXIA KBG40ZNS512G，492GB**，PCIe 3.0 x4 入门 NVMe（联想 OEM）
- 顺序读 **2450 MB/s** / 写 **1106 MB/s**
- 对比 DDR4-3200 双通道有效 **38-45 GB/s** → **SSD 慢 16 倍**

### 访问模式
- 专家权重 1.72MB/块（40层×8专家×1.72MB = **550MB/token**）
- SSD 4KB 随机仅 28MB/s（7k IOPS）；整专家一次读可达 1496MB/s QD1 / 2024MB/s QD4
- **带宽才是主导**：550MB ÷ 2GB/s = **275ms/token**；即使理想 7GB/s 也 79ms/token → **12.7 t/s 上限**

## 二、三路调研一致结论

### 1. KV cache 卸载（FlexGen / LMCache / vLLM / SGLang）
- **1M 上下文 KV 仅约 8.1GiB**（当前 96K 是 780MiB）——64G DDR4 装得下
- 容量瓶颈是 **430MiB 显存余量**，不是存储
- 逐 token decode 绝不能走 SSD：1M ctx 每 token 读 8GiB KV，DRAM ~0.2s/token（5t/s），NVMe ~1.3s/token（<1t/s）
- LMCache 单机单用户实测：GPU 0.52s / CPU 0.55s / **SSD 0.68s**（更慢）
- SSD 价值在跨会话缓存命中/高并发排队隐藏延迟——本机单会话 batch=1，无并发
- FlexGen（T4+1.5TB SSD）：OPT-175B 0.69 t/s——SSD 是"装得下但极慢"的兜底层

### 2. MoE 专家权重 SSD 卸载论文
- **MoE-Infinity / Fiddler / Specter / MoEpic / ExpertFlow 全是 GPU↔CPU DRAM 两级，没有 SSD 层**
- Fiddler 关键结论（ICLR'24）：batch=1 decode 时"把激活送 CPU 算"永远快于"把 300MB 权重搬 GPU"——本机 share=1.0 正是这个路子
- 真·SSD 层的工作（LLM in a Flash / PowerInfer-2 / moe-stream / Colibri）都是**模型大于 DRAM 才用**，从 0→几 t/s，不是提速
- **moe-stream**（与本机几乎同款 Qwen3.6-35B-A3B + 16GB 笔记本）：8GB cgroup 内 6.44 t/s，靠 locked expert cache + unbuffered I/O + stale-router 预测（84% 命中）+ bundled layout
- HOBBIT：Jetson Orin 上专家加载占 94.5% 时间——SSD 不解决 CPU matmul+反量化瓶颈

### 3. 工程实现（llama.cpp / vLLM / Windows）
- llama.cpp **无 KV→NVMe 路径**：`--cache-ram` 严格 RAM-only；NVMe PR #31469/#30772/#33235 全关闭未合入
- Hypura 仅 macOS/Metal；kvmem 是独立 fork（非活跃 session 落盘）
- **Windows 不支持 GPUDirect Storage**（仅 Linux/Quadro/数据中心卡），NVMe→GPU 必经 CPU bounce buffer
- **WDDM 换页悬崖**：工作集超物理显存 → 1013x 降速（记忆里"余量186必卡1-2t/s"正是此坑）
- vLLM/SGLang 有磁盘 KV 层，但 llama.cpp 不实现 KV connector 协议，切换等于重写整套服务

## 三、关键判断

**SSD 卸载解决的是"容量不够装不下"，本机的问题是"装得下但 CPU 算不动"。**

- 当前 21.28GiB 模型**已经在 CPU 内存**，27/41 层在 CPU 不是因为 DRAM 装不下，是为了给 GPU 专家 cache 让位
- 瓶颈是 CPU 侧专家 matmul + 反量化（CPU 590% 满载，GPU 12-29% 带宽）——SSD 不减少任何 CPU 计算，只增加 I/O
- 维持 27.2 t/s 需要 DRAM 命中率 ≥87%（2GB/s SSD 时）——但把 18.5GiB 留 DRAM 只省 2.8GiB，无意义

## 四、邻近方案 `--cache-ram -1` 实测：**交叉验证后否决**

### 单轮数据看似大涨（差点误判）
模拟 agent 循环（同一 16K 前缀 + 不同增量问题，连续 10 步）：
- cacheon：step0 冷 10.65s → step1-9 **3.25s 稳定**，总计 40.0s
- 看起来每步省 7.4s（-70%），"质的飞跃"

### 交叉验证推翻（记忆铁律：>10% 差异必须反向验证）
- cacheoff（当前生产配置）：step0 冷 11.14s → step1-9 **3.2s**，总计 **40.3s**
- **两组无差异**（40.0 vs 40.3s）

### 原因
llama.cpp **默认 prompt cache（GPU 内 KV 复用）本来就在工作**——
同一 server 内重复前缀自动命中，不需要 `--cache-ram`。
该 flag 只影响"跨会话/空闲 slot"的持久缓存，同会话重复前缀不依赖它。
**这是"单次 A/B 被交叉验证推翻"的第 N 次复现——铁律再次生效。**

### 决策
**不切换 `--cache-ram -1`**，生产保持 `cache-ram 0` + `no-cache-idle-slots`。
服务已恢复（harness=5/llama=2/VRAM 7608）。

## 五、诚实边界
- E 盘顺序读 2450MB/s 可能含缓存加成（512MB 文件 + 64G RAM），冷读更低
- 未实测 moe-stream / Colibri 等第三方 fork（换栈级改动）
- prompt cache A/B 已完成（10 步模拟 + 交叉验证），结论：默认 GPU 内 cache 已够用

## 六、结论
**SSD 卸载和 `--cache-ram -1` 都不实施。**
- SSD 解决"装不下"，本机问题是"装得下但 CPU 算不动"
- 同会话 prefix 复用由 llama.cpp 默认 GPU cache 处理，无需额外配置
- 跨会话长期缓存（LMCache 类）需要 vLLM 生态 + 高并发，本机单会话场景不适用
- 本机已触及"8G 显存 + DDR4 + Q4 MoE"组合的硬件天花板，引擎侧无剩余杠杆
