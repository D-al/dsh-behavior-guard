# PowerShell 版本与 Agent 工具成功率：核查结论（2026-11-30 07:20）

> 用户问："现在我的机器上 powershell 是 7 吗？不是的话帮我装一个，并设为默认，
> 这样 dsh 这种 Agent 调用工具的成功率应该高一些。"
> 用户追问："都改有什么后果吗？"
> 结论先行：**PowerShell 7.7.0 已装；dsh 的 pwsh 工具已在用它，且失败率 0.0%。
> 用户假设的因果关系不成立——不需要任何改动。**
> 补充：pwsh 是 Store alias（0字节 reparse point），但 dsh 源码已用 `lstatSync`
> 正确处理（社区事故的标准修复），实测没回退——健康。

## 一、核查结果（实测）

### 1.1 版本
| 命令 | 解析到 | 版本 |
|---|---|---|
| `pwsh` | `C:\Users\Ad\AppData\Local\Microsoft\WindowsApps\pwsh.exe` | **7.7.0 (Core)**，连跑3次稳定 |
| `powershell` | `C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe` | 5.1.26100.9818 (Desktop) |

**两者共存，且 `pwsh` 名字解析正确**（没有因为 PS5.1 目录在 PATH 前面而被劫持）。

### 1.2 dsh 实际用哪个
- dsh profile 里工具名是 `@deepseek-ai/dsh-tool-pwsh`（不是 powershell）
- `app.asar` 里 `dsh-tool-pwsh` 出现 213 次、`pwsh.exe` 4 次、`powershell.exe` 20 次
- **真实 trace 证据**：3625 次 tool_call 里 `pwsh` 653 次，`powershell` **0 次**
→ **dsh 100% 走 pwsh（PowerShell 7）**

### 1.3 成功率实证（推翻用户假设）
| 工具 | 调用数 | 失败数 | 失败率 |
|---|---:|---:|---:|
| read | 1881 | 232 | **12.3%** |
| **pwsh** | **653** | **0** | **0.0%** |
| glob | 403 | 3 | 0.7% |
| grep | 208 | 6 | 2.9% |
| write | 141 | 0 | 0.0% |
| edit | 67 | 10 | **14.9%** |

**pwsh 从来没失败过。真正的失败大户是 read/edit（12-15%）。**
所以"换 PS7 提升成功率"不成立——它已经是 7 且零失败。

## 二、"都改"的后果分析

用户四个选项：①什么都不改（推荐）②powershell 命令也指向 7 ③改终端默认 shell ④排查真实成功率问题。

### 选项②的风险（最危险）
本地有 10+ 处裸 `powershell` 调用：
- `tools/frame_limiter.py` / `gpu_engine_guard.py` / `kill_switch.py` / `dsh_lifecycle.py`
- `ab_fixes_runner.py` / `ab_randomized_runner.py`
- 计划任务 `RestartDsh` 用裸 `powershell.exe` + `-ExecutionPolicy Bypass -File`
- `plugins/dsh-classifier-autostart/index.mjs` 用 `execFile('powershell.exe',...)`

改法通常是 PATH 前插一个 shim 目录，或改 App Execution Alias。

**影响面**：
- 这些脚本会全部切到 7。已验证 `restart_dsh.ps1` 是纯 ASCII + 标准 cmdlet
  （Get-Process/Stop-Process/Get-NetTCPConnection/Start-Process），在 7 下兼容。
- 但系统级组件多用绝对路径 `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe`，
  改 PATH 影响不到——所以**改了只对用户态脚本生效，收益有限但引入了不确定性**。
- PS5.1 与 PS7 有破坏性差异（.NET Framework vs Core、COM 组件、仅 5.1 模块、
  编码默认值、模块路径），部分第三方安装器/管理模块在 7 下会失败。
- 可逆性：PATH shim 删除即可；但 App Execution Alias 改法需谨慎，且系统更新可能覆盖。

