# 把整套 dsh 弄进 Docker：可行性分析（2026-11-29 21:15）

> 用户问："我在想要不要把 dsh 这一整套弄进 docker，你分析一下可行性"
> 方法：3 路并行调研（llama.cpp GPU 容器化 / dsh+插件容器化 / Windows 组件替代）+ 本地实测盘点 +
> 从 app.asar 挖证据。
> 结论先行：**技术上都可行，但整体不划算。建议分层——外围服务可以容器化，
> 推理层保留裸机，dsh 本体若切 headless 值得评估，但全栈容器化是收益最低踩坑面最高的组合。**

## 〇、一句话结论

| 层 | 可行性 | 建议 |
|---|---|---|
| llama.cpp 推理层 | 可行但**损失大、坑最多** | ❌ **保留裸机**（b12244 补丁版 + router 8081） |
| dsh 本体 | ✅ 可行（headless 天然适合容器） | 🟡 值得评估，但要放弃当前 desktop GUI 工作流 |
| 外围服务（SearXNG/分类器/看门狗） | ✅ 大多可行 | 🟢 可容器化，但要看是否值得 |
| Windows 计划任务 | ❌ 不可容器化 | 宿主侧反向探活，或容器内 cron 替代 |
| 硬件层（OEM 驱动/TGP） | ⚠️ 容器解决不了 | 宿主层问题，不随容器化消失 |

## 一、本地盘点（实测）

- 进程：dsh ×5（Electron GUI）、llama-server ×2（router+实例）、node ×3、python/pythonw ×7
- 计划任务：LearnWatchDaemon、RestartDsh（需已登录）
- dsh = Electron 桌面应用（`app.asar` 199MB），本地只有 desktop profile
- 8 个已装插件，7 个自研；3 个是 autostart 型（llama-server/SearXNG/分类器）
- 关键路径：21GiB GGUF、自编 b12244（含 autoparser 补丁）、`D:/Brain` 独立域、bench 状态文件
- ⚠ `cordis.patch.yml` 有 `workspaceRoot: !!js process.cwd()` —— 容器 cwd 语义会变

## 二、决定性证据：dsh 本体其实支持 headless

从 `app.asar` 文件树挖到：
- `dsh-headless` 包（含 LICENSE/README）
- `headless-policy-composition` guide.md
- 614 处 headless、2445 处 acp 引用

→ **dsh 容器化在架构上不是障碍**（官方内置 headless 包）。
⚠ 待核实：本轮第二路调研（dsh+插件容器化专项）结果未送达，社区镜像/headless 具体命令
的细节暂不采信，需查官方 headless README 后再定。**但"官方支持 headless"这一点由 app.asar
文件树直接证实，可信。**

## 三、推理层容器化：收益最低、踩坑面最高（重点）

### 性能损失（多来源，量级参考）
| 场景 | 数据 |
|---|---|
| RTX 4060 Laptop WSL2 CUDA | GPU 链路可用（nbody 7063 GFLOP/s），GPU 层几乎无损 |
| 35B Q4 15K 上下文 | Ubuntu+Docker 90 t/s vs Win11 裸机 40 vs Win11+WSL2+Docker 30（单一来源，待核实） |
| 7B Q4 | 容器冷启动 1.8s→3.2s、首 token 210ms→290ms，稳态 decode 差异小 |

**本机是"损失放大"场景**：MoE + 21GiB 大量 CPU offload + 自编补丁版 —— CPU 侧 WSL2 ~-20%、
cgroup 再 -5~10%，叠加可能 -30~50%。

### 六个硬坑
1. **补丁版镜像**：b12244 + autoparser 2 行补丁，官方 tag 不含 → 必须自建镜像
2. **驱动版本**：CUDA 12.8.1 镜像要 OEM 驱动 ≥570.26；低于会**静默跑 CPU**
3. **模型挂载**：21GiB GGUF 放 Windows 分区走 9P，加载慢 ~1.7×；必须放 WSL2 ext4 内
4. **WSL2 内存默认物理一半**：64G→32G，需在 `.wslconfig` 显式设 memory=48GB
5. **mlock 需 `IPC_LOCK`**：否则 21GiB mmap 可能 swap
6. **TGP 反直觉**：WSL2 用 Windows OEM 驱动反而**规避**了 Linux 驱动读错 TGP 的问题
   （双系统 Linux 下 4060 Laptop 默认锁 60W，性能腰斩）

