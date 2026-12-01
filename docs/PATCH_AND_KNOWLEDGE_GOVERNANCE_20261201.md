# 补丁化 + 知识治理：三个问题的回答（2026-12-01 14:00）

> 用户三问：①涉及 dsh 的改动用补丁形式、升级时重打是否可行？
> ②项目文档是否过多导致总命中历史决策？③能否把重复确定的东西固化成常态表按需读？有无依据？

## 一、补丁化：可行，但要分层——不是所有改动都该打补丁

### 本机已有三个层次的先例（实证）
| 层 | 先例 | 升级重打方式 | 状态 |
|---|---|---|---|
| L0 配置 | `cordis.patch.yml`（dsh 官方声明式叠加补丁） | **不用重打**——在 `DSH_HOME` profile 里，应用升级不覆盖 | 自动生效，做 sha256 探针 |
| L1 插件 | harness `index.mjs` / 各插件 | 版本钉住 + git diff 补丁；`pnpm install` 后应用 | **有实战教训**：手拷被 pnpm 覆盖回 lock 版本 |
| L2 引擎 | autoparser 两行补丁（`bench/patches/autoparser-fix.patch`） | **人工重打 + 重编**（`install-restore-config.ps1:148` 有说明） | 文档化手工，无自动脚本 |
| L3 核心 | `app.asar` | 升级必失效，可能触发 ASAR 完整性校验 | **不建议** |

### 关键纠正：我上一轮说"动态工具池要改核心"是错的
ADR-0029（11-22）已从 asar 内官方 cookbook 证实：
- `ctx.tools.register` + fiber dispose = **运行时注册/注销工具，官方支持热替换**
- 不需要改 `app.asar`，走插件 hook 即可
- 但注意：ADR-0029 明确标注"本机 rc.3 未做 smoke test，官方文档可能领先版本"

### 可执行方案（用户的思路成立，但要加护栏）
1. **补丁权威源单一**：`D:/Brain/publish/dsh-patches/`，不放 pnpm store/node_modules（三副本教训）
2. **manifest 必填**：target_version / pre+post sha256 / apply_command / verify_probe / upstream_link / review_date
3. **fail-closed 升级**：staging profile 试打 → `git apply --check` → post sha256 → 语义探针（工具 schema 存在性）→ 才切生产
4. **静默失效检测**：文件名带版本、启动前批量 sha256、运行时探针读真实行为
5. **补丁 vs fork 阶梯**：≤数个 hunk 用补丁；需新 API / 跨多子系统 / 连续 2 次升级冲突 → fork/vendor + 退出条件

**结论**：动态工具池可走 L1 插件补丁；ToolDec 约束解码走 L2 引擎补丁（本机已有 entropy-observer-sampling.patch 先例证明采样层可改）。都不需要碰 asar。

## 二、文档过多：数据确认，但根因不是"多"

| 资产 | 数量 | 问题 |
|---|---:|---|
| `docs/*.md` | **139 份** | 持续膨胀 |
| 单日工作记忆 | **2306 行** | 什么都有，无索引 |
| `decisions/` ADR | **34 个** | 设计很好，但我没读 |
| `docs/history/tuning/DECISIONS.md` | 62 行 | 11-18 后没更新，藏太深 |

**两次误判的真正根因是三层断裂**：
1. 表存在但**我没有"先查表"这个动作**
2. 表藏太深（`docs/history/tuning/`），常规搜索不命中
3. 今天十几个决策只进工作记忆，没进表——下次查"工具裁剪做过吗"要在 2306 行里捞

最讽刺的证据：ADR-0029 在 11-22 就已经推翻了 ADR-0028 的"架构不支持"，**我 12-01 还在引用 ADR-0028 的过期结论**——连 ADR 索引都没查。

## 三、常态决策表：有充分依据，而且已落地

### 理论依据（一手）
- **Nygard 2011（ADR 奠基论文）**："Large documents are never kept up to date. Nobody ever reads large documents, either." → 状态机 accepted/superseded，不删旧记录、不复用编号
- **Anthropic 上下文工程（2025-09）**："smallest possible set of high-signal tokens"；"just in time  approach 存 lightweight identifiers（file paths）按需加载"——**这正是"表存指针、明细留 docs"的官方表述**
- **Anthropic Agent Skills（2025-10）**：渐进式披露三级加载，启动只加载 name+description
- **Anthropic CLAUDE.md 官方**："target under 200 lines"；触发写入信号 = "Claude makes the same mistake a second time"——**正好对应我们的两次误判**
- **Cursor Rules 官方**："Reference files instead of copying their contents"
- **Chroma Context Rot（2025，18模型/194480调用）+ Liu 2023 Lost in the Middle**：长上下文注意力不均匀，塞满 2000 行记忆反而降准确率

### 已落地（本轮完成）
1. **新建 `docs/DECISIONS.md`**（常驻真相表，4 类共 15 行）：
   - 一、本轮误判纠正（D-001~004）：工具裁剪做过 / 动态工具池技术可行 / 程序验收已升级 / 四角色同模型
   - 二、引擎与模型结论（D-010~015）：物理层否决 / 算子否决 / 跨层预取否决 / nmax 否决 / MACaQ-R 否决
   - 三、核心铁律（D-020~024）：端到端验证 / 中文锚点 / 连续采样 / **外部 benchmark 核对三件事** / **先读表再下结论**
   - 每条带 Evidence 路径；无证据不得标 accepted
2. **AGENTS.md 加 3 行指针**（不改内容只加入口）：判断"X 做过没有"必须先读 `DECISIONS.md`，命中后按 Evidence 精准读原文，不得只 grep 局部或凭记忆
3. **不重写 2000 行记忆、不删 139 份文档**——全部保留为 Evidence 目标

### 防过期机制
- 只记"重复犯错两次"或"跨会话约束"的决策
- 结论变了：新增行 + 老行标 `superseded_by`（D-002 supersedes ADR-0028 旧结论）
- 本表 ≤200 行；明细留在 ADR/docs，用指针不用复制
- 真要强制"先查表"需 hook（Anthropic 官方明确 AGENTS.md 不是 enforced configuration）——暂不做，先靠纪律

## 四、一个诚实的反思

用户三问里有两问是在纠正我的工作方式：
- "工具面裁剪我记得做过" → 对，我误判了
- "是否能让重复确定的东西固定下来" → 对，而且项目早有 ADR 体系，是我没用

**我连续误判不是因为记性差，是因为缺少"决策前先查真相表"这个动作。**
这轮把它固化成规则 + 建表 + 加入口，正是"same mistake a second time"触发的写入。

## 五、产物
- `docs/DECISIONS.md`（新建，常驻真相表）
- `config/AGENTS.md`（加 3 行指针）
- `docs/PATCH_AND_KNOWLEDGE_GOVERNANCE_20261201.md`（本文）
- 调研报告：补丁化（本机先例 + patch-package/Yarn/Nix 业界实践）、知识治理（Nygard/Anthropic/Cursor/Chroma 一手依据）
