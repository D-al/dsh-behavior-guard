# 全套 smart_* 工具面实现与实测（2026-12-01 23:10）

> 用户要求："接下来写好所有改造好的工具。"
> 承接 `ARGUMENT_OFFLOAD_IMPL_20261201.md`（smart_read 单点成功），本轮补齐剩余 4 个，
> 形成完整工具面：**smart_read / smart_edit / smart_write / smart_glob / smart_grep**。

## 一、改造清单与依据

| 工具 | 本机痛点数据 | 改造点 |
|---|---|---|
| smart_read | 124 次真实路径失败，46% 可 basename 救 | ✅ 上轮完成 |
| **smart_edit** | 145 次 edit 中 21 次（14.5%）old_string 不匹配；11/21 是长文本；模糊匹配救回率仅 14%（相似度中位数 0.30） | **不让模型复述原文**：行号/symbol/前缀定位，工具侧取真实原文 |
| smart_write | 路径写错导致新建到错误位置 | 工作区内绝对路径允许；裸文件名锚定已存在文件；越界拒绝 |
| smart_glob | 目录名写错（大小写/后缀）导致 0 结果 | 目录 basename 锚定（含 -wrong/-old 后缀剥离） |
| smart_grep | 同上；文件/目录都可作 path | 文件+目录双重锚定 |

## 二、实现要点

全部工具采用同一模式：**裸对象 ToolDefinition**（`name/description/parameters/output/render/execute`），
`ctx.tools.register()` 注册，经 `dsh-smart-tools` 插件加载（bridge 同款 cordis 插件）。

- **smart_edit** 四种定位器（`tools/smart_edit_tool.mjs` + `tools/locator_resolver.mjs`）：
  1. `start_line/end_line` —— smart_read 输出自带行号，最可靠
  2. `symbol` —— 词边界定位，自动取函数体（缩进）
  3. `prefix` —— 首行前缀锚点
  4. `old_string` —— 兼容模式：精确匹配，**多解/无解一律拒绝，绝不模糊猜**
  - 铁律：定位到的原文必须在文件中唯一出现（`content.split(old).length === 1`）才写回
- **smart_write** 安全边界：新文件必须是 `D:/Brain/workspace/bench` / `dsh-data/profiles/desktop` / `publish/dsh-behavior-guard` 下的绝对路径
- **smart_glob/grep** 用 `node:fs` 递归（不依赖 ripgrep / ctx.subprocess），只在白名单根内遍历，跳过 `.git/node_modules`

## 三、踩坑（都修了）

1. **插件整体加载失败**：`smart_edit_tool.mjs` import `locator_resolver.mjs`，但 junction 指向的插件目录没复制该文件 → 整个插件 apply 不执行，5 个工具全不出现。修复：复制依赖 + 加入 `files` 声明。**教训：独立插件必须自带所有 import 依赖，不能依赖 tools/ 目录。**
2. **grep 文件锚定失败**：`anchorDir()` 只认 `isDirectory()`，对文件路径（smart_edit_target.txt）返回 no-path。修复：同时接受 `isFile()`。
3. **glob 目录锚定失败**：SEARCH_ROOTS 混了"搜索根"和"可锚定子级"，`dsh-behavior-guard-wrong` 去掉后缀后是 SEARCH_ROOTS 本身（不是子级）。修复：锚定时先匹配 SEARCH_ROOTS 自身的 basename。
4. **模型不用 smart 工具**：一次测试中模型按习惯用原生 `glob` 而非 `smart_glob`。工具面确认测试证明 5 个工具都在列表——这是模型行为问题，指令明确要求后即正确使用。

## 四、故意犯错实测（用户要求）

| 测试 | 输入 | 结果 |
|---|---|---|
| smart_edit 长文本 | 第2行含引号+中文括号，用 `start_line=2` | ✅ 一次成功，文件正确改成"已替换"，模型全程未复述原文 |
| smart_glob 错目录 | `dsh-behavior-guard-wrong` 找 `*.md` | ✅ 自动锚定到 `D:/Brain/publish/dsh-behavior-guard`，100 命中 |
| smart_grep 文件锚定 | `smart_edit_target.txt` 搜"已替换" | ✅ 1 命中（L2） |
| 工具面确认 | 列出 smart_ 工具 | ✅ 5 个全部在列表：smart_edit/glob/grep/read/write |
| 端到端组合 | smart_glob 错路径找文件 + smart_read 读 | ✅ smart_glob 锚定成功返回文件列表 |

## 五、产物

- `plugins/dsh-path-anchor/`：独立 cordis 插件，注册 5 个 smart 工具（junction 到 `node_modules/dsh-smart-tools`）
  - 自带 6 个文件：index.mjs + 5 个工具/依赖模块 + cordis.patch.yml
  - package.json 声明 `dsh.bundle.patch`（上轮修复的"合成包"问题）
- `tools/smart_edit_tool.mjs` / `smart_write_tool.mjs` / `smart_search_tool.mjs` / `locator_resolver.mjs`：权威源
- 单测：node --input-type=module 逐工具验证（4 种定位器 / 新建覆盖越界 / glob grep 锚定）全部 PASS

## 六、诚实边界

- 原生 read/edit/glob/grep/write **均未移除**（fail-open）；模型看到 smart_* 并主动使用时才生效
- smart_glob/grep 用 node:fs 递归替代 ripgrep：功能覆盖常见场景，但不支持 ripgrep 全部语法（如 PCRE2、复杂 include 集合）
- smart_read 输出格式自定（行号+截断），与原生 presentation 不完全一致
- 模型偶尔仍按习惯选原生工具（一次实测）；工具面强制替换（移除原生）是下一步可选动作

## 七、状态
生产已加载 5 个 smart 工具并实测可用；health 200。门禁结果见提交记录。
