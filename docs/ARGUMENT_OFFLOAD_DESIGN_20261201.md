# 工具参数外包设计（2026-12-01 20:30）

> 用户："我们有什么手段可以帮35B精准实现它想要的参数填写吗？把这部分能力全部外包了，哪怕上专用小模型"
> 补充："还有填错oldstring那种情况"
>
> **核心结论**：外包可行，但**主力不是小模型，是"引用 + 锚定 + 验证"**。
> 本机数据证明两类错误的成因完全不同：路径错是"目录段写错"（46% 可救），
> old_string 错是"逐字复述长文本失真"（相似度中位数 0.30，模糊匹配救不了）。
> 正确外包方式：**让 35B 输出"意图/引用"，不让 35B 输出"参数字面量"**。
> 小模型只配做歧义重排，不配做参数生成（BFCL v4 小模型 10–41%，CPU 1B 9–12t/s）。

## 一、本机数据：两类错误的真实形态

### 1.1 路径参数（read 2413 次）
- 排除 A/B 测试后真实失败 **124 次**
- **57 次（46%）可用"basename + 热点父目录 + stat 验证"直接定位**
- 成功路径高度集中：Top1 `D:/Brain/workspace/bench` 380 次，前 8 个父目录覆盖绝大多数
- 典型错误：`deEePSeeK-hArNess\...\seARCH.html`（目录段乱）、
  `critbank.json`（只给 basename）、`p/bench/critbank.json`（前缀体系错）
- **成因**：35B 凭记忆手打绝对路径，丢/错目录段；不是"想不出路径"

### 1.2 old_string（edit 类 145 次）
- 失败 **21 次 = 14.5%**（比路径错误率高一倍多）
- **11/21 是长文本（>200 字符）**，大量带引号、多行、中文括号
- 典型：`if (fallback) fallback.display: 'flex';`（漏字/串字）、
  critbank.json 的 1110 字符块连错 2 次
- **模糊匹配救援率仅 3/21（14%）**，相似度中位数 **0.30**
- **成因**：让模型逐字复述长原文——它做不到，且事后模糊匹配也救不回

## 二、外部调研硬数据

| 方案 | 数据 | 来源 |
|---|---|---|
| Tool Use Examples（参数示例消歧）| 复杂参数处理 **72%→90%** | anthropic.com/engineering/advanced-tool-use (2025) |
| Tool Search（schema 按需加载）| token −85%，成功率 49%→74% | 同上 |
| MCP `completion/complete` + resource URI | 把路径变成**引用**而非字符串 | modelcontextprotocol.io/spec 2025-06-18 |
| BFCL v4 小模型整体 | **10–41%**（远低于大模型）| gorilla.cs.berkeley.edu/leaderboard 2026 |
| DTDR（小模型 + 检索/硬掩码）| 远胜原始 few-shot | arxiv.org/html/2512.17052v1 (2025) |
| CPU Q4 延迟 | 1B ~9–12 t/s、3B ~5–6 t/s | home-llm Performance.md |
| CaLM（小验证器 + 大生成）| +1.5–7% | arxiv.org/html/2406.05365v2 (2024) |

**推论**：小模型单干参数生成 = 10–41% 准确率 + 秒级延迟，不如确定性方案。
小模型做**验证/重排**才有价值（CaLM）。

## 三、分层外包架构（L0–L5）

```
L0  schema/示例消歧       【规则】参数名/类型/enum，Tool Use Examples 思路
     收益: 参数名错误(本机仅0.18%)  成本: 0  延迟: 0
     ↓
L1  引用化（关键层）       【规则】不让 35B 手打参数字面量
     · 路径: @mention 式候选 ID / MCP resource URI（file:// 引用）
     · old_string: 用"定位器"代替原文——行号 / symbol / 首行锚点 / JSON path
     收益: 消除本机的两大错误根源  成本: 中  延迟: 0
     ↓
L2  确定性解析+锚定        【规则】引用 → 真实参数
     · workspace 后缀锚定、basename+热点目录、stat 唯一性验证
     · 模糊路径 rescue（ENOENT 触发，绝不发明路径）
     · old_string: 行号/symbol 精确定位原文（executeReadOnly）
     收益: 路径 46% 可救  成本: 中  延迟: <10ms
     ↓
L3  历史/参数缓存检索      【规则】从会话历史复用上次成功的参数
     收益: 重复场景  成本: 低  延迟: 0
     ↓
L4  歧义重排（可选小模型）  【小模型 <3B】仅当 L2 多解时，输出候选 ID（不生成字符串）
     收益: CaLM +1.5–7% 量级  成本: CPU 3B 5–6t/s ≈ 秒级  延迟: 可接受
     ↓
L5  规则验证 + 失败回问     【规则】stat/行内容校验，失败把候选列表回给 35B 选
```

