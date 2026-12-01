# 投机解码长度（nmax）扫描与"GPU 先算一整句话"设想验证（2026-12-01 11:00）

> 用户问："投机解码的长度是否还有优化空间？让 GPU 在等 CPU 的时候先算一整句话。"
> 结论：**设想的机制不成立（draft 也走 CPU 专家，且 draft→verify 串行），
> 但长度确实还有空间——20K 长上下文下 nmax10 比 nmax3 快 8.8%（交叉验证），
> 短上下文 nmax3 略快。最优长度依赖上下文长度。**

## 一、用户设想为什么机制上不成立（源码实证）

调研 agent 实读 `common/speculative.cpp` + `src/models/qwen35moe.cpp`：

1. **MTP draft 不是轻量 LM head，是完整 MoE FFN 层**
   - `qwen35moe.cpp:112` 注释："looks like a full-attention decoder block with MoE FFN"
   - `qwen35moe.cpp:639-675`：draft graph 构建 `build_moe_ffn` + shared expert + sigmoid gate
   - 是 1 层完整 256 专家 top8（0.84B 参数），不是 40 层 trunk，但**专家仍在 CPU**
2. **draft → verify 串行**，不会与 CPU 等待重叠（`speculative-simple.cpp:226-238`）
3. **verify 批不摊薄专家读取**：每 token 路由不同专家，`ggml_mul_mat_id` 逐行 gemv
   （`repack.cpp:4852-4916`）；N=9 时 72 个专家槽期望 58 个唯一专家，复用有限
4. 加 MTP 头不可行：`qwen35moe.cpp:524` 硬断言 `n_layer_nextn==1`

**所以"GPU 在等 CPU 时先算一整句话"的物理前提不成立——draft 本身就在抢 CPU。** 收益不来自这里。

## 二、真正的收益来源：高 acceptance 摊薄固定开销

- 实测 acceptance（`/v1/completions` 的 `timings.draft_n_accepted/draft_n`）：
  - **nmax3：96.4%**（draft 56 / accepted 54）
  - **nmax10：89.7%**（draft 68 / accepted 61）
- 源码理论假设 α=0.8 得出"nmax≥5 边际为负"——**但本机 α 高达 0.90~0.96**
- 重算：nmax10 每轮产出约 6.5 token vs nmax3 的 2.77（×2.3），
  而 verify 行数 4→11（×2.75）——接近线性，固定开销被摊薄
- 这解释了为什么历史结论（基于 α=0.8 假设和旧版本）不适用于当前状态

## 三、本机实测曲线（20K prompt，5次中位）

| nmax | decode t/s | total_s | 备注 |
|---:|---:|---:|---|
| 1 | 25.79 | 21.03 | |
| 2 | 28.71 | 20.10 | |
| 3（当前生产） | 28.59 | 19.93 | |
| 5 | **31.92** | 19.08 | 4 次完整样本极一致 |
| 7 | 31.03 | 19.33 | |
| **10** | **33.19** | **18.91** | 峰值 |
| 16 | 30.48 | 19.40 | 开始下降 |

显存：nmax16 时 7756 MiB（余量 432 MiB），与生产安全线一致；无 CUDA/OOM 错误。

### 交叉验证（>10% 差异必须反向验证）
首轮 nmax10 vs nmax3 = +16%，怀疑漂移。重测（ABBA 顺序，各 7 次）：
- nmax3 复测：**30.07**（首轮 28.59，跨轮漂移 +5%）
- nmax10 复测：**32.71**（首轮 33.19，稳定）
- **真实收益 +8.8%**（不是 16%）

### 短上下文（2K）反向验证
- nmax3 = 31.93 t/s
- nmax10 = 30.81 t/s
- **短上下文 nmax3 略快 3.6%**——最优长度依赖上下文

## 四、质量验证（parity）
用 TIR-A 的 64-token greedy parity 工具（`mtp_parity.py`，4 prompt）：
- nmax10 vs 基线（MTP off）：分叉 1/4（prompt0 第32字符）
- **与 nmax3 的分叉完全相同**（位置一致、文本长度一致 304/249/251/185）
- 结论：延长 draft 到 10 **没有恶化数值质量**

## 五、决策
**生产暂保持 nmax3**，理由：
1. 收益 8.8% 真实但不大，且只在长上下文成立（短上下文反而慢 3.6%）
2. 需要改 `.env.llama` + 重启（历史踩过"CLI 覆盖 preset"的坑，改对地方才行）
3. 未测工具调用场景的 parity（虽然文本 parity 一致）

**若用户决定切换**：改 `.env.llama` 第 293 行 `LLAMA_35B_NMAX=3` → `10`，
重启后验证 health + acceptance + 工具调用基准。回滚只需改回 3。

## 六、诚实边界
- 只测了 2K/20K 两档，未测 60K/96K（更长上下文可能 nmax10 优势更大）
- parity 只 4 prompt，样本小；但 nmax10 与 nmax3 分叉完全一致，相对风险为零
- 未测 nmax 8/9/12（峰值可能在 8-12 之间，10 是测过的最优点）
- 源码调研基于 α=0.8 的理论与实际 α=0.96 不符——**理论模型在实测面前失效**
- 收益机制推断（摊薄固定开销）based on acceptance 数据，未做逐阶段 profile

## 七、产物
- `start_nmax_server.py`：nmax 参数化启动脚本
- 工具：mtp_parity.py（复用）
- 服务已恢复：harness=5/llama=2/VRAM 7349