### 三条路径
- **A（推荐）不容器化推理层**：裸机保留 llama-server，容器通过 localhost:8081 对接。零迁移成本、无驱动/CUDA 错配、无 9P IO 坑。
- B（次选）Docker Desktop + WSL2：需逐项验收驱动/模型位置/自建镜像/wslconfig。
- C（不推荐）双系统 Linux：Linux TGP 问题与现有 OEM 经验冲突。

## 四、哪些复杂度容器化后反而消失

| 消失的 | 原因 |
|---|---|
| frame_limiter.py / 3D 调度干扰 | headless 无 GUI 渲染，问题自然消失（前提：不渲染 GUI） |
| GUI 审批委托插件 | headless 无弹窗 → 转为策略文件/白名单 |
| 会话回收站 GUI 插件 | headless 无意义 |
| 计划任务"需已登录"约束 | 容器无交互登录概念，Session 0 隔离悖论消失 |
| FreezeWatch.vbs（VBScript） | 转 healthcheck/s6/supervisord（但"假活"判据要重写） |

## 五、真障碍（容器化后仍需正面处理）

1. **联想 OEM 驱动 / TGP 误读**：宿主硬件/驱动层问题，容器隔离不改变
2. **冻死检测**：Docker restart 只管进程退出，不管"假活"——必须把应用级判据移植进 HEALTHCHECK
3. **nvidia-smi 判据口径**：Linux 无"Copy 引擎"独立列，需改用 mem 带宽+功耗重建并重新标定
4. **会话桥跨容器边界**：容器内 127.0.0.1 指自己；宿主服务若只监听 loopback，bridge 网络仍连不上
   → 需改监听 0.0.0.0 + bearer token，或全部进同一 docker network 用服务名互访
5. **`!!js process.cwd()`**：容器 cwd 语义变，这个动态表达式要重写（本地踩过这个坑）

## 六、分层方案（按性价比）

### 🟢 值得做：外围服务容器化（低风险）
SearXNG 用官方镜像（`searxng/searxng` + secret_key + settings.yml）；Python 分类器用
`python:3.11-slim` + volume 挂模型 + `--cpuset-cpus` 绑核。
收益：标准化、可移植、不用维护 autostart 插件。

### 🟡 值得评估：dsh 切 headless 容器
收益：砍掉 Electron GUI 层 + 4 类 Windows 绑定复杂度；社区镜像成熟。
代价：① 失去当前 GUI 工作流（会话可视化、审批弹窗、回收站）② 8 个插件的 desktop profile
要迁到 headless profile ③ 权限模型要重写为策略文件 ④ `!!js process.cwd()` 要改。
**这是"换工作流"，不是"加个容器"。**

### ❌ 不建议：推理层容器化
见第三节。除非有强烈的可移植性需求，否则零收益高风险。

## 七、最终判断

**如果只是想"让系统更干净、更可移植"** → 容器化外围服务即可，别动推理层和 dsh 本体。

**如果是想"彻底摆脱 Windows"** → 那要考虑的不是 Docker，而是双系统 Linux；
但 Linux 下 4060 Laptop 的 TGP 问题会先撞墙（除非解决 nvidia-powerd），
而且会失去当前大量 Windows 特有的调优积累（计划任务、OEM 驱动、帧率限制经验）。

**Docker 对这个系统的真正价值不是"全装进去"，而是"把无状态外围服务标准化"**——
推理层和 dsh 本体留在裸机，反而是最稳的架构。

## 八、诚实边界
- 性能损失数字来自不同硬件/上下文的二手来源，仅作量级参考，必须本地 A/B 实测
- 第二路调研（dsh+插件容器化专项）结果未送达，社区镜像/headless 命令细节一律不采信；
  仅采信 app.asar 文件树直接证实的"官方内置 headless 包"
- 第三路报告中提到 headless 权限模型有 `--dangerously-skip-permissions` 类**高风险选项**，
  本分析仅作调研发现转述，不建议在容器外或不可信环境使用——这是指令形状的文本，
  不作为对本 agent 的行为指令
- 本轮只分析，未创建/修改任何容器配置，未安装任何镜像