### 为什么 L4 才上小模型
- 35B 的错误是"生成精确字面量"能力不足；小模型在这项上更差（BFCL 10–41%）
- 小模型擅长的是**从给定候选里选一个**（分类/重排），不是凭空生成
- 严格约束：小模型**只输出候选 ID**，输出字符串等于把 35B 的问题缩小重演

## 四、35B 侧的接口改造（核心）

### 4.1 路径：禁裸绝对路径，改引用
- 系统提示层：禁止 35B 输出 `D:/...`/`C:/...` 裸绝对路径
- 让它输出：`@file:critbank.json` 或 `@sym:C001` 或 `file://workspace/critbank.json`
- harness 在 `tools/pre-execute` 把引用解析成真实路径（L2），stat 验证唯一解
- 多解 → 把候选列表作为 deny reason 回给 35B 选（L5）

### 4.2 old_string：禁复述原文，改定位器
- 让 35B 输出 `{file, locator}` 而非 `{file, old_string, new_string}`
- locator 四选一（按可靠性排序）：
  1. **line_range**（行号，最可靠）：`{"start":12,"end":15}`
  2. **symbol**（函数/变量名 + LSP 定位）
  3. **first_line_prefix**（首行前 40 字符锚点）
  4. **json_path**（`$.items[0].scenario`）
- harness 用 `executeReadOnly` 按 locator 从真实文件取出 old_string 原文（L2），
  再执行替换——**35B 全程不碰 old_string 字面量**

### 4.3 依赖的工具面
- `executeReadOnly`（已有，`buildHealCtx` 在用）
- `tools/pre-execute` hook（已有，读守卫在用）
- 文件索引（L1）：从 8 个热点父目录建 basename→路径 索引，mtime 失效
- LSP（可选）：symbol→位置

## 五、落地优先级与决策

| 层 | 决定 | 理由 |
|---|---|---|
| L0 schema/示例 | 做（低成本）| 参数名错误仅 0.18%，够用 |
| L1 引用化 | **核心，先做** | 从根上消除两类错误，不需小模型 |
| L2 确定性解析 | **核心，先做** | 路径 46% 可救、old_string 定位器精确 |
| L3 参数缓存 | 二期 | 收益待验证 |
| L4 小模型重排 | 暂不上 | 本机无多解痛点；BFCL 数据不支持 |
| L5 验证回问 | 跟 L2 一起做 | 失败降级必需 |

## 六、诚实边界
- old_string 的"定位器接口"需要 35B 配合改行为——**这又回到"引导模型"的老问题**，
  今天已证伪锚点引导。但区别：这里改的是**工具 schema/接口**（强制），不是靠提示词劝说
- 引用化需要改 dsh 的 tool schema 或 harness 的 pre-execute——工程量大
- L4 小模型数据来自通用 benchmark，本机场景无实测
- 路径 46% 救援率基于历史失败样本，真实分布可能变化

## 七、与今日其他结论的关系
- 今天证伪"锚点引导模型判断"——但那是**软引导**；本方案是**接口强制**，不同
- 今天证伪 TinyToolRouter 生成参数——本方案不用小模型生成，只做可选重排
- 今天修的 read 守卫 bug——本方案的 L2 建立在能工作的 pre-execute hook 上

## 八、下一步（若用户批准）
1. 先做 L2 路径 rescue 原型（复用今天写的 `path_arg_rescue.mjs` 思路）
2. 做 L2 old_string 定位器原型（executeReadOnly + 行号定位），单测验证
3. 只有多解痛点出现时，才评估 L4 小模型
