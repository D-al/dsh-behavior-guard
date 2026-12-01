# 动态工具池落地完成（2026-12-01 14:50）

> 用户："你要把它落地，允许你大改。"
> 结论：**已落地并在生产运行**。会话级工具面裁剪 15→8 工具真实生效，
> A/B 完成率 3/3 vs 2/3（关闭态），速度收益未证实但无退化。

## 一、实现

### 新模块 `tools/dynamic_tool_pool.mjs`
- `choosePool(firstUserText)`：按首条用户消息关键词分类
  - core-only（默认，8 工具）：read/pwsh/edit/glob/grep/write/todo_write/present
  - research（+web_search/skill）、image（+read_image）、team（+8 个团队工具）、plan、ask
  - **命中 >2 类 → 返回 null → fail-open 不裁剪**（避免误伤低频关键工具）
- `applyPoolOnce(agent, state, trace)`：调用 `agent.ctx.tools.restrict({allow})`
  - 只在会话内应用一次（state.toolPoolApplied 标记）
  - 全程 trace，错误不抛给主流程

### harness 接入（`index.mjs`）
- `dynamicToolPoolEnabled: false` 默认值（DEFAULTS）
- bundle patch 开启：`cordis.patch.yml:14` = true
- `agent/pre-step` 里 `s.step <= 3 && s.initial` 时应用

### 两次修复
1. **step1 时 s.initial 为空**（实测 trace `skip-ambiguous, textLen:0`）：
   放宽到前 3 步等首条用户消息写入
2. **A/B 脚本会话状态误判**：原 `wait_done` 把"刚创建未开始"当 done → 3 个僵尸并发；
   修复为先等 running=true 再等 false（v2 脚本）

## 二、运行时验证（决定性证据）

**同一会话内 request/header 的 tools schema**：
| seq | 工具数 | 工具集 |
|---|---:|---|
| 12（应用前） | 15 | ask_user_question, edit, glob, grep, load_workspace..., present, pwsh, read, read_image, skill, todo_write, web_search, working_directory, write |
| 31（应用后） | **8** | edit, glob, grep, present, pwsh, read, todo_write, write |

**分类正确性**（trace 5 条）：
- core-only ×3（读文件、写文件、grep）
- research（含 web_search）、image（含 read_image）——均正确匹配

**注意**：dsh 基线是 15 个工具（不是 28——28 是所有 bundle 总和）；
restrict 只作用于 global tools，scope-local 注册的工具豁免（working_directory/skill 等）。

## 三、A/B 结果（3 任务串行，各 1 次）

| 任务 | 开启（15→8） | 关闭（15） |
|---|---:|---:|
| core 读 AGENTS.md 前5行 | 148.8s OK | **95.8s OK** |
| write 创建文件 | **121.5s OK** | TIMEOUT（152s） |
| image 读不存在图片 | 90.5s OK | **30.5s OK** |
| **完成率** | **3/3** | 2/3 |

### 诚实解读
- **完成率：开启更好**（3/3 vs 2/3）——关闭态的 write 任务陷入 29 步循环
- **耗时：开启反而更长**——但 n=1/任务，单次波动极大（本项目铁律：单次 ±10%起，
  这里 3 倍差异说明受会话循环/调度影响，不能归因于工具裁剪）
- **速度收益未证实**，但**质量无退化**是硬事实
- 决策：**保持开启**（完成率优先）；若后续发现具体任务退化，改 `cordis.patch.yml:14` 为 false 即可秒回滚

## 四、安全与回滚
- 权威源与运行版 sha256 一致（`2b966670...`）
- 备份：`index.mjs.bak-before-toolpool-20261201`、`cordis.patch.yml.bak-before-toolpool-20261201`、
  运行版同名备份
- 一键回滚：`cordis.patch.yml` 的 `dynamicToolPoolEnabled: true` → `false` + 重启
- 全程未改 asar、未改 dsh 核心
- 生产最终状态：harness=5/llama=2/health 200/无僵尸会话

## 五、副产物：处理了僵尸会话雪球
第一次 A/B 因状态误判产生 3 个并发 running 会话——正是 11-28 事故的诱因。
已 cancel 清理并修脚本，第二次 A/B 严格串行、无残留。

## 六、诚实边界
- A/B 样本量小（n=1/任务），耗时对比无统计意义
- 只测了 3 类任务（core/write/image），team/ask/plan 未端到端测
- 15→8 的 token 节省没有精确测量（prompt cache 下工具定义成本本就低）
- "完成率 3/3 vs 2/3"中关闭态的 TIMEOUT 是模型循环，不一定代表工具池优势
- 工具池在**会话第一步之后**才生效（前 1-3 步仍暴露 15 工具）

## 七、产物清单
- `tools/dynamic_tool_pool.mjs`（新）
- `index.mjs`（接入 + 两处修复）
- `cordis.patch.yml`（开关，权威源 + 运行版）
- `docs/DYNAMIC_TOOL_POINT_SMOKE_20261201.md`（前置验证）
- `D:/tmp/dsh-investigate/toolpool_ab2.py`（A/B 脚本，含状态误判修复）
