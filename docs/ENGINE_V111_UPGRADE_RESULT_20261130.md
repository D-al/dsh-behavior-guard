# llama.cpp v1.1.0 升级实施与实测（2026-11-30 23:40）

> 承接 ENGINE_REWRITE_EVAL_20261130.md 阶段 1。结论：**升级完成并已切换生产。
> 纯速度小幅提升（decode +4~5%，在噪声范围内），真正价值在 228 个 bug 修复。**

## 一、重要认知修正（记忆挖掘）

### share=1.0 不是退化配置
用户指出这是当初"解码1.0/预填充0分开设置"的决策。查记忆 11-23（2014-2038 行）确认：
- `--moe-cache-cpu-share-prefill` 是自编 b12244 的本地补丁参数，上游 1.0 没有；升级时丢失 → 我曾退回 share=0 是**退步**，后改回 1.0
- **源码铁证**（`src/llama-moe-cache.cpp:369,697`）：`max_batch=32`，大批直接 return null → **share 只作用于 ≤32token 的 decode/MTP 批，prefill 根本不经过它**
- 瓶颈定位（11-23）：GPU 显存带宽利用率仅 12-29%、功耗 30W；CPU 进程 590% 满载但 ALU 仅 7-10% → **真正瓶颈是 CPU 侧专家 matmul + 反量化**
- share=1.0 搬 8KB 激活；share=0 搬 1.72MB×miss 走 PCIe，实测慢 28% → **share=1.0 是代价最小方案**

### 版本也不是"很旧"
当前生产实际是 `1.0.0-dev (commit 94f3af3)`，11-23 编译——阶段 1 的"升级到 v1.x"已做过。
真正缺的是 11-26 的 v1.1.0（228 个 commit）。

## 二、补丁盘点（关键：哪些必须补）

三个源码副本改动不同：
| 副本 | 改动 | 判定 |
|---|---|---|
| master-src（生产来源） | autoparser 2行 + moe-cache-tune.py 3%修正 | **这 2 个是真的** |
| gdn-src | 额外 176 行（专家并行/max_batch等） | 已证伪实验残留，**不补** |
| share-src | 额外 15 行 | 实验残留，**不补** |

- **autoparser 2行**：v1.1.0 upstream 仍没修（调研说 token-aware parsing 可撤补丁，**实测证伪**）——必须重打
- **moe-cache-tune.py**：v1.1.0 已原生支持 Windows CTRL_BREAK（我原来的 SIGINT 修复不需要了），但 **10%→3% 本机修正仍需打**（原版算出 1856MiB 超 8G 显存）

最终 v1.1.0 worktree 补丁：`common/chat-auto-parser-generator.cpp` 2行 + `scripts/moe-cache-tune.py` 1行。

## 三、编译

- 源码：`git worktree add D:/llama-v111-src origin/master`（commit 7778397，2026-11-30）
- 脚本：`bench/build_v111.py`（从 build_b12244.py 改路径 + FA_QUANTS 分隔符改分号，保留 q8_0-q4_0 组合）
- 结果：**338/338 目标全部链接成功**，`1.1.0-dev (build 229, commit 7778397)`
- 注意：沙箱编译耗时 12.5 分钟（记忆铁律：计划任务快得多，但本次可用）

## 四、A/B 实测（固定参数、只换二进制、5次中位、交叉顺序）

### 20K 档
| 指标 | 旧版 94f3af3 | 新版 7778397 | 差异 |
|---|---:|---:|---:|
| prefill | 899.93 | 901.77 | +0.2% |
| decode | 26.31 | 27.64 | +5.1% |
| total | 22.03s | 21.52s | -2.3% |

### 2K 档（交叉顺序 new→old 验证）
| 指标 | 旧版 | 新版 | 差异 |
|---|---:|---:|---:|
| prefill | 582.77 | 570.79 | -2.1% |
| decode | 26.30 | 27.43 | +4.3% |
| total | 11.29s | 11.13s | -1.4% |

### 判定
- decode 两个档位方向一致（+5.1%/+4.3%），但按记忆铁律 sd≈4t/s、**<8t/s 差异不可信** → 判定为小幅提升但不显著
- total 20K 档 5/5 次新版更快 → 方向一致
- prefill 噪声内（+0.2%/-2.1%）
- **速度不是切换主因**，主因是 228 个 bug 修复

### 旧版基线重要澄清
初次用 speed_probe.py 走 router 测出 381/14 t/s（远低于记忆 800/27.2），一度误判 share=1.0 退化。
改用独立实例直连后恢复正常（900/26.31）——**差异来自 router 额外开销，不是配置问题**。

## 五、新版不体现在 t/s 上的价值
- `prompt cache restore 重试` / `修复跳过的缓存查找`（#30997/#28992）——多轮 agent KV 复用
- `Windows CTRL_BREAK_EVENT 干净退出`（#32080）——解决 Stop-Process -Force 不触发 finally
- `named tool choice`（#31564）——工具调用可靠性
- `GDN replay instead of rollback`——31 层 DeltaNet
- slot 调度重构

## 六、切换与验证
- 备份：9 个二进制 → `D:/llama.cpp/build/bin/backup-20261130-before-v111`
- 覆盖：9 个二进制从 v111 build 复制到生产 bin
- 重启 dsh：harness=5/llama=2，VRAM 7532，router health 200，slots 1
- tool call 解析实测：`read` 工具 + 完整参数正确返回
- 端到端冒烟：会话 `22fb66d2` turn/end=completed

## 七、回滚点
`D:/llama.cpp/build/bin/backup-20261130-before-v111`（9 文件），覆盖回去即可。

## 八、诚实边界
- 速度提升未达显著阈值（<8t/s），主要是 bug 修复价值
- 未做 60K 长上下文档位 A/B（时间成本）
- 未做端到端 agent 任务完成率 A/B（需要多 seed + Holm 校正）
- tool call 只测了 1 个简单案例
