# 认知卸载"全做"：基于证据的修正版行动计划（2026-12-01 13:45）

> 用户："全做；工具面裁剪我记得做过，有没有动态工具池这种优化方法。"
> 本轮先做了严格盘点，**纠正了上一版评估的两处误判**，再给出可执行方案。

## 〇、两次误判与纠正（必须先说）

| 我上一版说的 | 真相（查证后） | 教训 |
|---|---|---|
| "工具裁剪完全没有" | ❌ 做过大量工作：全量证据（37会话/1959调用/前7工具95.7%）、S22 禁用入口拦截（行为测试5/5）、ADR-0028 用户已拍板三层原则 | grep 只看 harness index.mjs 漏了历史；用户记忆比我的粗查准 |
| "程序验收只在超时兜底" | ❌ `index.mjs:258-264` 明确：`verifyEnabled:true`、`presentGateEnabled:true`、`maxPresentGatePerSession:4`，2026-11-30 已升级为 present 交付前真实独立验收 | 基于旧记忆判断，没读最新代码段落 |

**元教训**：不只是"文档宣称≠代码生效"，还有"我的粗查≠代码实际生效"。
盘点必须先读运行版代码的相关段落 + 查历史决策，不能只 grep 关键词。

## 一、精确现状（7 维重新打分）

| 维度 | 现状 | 真实差距 |
|---|---|---|
| 语义推理交 35B | ✅ 已到位 | 0% |
| 确定性逻辑外包（35处纯规则） | ✅ 已到位 | 0% |
| 工具裁剪 | ⚠️ 静态治理已做（S22/ADR-0028），**dsh 不支持 per-step 动态切换** | ~80%（需换拦截层） |
| 思考预算动态化 | ⚠️ 代码有（DART双信号），但 **`adaptiveThinkEnabled:false` 从没验证开启过** | ~70% |
| 程序验收 | ✅ 已做（presentGate + verify_agent） | ~10% |
| Critic 跨模型族 | ❌ 同 35B 换 temperature | 100% |
| 精确值/算术外包 | ⚠️ 部分 | ~50% |

**L3 完成度重估：约 45-50%**（比上一版报的 30-35% 高——因为程序验收和静态治理都做过了）。

## 二、动态工具池调研结论（回答用户问题）

### 有，而且和我们的三层治理几乎一一对应

1. **Anthropic Tool Search Tool**（2025，产品化）：
   `defer_loading:false` 核心常驻 / `true` 按需发现；134K→8.7K token（-85%）；
   **Opus 4 工具选择 49%→74%**。官方点名"相似名工具是主要失败源"= 我们的描述碰撞。
2. **ToolScope**（arXiv:2510.20036）：诊断法 `gte-large` 编码 description + cosine>0.82 圈候选 +
   LLM 判等价 → 聚类。**消融证明"消除重叠"贡献 +22%，rerank 只 +1%**。
   → 我们不改"合并"改"补触发条件"。
3. **ToolDec**（arXiv:2310.07075，开源）：从 schema 构建 FSM/trie，
   **tool name 被硬性限定在候选集，语法错误 100% 消除**，开销 <0.1%。
   → 禁用工具物理不可生成，11 次违规可归零。
4. **两阶段 K=15 最优**（arXiv:2610.31483）；**自适应 K**（BoR，arXiv:2605.24660）：
   平均只展示 7 个达 90.3% coverage，固定 K=5 难题召回 0%，自适应找到 16.7%。
5. **反例**：别微调 retriever（source collapse 94.7%→0.7%）；固定小 K 静默杀死难题；
   K>20 引入 distractor；位置偏好存在需轮转。

### 但我们的架构约束（决定性）
ADR-0028 已调研：**dsh 工具面由启动期 bundle 决定，不支持 per-step 动态切换**；
ToolDec 约束解码要改 dsh 采样层。两者都要改"dsh 自己运行所依赖的东西"——
项目里反复踩过这种改法导致当场自毁（5起事故共同模式）。

## 三、"全做"的可行方案（按安全边界分层）

### ✅ A 层：harness 侧能做（不改 dsh，安全）

**A1 补触发条件（消歧）——最高 ROI，纯 prompt 工程**
- 离线诊断相似工具对（用本地 0.6B 或小embedding，不调外部）
- 对高相似簇补 `USE WHEN / DO NOT USE WHEN / DISAMBIGUATION` 字段到 description
- 依据：ToolScope +22% 主要来自消除重叠；BiasBusters 证 description 扰动能 steer 选择
- 预期：ambiguous 62.5% → 75%（需 A/B 验证）
- 工程量：低-中（离线分析 + 改 prompt 构建处）

**A2 开启思考预算（DART 双信号）——已有代码，只改一个默认值**
- `adaptiveThinkEnabled: false` → `true`（第331行）
- 但**必须先验证**：注释明说"验证 token 下降后再开"，从没验过
- 风险：与中文思维链锚点机制冲突（锚点是质量防线）
- 决策：先做 A/B（开 vs 关，看 token 下降 + 质量不退化），再决定

**A3 约束解码软实现**
- dsh 不支持改采样层，但 harness 已有 `constrainedJsonEnabled`（response_format json_object）
- 可探索：在 Critic/审计的 LLM 调用里已经用了 constrained JSON——把这个能力复用到工具选择提示
- 无法物理屏蔽禁用工具名，但可在 steer 里明确"候选集提示"

### ⚠️ B 层：需要用户明确授权改 dsh 运行依赖（高风险，不建议本轮做）

- B1 真·per-step 动态工具面（改 dsh bundle 机制）
- B2 ToolDec FSM 约束解码（改 dsh 采样层）
- 这两个能拿到论文里的全部收益，但要改 dsh 自身——历史上导致当场自毁

## 四、执行建议
1. 本轮做 A1（补触发条件消歧）+ A2（思考预算 A/B）——都在 harness 侧，安全
2. B 层列为实现方案 + 风险说明，等用户明确授权再动
3. 生产配置全程可回滚（改默认值 + 重启，回退改回）

## 五、诚实边界
- A1 的"补触发条件"收益是基于 ToolScope/BiasBusters 的外推，本机未验证
- A2 开启可能与中文思维链锚点冲突，必须 A/B
- 调研里 Anthropic "retrieval failure disguised as instruction failure" 原句未找到一手出处，不引用
- dsh 架构限制来自 ADR-0028 当时的调研，可能随 dsh 升级变化，实施前需复核
