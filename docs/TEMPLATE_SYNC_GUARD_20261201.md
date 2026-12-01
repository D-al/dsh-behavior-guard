# Template 三副本漂移守卫（2026-12-01 16:40）

> 用户："处理，把我们的改进放进去"——指 setup/install 脚本漂移问题。

## 一、问题定位

### 1.1 两个 install 脚本方向相反（设计本身自洽）
- `install.ps1` / `install-restore-config.ps1`：**仓库 → 本机**（开箱/恢复）
  - `install-restore-config.ps1:97` 已包含 `chat_template_zh.jinja → bench/` 映射
- `sync.ps1`：**本机 → 仓库**（日常改动回写）
  - `sync.ps1:78` 从 `bench/chat_template_zh.jinja` → `config/`

**结论**：脚本方向没错，是**我的工作流绕过了脚本**（直接双写两边）。
真正缺的是**守卫不覆盖 template**——漂移不会被发现。

### 1.2 consistency_guard.py 的盲区
`config/GUARD_MANIFEST.yaml` 的 `key_files` 只有 `index.mjs` 等仓库内文件，
**没有 `chat_template_zh.jinja`**——它在 `bench/`，不在 runtime node_modules 里，
守卫的三处对比模型（remote/authoritative/runtime）覆盖不到。

这正是 2026-12-01 早些时候"以为锚点已移除实际仍在"误判的根因。

## 二、修复：新增 `tools/template_sync_check.py`

检查三处 + llama 命令行：
| 检查项 | 路径 |
|---|---|
| A-repo | `dsh-behavior-guard/config/chat_template_zh.jinja` |
| B-bench | `D:/Brain/workspace/bench/chat_template_zh.jinja` |
| C-runtime-file | `D:/WorkBuddyWorkSpace/.../bench/chat_template_zh.jinja` |
| llama cmdline | 从进程 `--chat-template-file` 参数解析，校验指向 C |

退出码：0=一致 / 1=漂移 / 2=守卫自身错误。

### 验证
- 正常态：PASS，三处 sha 均 `f42e0059...`，llama cmdline 指向 C ✓
- 故意漂移（追加一行到 B）：**FAIL + exit=1**，报 `DRIFT: A=..., B=27843c77..., C=27843c77...`
- 恢复后：PASS

### 踩坑：PowerShell 输出编码
第一次实现用 `subprocess.run(text=True)`，PowerShell 5.1 中文路径输出 GBK →
`UnicodeDecodeError`。修复：改用 `capture_output=True` + 手动 `decode('utf-8', errors='replace')`。

## 三、挂进门禁
`tools/run_all.sh` python 段加：
```bash
run_test "template-sync" "$PYTHON \"$ROOT/tools/template_sync_check.py\""
```

## 四、连带修复：rulepack pin
run_all.sh 受 rulepack 保护（digest pin）。改动后 guard FAIL：
```
digest 45b81aaa6020c42a != pinned 5ffc9807fc74b4f7
```

### 关键细节：digest 必须 LF 规范化
`rulepack_guard.py:35` 的 `sha256()`：
```python
return hashlib.sha256(Path(path).read_bytes().replace(b'\r\n', b'\n')).hexdigest()
```
Git 提交时 CRLF→LF，所以 pin 必须写 **LF 规范化后的 digest**（= git blob digest），
不是工作区原始字节 sha。

第一次我写了工作区 sha（`14b24c25`）→ 仍 FAIL；改成 `45b81aaa` → PASS。

manifest 原文规定"变更须经维护者审核+更新manifest+commit"——
用户已授权"全做"，更新时注明了来源：`2026-12-01: 加入template-sync门禁; digest按LF规范化`。

## 五、当前状态
- 三副本 sha 一致：`f42e0059...`（template）、`ce9b191d...`（index.mjs）、`bad3ed2b...`（dynamic_tool_pool.mjs）
- template-sync 守卫 PASS（正常态 + 漂移态均验证）
- rulepack PASS
- 所有改动已 commit + push

## 六、诚实边界
- B-bench 和 C-runtime-file 实际是同一文件（两个路径指向同目录），
  所以"三副本"实为两处物理文件 + 一个命令行指针
- 守卫只查 sha，不查语义（比如 template 内容改了但两边都改了 → PASS，正确）
- install.ps1 的方向没改——用户若手工只改一边，sync/install 仍会覆盖，
  但守卫会在下次门禁时报警
- CHANGELOG 版本头（2.27.14）与 package.json（2.26.6）历史不一致，
  本轮未擅自改版本号语义

## 七、产物
- `tools/template_sync_check.py`（新）
- `tools/run_all.sh`（加门禁）
- `bench/rulepack/manifest.json`（pin 更新，LF digest）
- commits: `6edf9b9`（守卫+pin）、后续 fix commit（LF digest）