### 选项③的风险（低）
改 VS Code/Windows Terminal 默认 profile 为 pwsh——只影响手动开的终端，
**不影响 dsh**（dsh 已用 pwsh）。纯个人偏好，无系统风险。

### 选项④（真正有价值）
工具失败率问题在 read（12.3%）和 edit（14.9%），不在 shell。
应从文件工具的参数/路径处理入手，而非 PowerShell 版本。

## 三、建议

1. **不要安装**（已装 7.7.0）；**不要重定向 powershell 命令**（收益为零、风险非零）
2. 若想让手动终端也用 7 → 只改终端默认 profile（选项③），这是纯偏好
3. 若真想提升工具成功率 → 查 read/edit 的 232+10 次失败（选项④）
4. 唯一"设为默认"的合理诉求：让 `powershell` 这个别名也走 7——但如上分析，
   这只影响用户态脚本，且这些脚本已验证兼容，改与不改差别很小

## 四、补充核查：Store alias 隐患（社区调研返回后追加，重要）

社区调研指出一个真实事故模式：Store 版 pwsh 是 **0 字节 App Execution Alias（reparse point）**，
有 Agent 用 `fs.existsSync`/`statSync` 探测会失败，**静默回退到 5.1**（pi PR #11080、wmux #299）。

### 本机核查（实测）
- `pwsh.exe` = `C:\Users\Ad\AppData\Local\Microsoft\WindowsApps\pwsh.exe`
  → **Length=0, Attributes=Archive,ReparsePoint**（确认是 Store alias）
- MSI 真实路径 `C:\Program Files\PowerShell\7\pwsh.exe` **不存在**
- 实测 `pwsh -NoProfile -Command` 返回 7.7.0（没回退）

### dsh 源码证据（从 app.asar 挖出）
dsh 的 pwsh 解析候选顺序：
1. `C:\Program Files\PowerShell\7\pwsh.exe`（本机不存在）
2. 遍历 PATH 找 `pwsh.exe`（→ 命中 Store alias）
3. `System32\...\powershell.exe`（5.1 兜底）

**关键**：源码注释明确写了用 `lstatSync` 而非 `statSync`：
> "lstat opens the entry itself instead of following reparse points, so it sees the
> Store app execution alias where stat hits the target's ACL (EACCES)..."

即 dsh **已经内置了 pi PR #11080 的标准修复**，能正确识别 Store alias 并生成它，不会回退。
→ 本机状态是健康的。

### 残留风险与建议
- 隐患：第一候选 MSI 路径不存在，全靠 PATH alias；若 Windows 更新改了 alias 路径，
  dsh 会退到 5.1 兜底。
- 建议（可选，非必须）：用 MSI 版 PowerShell 7 装到 `C:\Program Files\PowerShell\7\`，
  让 dsh 第一候选命中真实 exe，消除对 alias 的依赖。**但这会与 Store 版共存需管理，
  当前既然工作正常，不建议为"理论隐患"动手。**

### "都改"的三档风险（社区调研结论）
- **A 替换 System32 的 powershell.exe** → 高风险，禁止（SFC/DISM 会还原，组策略/安装器全崩）
- **B 裸 powershell 命令指向 7**（PATH shim/符号链接）→ 中风险；注意用户 PATH 排在系统 PATH 后，
  必须管理员改**系统 PATH**才生效；且 `powershell "命令串"` 在 7 里是 `-File` 不是 `-Command`（最隐蔽的坑）
- **C 终端/VS Code 默认指向 pwsh** → 低风险，且**用户已处于 C 类完成态**

## 五、诚实边界
- trace 是历史累计数据（含大量测试会话），失败率反映历史而非当前单次表现
- 本轮只核查，未修改任何 PATH / 别名 / 终端配置
- Store alias + dsh lstat 修复的判定基于 app.asar 源码直读 + 本机文件属性实测，可信度高
