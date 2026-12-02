# 文档地图

> 按 **Diátaxis** 四分法组织：教程（怎么入门）→ 操作指南（怎么做事）→ 参考（是什么）→ 解释（为什么）。
> 再加两类本项目特有：**历史**（怎么走到这）和 **决策**（为什么这么定，不可变）。

## 一、入口层

| 文档 | 类型 | 职责 |
|---|---|---|
| **[../AGENT_BRIEF.md](../AGENT_BRIEF.md)** | **⭐唯一必读** | **11.3KB 决策速查：生产配置/16铁律/已证伪/优先级/已落地机制。读完它才按需读下面这些** |
| [../README.md](../README.md) | 入口 | 定位 + 路线骨架 + 导航（薄，不放细节）|
| [../TECH_TREE.html](../TECH_TREE.html) | 活视图 | 交互科技树：依赖/完成/ROI/上下游高亮 |
| [../ROADMAP_GRAPH.md](../ROADMAP_GRAPH.md) | 机器权威 | 状态/依赖/preconditions |

## 二、操作层（怎么做事）

| 文档 | 类型 | 职责 |
|---|---|---|
| [MANUALS.md](MANUALS.md) | 操作指南集合 | 一键开箱 / 生产参数 / 工具速查 / 论文速查 / 升级 / 故障排查 / 心智拼图 |

## 三、参考层（是什么 / 为什么）

| 文档 | 类型 | 职责 |
|---|---|---|
| [OPTIMIZATION_BACKLOG_20261125.md](OPTIMIZATION_BACKLOG_20261125.md) | **活文档/待办** | **优化方向 total backlog：四组深挖的已证伪/未验证/待95%验证方向 + 优先级总表** |
| [MISTAKE_BOOK_RESEARCH_20261127.md](MISTAKE_BOOK_RESEARCH_20261127.md) | 调研/设计 | **错题本可行性：Reflexion/ExpeL/ACE/ReasoningBank 论文实证 + 社区实现 + 项目 60% 骨架 + 可插拔可纠错设计 + P0-P5 落地路径** |
| [REFLECTION_RECALL_GAP_20261127.md](REFLECTION_RECALL_GAP_20261127.md) | 诊断/设计 | **主动反思回忆缺口：代码级证明 12 项机制全被动、工具注册 0 处、反思产物被丢弃；三条补位路线与反面证据** |
| [REFLECTION_TENDENCY_MEASURED_20261127.md](REFLECTION_TENDENCY_MEASURED_20261127.md) | **实测数据** | **35B 反思倾向：53 会话/1400 思维链，87% 会话有反思、44.7% 自我质疑、harness 注入激发 0%、反思后改参数 169:17——修正"不能依赖元认知"结论的适用范围** |
| [REFLECTION_OPTIMIZATION_RESEARCH_20261127.md](REFLECTION_OPTIMIZATION_RESEARCH_20261127.md) | 调研/优化 | **接住自发反思：论文 HVR 分流/监控控制解耦/倒U型整合/Top-1检索 + 社区 thinking 抽取器/人审闸门/时序前移 + P0-P3 优化清单** |
| [CAPABILITY_MISMATCH_AUDIT_20261127.md](CAPABILITY_MISMATCH_AUDIT_20261127.md) | 诊断/清单 | **能力错配：5类11会话级实证（做对被拦/验证没通道/回忆看不到/工具逼绕路/注入打断）+ P0三项已修** |
| [AB_REFLECTION_EXPERIMENT_20261127.md](AB_REFLECTION_EXPERIMENT_20261127.md) | 实验设计 | **反思 A/B 实验：三层开关、指标、自然实验数据、关键自我纠错（mining 从未回注）** |
| [AB_JUDGEMENT_METHOD_20261127.md](AB_JUDGEMENT_METHOD_20261127.md) | 实验方法 | **判优实验设计：动态开关同批次随机化、双指标、Holm+Fisher、指标变更声明** |
| [TOOL_ORCHESTRATION_MASTER_PLAN_20261202.md](TOOL_ORCHESTRATION_MASTER_PLAN_20261202.md) | **工具编排与确定性外包总体方案** | **意图→路由→编排→执行→治理五层闭环;三方调研(Less-is-More工具收敛-70%时间/ReWOO计划-证据解耦/LLMCompiler DAG并行-3.7x/Anthropic Tool Search 79.5→88.1%);12个可落地机制;整合正解A′=ctx.inject子fiber(主插件加export inject会重载fiber丢15+守卫状态);P0已修工具池白名单冲突+补56项回归测试** |
| [BFCL_THINK_DEEP_DIVE_20261202.md](BFCL_THINK_DEEP_DIVE_20261202.md) | **新旧300题思维链深度对比** | **思维链中位-13.1%(330题配对);复述schema行为7%→2%(-71%);兜圈子(写文件交付)消除(原生write卸载切断路径);耗时实测持平(33.6→32.1s,此前3倍是secs口径假象);思维链分配更合理(简单题-96%/复杂题+719%)** |
| [BFCL_FULL_COMPARISON_20261202.md](BFCL_FULL_COMPARISON_20261202.md) | **BFCL全量三类对比** | **94.0%→96.0% +2.0pp(修10退4);错题18→12;value_error 6例→0例(结构性);McNemar p=0.180不显著;函数名幻觉持平** |
| [BFCL_SCORE_AFTER_TOOL_SURFACE_20261202.md](BFCL_SCORE_AFTER_TOOL_SURFACE_20261202.md) | **BFCL标准化评分改造后复测** | **同30题配对 历史27/30(90%)→改造后30/30(100%);历史全量simple95/multiple95/parallel92/平均94%;纠正KR三态非标准化评分;修BFCL脚本硬编码node路径(22.22.2已失效→动态读current)** |
| [PARALLEL_TOOL_CALL_INVESTIGATION_20261201.md](PARALLEL_TOOL_CALL_INVESTIGATION_20261201.md) | **并行调用问题调查** | **证伪:13组并行压测零复现;原失败实为跨step串行偶发;源码toolSet快照机制分析;加WeakSet幂等保护防agent/created重复restrict** |
| [CAPABILITY_UNLOAD_VIA_TOOL_SURFACE_20261201.md](CAPABILITY_UNLOAD_VIA_TOOL_SURFACE_20261201.md) | **工具面=能力卸载突破点** | **restrict({deny})在agent/created的scoped ctx卸载原生5工具,端到端确认模型工具面已无read/edit/write/glob/grep;harness无inject收不到scoped事件→必须独立插件;粒度单工具/可逆/动态** |
| [SMART_TOOLS_SUITE_20261201.md](SMART_TOOLS_SUITE_20261201.md) | **全套smart工具面** | **5工具(read/edit/write/glob/grep)全部工具侧解析;smart_edit行号定位不碰原文(14.5%失败率源头解决);故意犯错实测长文本/错目录/文件锚定全一次成功;坑:插件必须自带所有import依赖** |
| [ARGUMENT_OFFLOAD_IMPL_20261201.md](ARGUMENT_OFFLOAD_IMPL_20261201.md) | **参数外包实现成功** | **独立插件注册smart_read工具面,故意犯错实测3类历史错误路径(纯文件名/错误前缀/丢目录段)全部一次成功;弯路:exec.arguments被dsh源码deepFreeze封死+deny补轮被否;插件格式坑:不要export default+需exports./package.json** |
| [ARGUMENT_OFFLOAD_DESIGN_20261201.md](ARGUMENT_OFFLOAD_DESIGN_20261201.md) | **参数外包设计** | **本机数据:路径失败46%可救(basename+热点目录)/old_string失败14.5%且模糊匹配仅救14%;L1引用化+L2确定性解析为核心,小模型仅L4歧义重排(BFCL 10-41%)** |
| [GUARD_AUDIT_20261201.md](GUARD_AUDIT_20261201.md) | **全守卫生效性审计** | **57开关/93kind审计:又修2真bug(pathMissing全文件只读取从未赋值死代码/sessionId.slice(0,8)得到session-无法归因)+排除熔断误报(open后会话直接结束);门禁81/23** |
| [READ_GUARD_ROOTCAUSE_20261201.md](READ_GUARD_ROOTCAUSE_20261201.md) | **读守卫失效根因** | **查到底:两个确定性bug——trail取最后call导致fp0空(trace铁证nm=read但fullArgs空)+hash口径错(159组134组不稳定因offset/limit);已修toolCallId精确关联+复合键;端到端受35B路径错误干扰未完成** |
| [STATIC_PREFETCH_AB_20261201.md](STATIC_PREFETCH_AB_20261201.md) | **静态预取A/B实测** | **真实重复读1230次(critbank506分散182会话);trace里164次全是假数据;预取摘要A组3步glob探测vs B组2步一次read;有效但样本小,默认关opt-in** |
| [PARAM_OFFLOAD_ANALYSIS_20261201.md](PARAM_OFFLOAD_ANALYSIS_20261201.md) | **参数卸载数据验证** | **全量5128结果:真参数错误仅6%(参数层0.18%),1/3失败是dsh栈溢出bug;Windows大小写不敏感使路径纠参无场景;path_arg_rescue写了不接;真正可做是确定性静态预取摘要(164次重复读有浪费)** |
| [TOOL_SPECIALIZATION_IMPL_20261201.md](TOOL_SPECIALIZATION_IMPL_20261201.md) | **工具方案全实测** | **P0-P3全做全否决:Headroom默认compress_user_messages=False坑/我们tool_result82%<2000字符;TinyToolRouter GGUF no_think误判thinking慢2s;ALTK核心需第二个LLM judge;Outlines只支持vLLM/Ollama;继续用本地667行规则** |
| [TOOL_CALL_SPECIALIZATION_SURVEY_20261201.md](TOOL_CALL_SPECIALIZATION_SURVEY_20261201.md) | **工具调用专用方案调研** | **三类:专用小模型(TinyToolRouter0.6B no_tool F1 98.77%/zlm防注入)/专用工具(Headroom SRE57%压缩BFCL97%@32%/ALTK软失败)/约束解码(Outlines);本地实测通用0.6B thinking吃光token不可用;落地排序Headroom→TinyToolRouter→ALTK** |
| [ANCHOR_EXPANSION_ABORTED_20261201.md](ANCHOR_EXPANSION_ABORTED_20261201.md) | **锚点扩展实测否决** | **审计判control最适配但实测推翻:看看整体进度→1+1卡死>3min,对照清单→虚构todo清单;四类措辞同错(提到名词即被当存在事实);全部回滚两态;锚点化机会为零** |
| [ANCHOR_OPPORTUNITY_AUDIT_20261201.md](ANCHOR_OPPORTUNITY_AUDIT_20261201.md) | **锚点化机会审计** | **全功能面逐项筛:真正值得锚点化只有2个(control_turn442次最适配/handoff_gate548次需验证),reflection324是级联陷阱反该少用,breaker498/verify116该卸载给规则;锚点适用面比想象窄** |
| [TEMPLATE_SYNC_GUARD_20261201.md](TEMPLATE_SYNC_GUARD_20261201.md) | **template漂移守卫** | **加tools/template_sync_check.py查repo/bench/llama命令行三处sha;故意漂移实测FAIL+exit1;挂进run_all.sh门禁;rulepack pin按维护者授权更新** |
| [ANCHOR_FINAL_DESIGN_20261201.md](ANCHOR_FINAL_DESIGN_20261201.md) | **锚点体系终稿** | **第一性原理三铁律;P0落地默认嗯(零命题分布锁)+[anchor:verify]按需+TTL,P4统一trace;P2/P5暂缓,P3隐藏态探针调研可做但验证期不值明确不做;端到端极简1+1元思考352→81字符** |
| [ANCHOR_SYSTEM_ARCHITECTURE_20261201.md](ANCHOR_SYSTEM_ARCHITECTURE_20261201.md) | **锚点体系重构设计** | **六层引导体系全景(L1风格/L5锚点/L6注入);引导擅长卸载不擅长;TOP5打磨;调研:嗯我需要是我需要钩子→缩到嗯;三层判据;自请求零样本不放行(Reason-then-Act 79.5→31.2),探针预填AUROC0.89-0.96可行** |
| [SELF_JUDGE_ANCHOR_EXP_20261201.md](SELF_JUDGE_ANCHOR_EXP_20261201.md) | **自评锚点实验** | **实测嗯我先判断简单还是复杂:简单任务2步有效/复杂任务拆解建todo,但1+1被逼出352字元思考(陷阱/进制转换)→新锚点成虚假前提生成器,已回滚;用户直觉部分对但判断主体应是确定性规则** |
| [ANCHOR_SYSTEM_DESIGN_20261201.md](ANCHOR_SYSTEM_DESIGN_20261201.md) | **锚点系统性设计** | **全量430会话错误模式(todo焦虑16%但平均24.2步最长)；证伪模型自评复杂度(2509.03581全规划/不规划+2601.00513自我批评有害+2505.07787错误开头15%掉20分)；改确定性规则判复杂度needsTodo仅complex,简单任务todo闹钟归零** |
| [ANCHOR_ROUTING_PHASE0_LANDED_20261201.md](ANCHOR_ROUTING_PHASE0_LANDED_20261201.md) | **锚点路由阶段0落地** | **锚点改条件句+退出句(若存在待核实…否则继续)+回读前移gate(原被return短路)+计数按轮重置;写文件13步→4步幻觉归零;权威源与运行template sha一致8c10f286;分层不替代拦截** |
| [NO_WEIGHT_CHANGE_MECHANISM_20261201.md](NO_WEIGHT_CHANGE_MECHANISM_20261201.md) | **更正内化假说** | **没改权重的真相:运行template(bench/被llama启动参数指向)仍有_gate锚点每轮实时检测[harness]用户消息→注入话术;我上轮查错副本(publish/config已移除)误判为内化;纯prompt动态开关零学习;三副本漂移需consistency_guard** |
| [HALLUCINATION_MECHANISM_20261201.md](HALLUCINATION_MECHANISM_20261201.md) | **幻觉机制深析** | **不是上下文残留污染:11-27人为条件锚点经150+会话强化成默认行为(0%→95%→移除后仍88%);话术带预设逼模型虚构改动;harness四路放大(预设/语域同构/verifyRan不认read致8-14次/[harness]前缀新触发)** |
| [WHY_TOOLPOOL_SLOWER_20261201.md](WHY_TOOLPOOL_SLOWER_20261201.md) | **耗时归因纠偏** | **读思维链证实慢不是工具裁剪:step2+97%会话无条件复现我得先确认改动锚点→虚构agent.json等无关验证5-10步;verify-on-stop注入8-14次加剧循环;AB差异是抽样偏差** |
| [DYNAMIC_TOOL_POOL_LANDED_20261201.md](DYNAMIC_TOOL_POOL_LANDED_20261201.md) | **动态工具池落地** | **会话级restrict({allow})生产生效15→8工具；分类core/research/image全对；AB完成率3/3vs2/3；修step1初始空+僵尸会话误判；一键回滚开关** |
| [DYNAMIC_TOOL_POINT_SMOKE_20261201.md](DYNAMIC_TOOL_POINT_SMOKE_20261201.md) | **动态工具面smoke** | **从asar源码验证本机rc.3实有tools.restrict({allow,deny})+register()比cookbook更强；ADR-0028架构不支持彻底推翻；第三次差点重复造轮子(工具消歧S22已做)→决策表补D-005/D-006** |
| [PATCH_AND_KNOWLEDGE_GOVERNANCE_20261201.md](PATCH_AND_KNOWLEDGE_GOVERNANCE_20261201.md) | **补丁化与知识治理** | **补丁分层可行(cordis配置自动/插件git补丁/引擎手工重打/asar不建议)；ADR-0029推翻架构不支持结论(插件hook可运行时注册工具)；建DECISIONS.md常驻真相表15行带Evidence+AGENTS.md三行指针；依据Nygard2011/Anthropic上下文工程/Chroma ContextRot** |
| [COGNITIVE_OFFLOAD_ACTION_PLAN_20261201.md](COGNITIVE_OFFLOAD_ACTION_PLAN_20261201.md) | **认知卸载行动计划** | **纠正两处误判(工具裁剪/程序验收其实做过)；L3完成度重估45-50%；动态工具池调研(Anthropic defer_loading49→74%/ToolScope消歧+22%/ToolDec违规归零)；本机碰撞诊断edit↔write cosine0.898；A1补触发条件需改AGENTS.md授权后做** |
| [COGNITIVE_OFFLOAD_GAP_20261201.md](COGNITIVE_OFFLOAD_GAP_20261201.md) | **认知卸载差距评估** | **L3认知卸载完成度仅30-35%：所有角色(Critic/审计/验收)同用cfg.model=35B换温度演四角；工具裁剪完全没做(TinyAgent-49%prompt)/思考预算仅控制回合/程序验收非主力；0.6B全外包被证伪(工具选择26%)；三件该做：裁剪工具>动态思考>程序验收** |
| [MACAQ_R_EVAL_20261201.md](MACAQ_R_EVAL_20261201.md) | **MACaQ-R实测** | **HF通道打通(hf-mirror,直连不通)；质量持平83.3%但模型无MTP层导致decode-20%(22.91vs28.59)→不切换；params+10pp是亮点；22GB模型保留备选** |
| [MTP_NMAX_SCAN_20261201.md](MTP_NMAX_SCAN_20261201.md) | **投机长度扫描** | **用户GPU先算整句设想机制不成立(draft也走CPU专家+draft→verify串行)；nmax10快7-9%(20K/60K/96K交叉验证)但工具调用崩14.3pp(multi-50pp)→质量门控否决不落地,生产保持nmax3;解开历史MTP争议根因是draft长度非开关** |
| [SESSION_SLOWDOWN_FORENSICS_20261201.md](SESSION_SLOWDOWN_FORENSICS_20261201.md) | **427会话降速取证** | **11-28 12h 100%step慢>180s(10-30×)根因是runner僵尸会话雪球抢单槽位非引擎;llama全程23-30t/s健康;修复后9/9会话0残留;建立step耗时分析工具** |
| [ENGINE_OPTIMIZATION_VERDICT_TABLE_20261201.md](ENGINE_OPTIMIZATION_VERDICT_TABLE_20261201.md) | **5Phase执行结果** | **全做=全评估：P1 ClassLRU已更强(源码)/P2跨层重合仅3%(实测)/P3 SSD经验套DDR不成立/P4P5收益未证搁置；引擎侧触及天花板，剩换权重路线** |
| [Q35_ENGINE_DESIGN_FINAL_20261201.md](Q35_ENGINE_DESIGN_FINAL_20261201.md) | **引擎重设计终案** | **4路源码调研综合：GPU侧kernel优化100%无效(专家在CPU)；有效机制=跨层router lookahead预取(Betelgeuse+11%)+Swiftlet LRU(93.2%vs77.8%)+bundled重排+Q8_K激活缓存；修正初版8线程空闲错误假设(实测37线程)；5Phase各有决策门，现实预期35-45t/s** |
| [TIRA_REPO_REVIEW_20261201.md](TIRA_REPO_REVIEW_20261201.md) | **TIR-A仓库调研** | **qwen35 GDN verify≥3行切chunked kernel偏移logits；本机parity实测4prompt中1个near-tie分叉(第32字符)其余3个一致；MTP off冷启动自己也不确定(交叉验证 again)；暂不改nmax3需扩30prompt×3seed；显存余量430MiB低于其800MiB守卫线** |
| [GGUF_QUANT_DECISION_20261201.md](GGUF_QUANT_DECISION_20261201.md) | **GGUF量化决策** | **4路调研：Cerebellum14GB把主要容量压Q2_K(ssm_out作者消融最脆+0.2374)有looping社区反馈；UD-Q4_K_XL第三方KL0.0134/BFCL0.6696；MACaQ-R同布局KL-15%是唯一零风险升级；fit on实测prefill-23%不切换；结论暂不换需120题×3seed门控** |
| [KV_TO_CPU_EVAL_20261201.md](KV_TO_CPU_EVAL_20261201.md) | **KV卸载CPU评估** | **-nkvo省838MiB显存但decode 2K -28%/20K -43%；源码证实attention算子也随KV挪CPU；Unsloth旁证权重spill71.6 vs KV spill3.24t/s(22×)；不实施** |
| [NVME_OFFLOAD_EVAL_20261201.md](NVME_OFFLOAD_EVAL_20261201.md) | **SSD卸载评估** | **三路调研一致否决：E盘实为492GB入门NVMe读2.45GB/s慢DRAM16倍；1M上下文KV仅8.1GiB内存装得下；llama.cpp无NVMe路径；cache-ram -1单轮看似-70%被交叉验证推翻(默认GPU cache已生效)** |
| [QUALITY_LAYER_BATCH_20261201.md](QUALITY_LAYER_BATCH_20261201.md) | **质量层批量** | **DeltaNet状态377MiB=6seq×2MiB物理锁死；验证契约单一真相源(NONE/COMMAND/READBACK/INDEPENDENT)实测抓到FEP观测源bug并修；产物hash替代converged；禁用工具升级接口级deny；39新单测全绿** |
| [ENGINE_PHASE23_RESULT_20261201.md](ENGINE_PHASE23_RESULT_20261201.md) | **阶段2+3否决** | **TRACE实证cache命中率仅23%物理锁死；fused KV dequant零收益且多吃160MiB显存(官方省480是3GPU kv-unified场景)；组合路径不可行；生产保持v1.1.0** |
| [ENGINE_V111_UPGRADE_RESULT_20261130.md](ENGINE_V111_UPGRADE_RESULT_20261130.md) | **v1.1升级实测** | **编译7778397成功(338/338)；A/B decode+4~5%噪声内但total一致更快；切换主因228bug修复(prompt cache/CTRL_BREAK/named tool)；已切生产+回滚点备份** |
| [ENGINE_REWRITE_EVAL_20261130.md](ENGINE_REWRITE_EVAL_20261130.md) | **引擎重写评估** | **5路调研结论：瓶颈是CPU内存带宽+8G显存墙非语言(Rust慢10%)；b12244早于v1.1缺token-aware parsing；24项错误67%是状态机/配置，重写引擎解决率0%；分6阶段方案(升级v1.1→MoE扫参→#31802→状态profile→质量层)** |
| [LOOP_FIX_APPLIED_20261130.md](LOOP_FIX_APPLIED_20261130.md) | **复读修复落地** | **会话级熔断(pre-execute deny到用户新指令)+继续不得覆盖目标+criticRejected重置修对对象+带具体评审维度+FEP解耦；21单测全绿；实测step3warn→step5stop→loop_circuit_open→turn/end blocked** |
| [LOOP_POSTMORTEM_20261130.md](LOOP_POSTMORTEM_20261130.md) | **复读循环复盘** | **21:26后空转1h20m：成功态循环(83/91调用成功)让失败驱动守卫全休眠；step_hard_stop只挡单步；intent_drift以继续覆盖目标；criticRejected重置清错对象；已刹停重启** |
| [VERIFIER_BUGFIX_ALL_20261130.md](VERIFIER_BUGFIX_ALL_20261130.md) | **Verifier全修** | **3路排查修14bug含3个P0(err优先/多tag取最后/相对路径基准统一)+P1 verifyRan宽松置位漏触发+hash失效+预算只算真调；第三次实测sid完整中文正常spentLLM=True无循环** |
| [VERIFIER_AND_FEEDBACK_APPLIED_20261130.md](VERIFIER_AND_FEEDBACK_APPLIED_20261130.md) | **Verifier+反馈落地** | **Verifier从兜底升级为present交付前真验收(三态只有PASS放行+复活verifyEnabled死开关+verifier_verdict打点)；反馈脚本抓到sid=session-数据质量问题(handoff/safety0%不可判定非失效)；38新单测+10回归全绿** |
| [ORPHAN_MECHANISMS_AUDIT_20261130.md](ORPHAN_MECHANISMS_AUDIT_20261130.md) | **孤儿机制审计** | **3路审计：最大孤儿=Verifier验收员(文档宣称落地代码0实现工具0调用)+4死开关+5零接线模块+34零引用py；45种打点无定向消费者；s1假数据89%→3.8%旧认知反转** |
| [TOOL_FAILURE_FIXES_APPLIED_20261130.md](TOOL_FAILURE_FIXES_APPLIED_20261130.md) | **失败解法落地** | **P0放宽healer预算+FS_STALE文案/P1路径fuzzy生成器+目录树工具/P2差异熔断(猜路径3次断锚点10次)；45新单测+7回归全绿；dsh重启生效；效果待真实会话A/B** |
| [TOOL_FAILURE_SOLUTIONS_20261130.md](TOOL_FAILURE_SOLUTIONS_20261130.md) | **read/edit失败解法** | **3路一致否决0.6B(BFCL 23.93%/显存装不下/比fuzzy慢150-1000x)；本地healer已有效84%但只覆盖64%；P0调healer预算+补FS_STALE文案，P1装dsh-fff补suggestions生成者** |
| [POWERSHELL_VERSION_CHECK_20261130.md](POWERSHELL_VERSION_CHECK_20261130.md) | **PS版本核查** | **7.7.0已装且dsh的pwsh已在用，trace653次0失败；read12.3%/edit14.9%才是失败大户；pwsh是Store alias但dsh源码已用lstatSync正确处理不回退** |
| [DOCKER_MIGRATION_FEASIBILITY_20261129.md](DOCKER_MIGRATION_FEASIBILITY_20261129.md) | **Docker可行性** | **3路调研：技术都可行但整体不划算——外围服务可容器化、dsh有官方headless包值得评估、推理层保留裸机(补丁版+9P IO坑+WSL2 CPU损失30-50%)；真障碍=OEM驱动/冻死检测/会话桥跨容器** |
| [HW_BOTTLENECK_DIAGNOSIS_20261129.md](HW_BOTTLENECK_DIAGNOSIS_20261129.md) | **硬件瓶颈诊断** | **裸机STREAM/SGEMM实测：decode卡内存带宽(理论达成90%)prefill卡CPU算力(4.8TFLOPS逼近极限)；频率不够=带宽不够；当前实例share=1.0配置漂移丢29%decode** |
| [DSH_PLUGIN_SUBSTITUTION_20261129.md](DSH_PLUGIN_SUBSTITUTION_20261129.md) | **插件替代调研** | **3路调研定稿：严格完美替代0个；**至少8项机制层dsh原生已内置=重复造轮子该做减法**；3项强替代(会话桥105★/审批22★/压缩)；dsh-verification降维但需打seam补丁；5项社区空白=业务语义层保留自研** |
| [ANCHOR_E2E_FAILED_20261129.md](ANCHOR_E2E_FAILED_20261129.md) | **端到端失败记录** | **3会话冒烟全0闸门0注入=措辞没进实验；根因闸门极低频(420次仅2会话)；不硬造场景、不改生产配置；需受控失败场景池才可行** |
| [ANCHOR_PHRASING_V3_RESULT_20261129.md](ANCHOR_PHRASING_V3_RESULT_20261129.md) | **三措辞v3定论** | **300样本+Fisher/Holm：祈使句该纠fix60%显著优于自述13%(p=0.0018)，推翻v2小样本信号；误伤三组全0；抓到分类器扫内容误判bug(修正后结论反转)；首token倾向≠会话成功不改生产配置** |
| [ANCHOR_PHRASING_AB_20261129.md](ANCHOR_PHRASING_AB_20261129.md) | **三措辞实验** | **58样本首token探测：确认条件锚点生效(意外收获)+去模板后回英文；B自述净分+0.22最高但样本小不能定论；Wait措辞位置不同结果与论文相反** |
| [INTERNALIZED_CORRECTION_20261129.md](INTERNALIZED_CORRECTION_20261129.md) | **内化纠正调研** | **2路调研：绿灯内化过程(Wait/我需要)/红线内化结论；所有权盲点64.5%=内化关掉纠错通路；误报内化88.6%不可逆；本地自述句闸门可能反效果且未验证** |
| [SELF_HARNESS_V2_STAGE1_RESULT_20261129.md](SELF_HARNESS_V2_STAGE1_RESULT_20261129.md) | **阶段1落地** | **水位触发+开关+三级分诊已上线；22单测PASS、零新增实测idle留痕、watcher重启生效、既有回归91PASS；ADR-0022** |
| [SELF_HARNESS_V2_THRESHOLD_REVIEW_20261129.md](SELF_HARNESS_V2_THRESHOLD_REVIEW_20261129.md) | **Self-Harness v2** | **用户三修正：水位触发替定时(零新增零扫盘)+三级分诊(P0立即/P1顺带/P2归档)+异族Agent审替人审+人只管run/pause开关；gate管数字reviewer管意图** |
| [CORRECTOR_SURVEY_20261129.md](CORRECTOR_SURVEY_20261129.md) | **纠正器调研** | **4路调研：生硬本质=无新信息仍纠正+无不改出口；指示性批评有效修正<2.1% vs 诊断式36.47%；Wait锚点降盲点89.3%；整体重述反而16-27%回退；P0加no_change+闭环翻转率埋点** |
| [PAPER_SELF_REWRITING_20261129.md](PAPER_SELF_REWRITING_20261129.md) | **论文精读** | **自改权重论文3路精读：战略价值是反向的——证明小模型必须靠外部脚手架；递归闭环未演示(session都从base重启)、safety仅一句话、self-rewriting本身全靠holdout+paired test+回滚；3个可迁移思想+4条已证伪** |
| [AB_FIXES_INTERIM_20261129.md](AB_FIXES_INTERIM_20261129.md) | **实测中期** | **18会话A/B中止：p=0.0824不显著、fixed硬停44%vs nofix0%但集中3个难任务；对照纯净nofix新机制trace=0；发现truth_conflict时序错配缺陷** |
| [REMAINING_ERROR_TYPES_20261129.md](REMAINING_ERROR_TYPES_20261129.md) | **未修复清单** | **11类分三层：A已覆盖4类/B部分覆盖6类/C无机制1类(INTENT_DRIFT只检测用户改需求检测不到模型跑偏)；PROBE_LOOP新批次仍最多因断路只拦确定性失败** |
| [THREE_FIXES_IMPLEMENTED_20261129.md](THREE_FIXES_IMPLEMENTED_20261129.md) | **三方案落地** | **断路器+框架账本+真值校验+结构化错误全实现；43单测PASS、15会话0冻死、真值校验抓到真实幻觉；含两个误拦bug修复记录** |
| [COMMUNITY_PAPER_SURVEY_20261129.md](COMMUNITY_PAPER_SURVEY_20261129.md) | **社区论文调研** | **4路交叉验证：外部watchdog+框架写账本+工具真值校验四路全中；证伪模型自省(ICLR24 95.5→89.0)；10条反模式+ROI排序+A/B设计** |
| [ERROR_SUMMARY_ALL_20261129.md](ERROR_SUMMARY_ALL_20261129.md) | **错误全景** | **183会话11类错误系统总结：前3类占84%、硬停59/73伴随探测回圈、新类型RECALL_BLIND/INTENT_DRIFT+候选工具失败幻觉** |
| [AB_FINAL_20261128.md](AB_FINAL_20261128.md) | **最终结论** | **268组跑完未达95%(Holm p=0.125效应缩水14pp需n289);冻死根治45%→0%;新错误类型RECALL_BLIND/INTENT_DRIFT+候选工具失败幻觉** |
| [FREEZE_ROOTCAUSE_20261128.md](FREEZE_ROOTCAUSE_20261128.md) | **根因根治** | **冻死真相=runner超时240s太短误杀+超时不cancel致残留雪球抢llama单槽；llama/harness无罪；修复后9/9成功0残留** |
| [AB_CONTINUE_20261128.md](AB_CONTINUE_20261128.md) | **续跑阶段** | **续跑遇dsh高频冻死45%；108组有效(方向一致Holm p=0.13未达95%)；错误类型新类型告警0，纠错85%误报** |
| [ERROR_TAXONOMY_BASELINE_20261128.md](ERROR_TAXONOMY_BASELINE_20261128.md) | **错误分类** | **15类错误基线+新类型检测；发现并修复"空想验证"85%误报（正则扫注入文本的铁律再验证）** |
| [AB_JUDGEMENT_FINAL_20261127.md](AB_JUDGEMENT_FINAL_20261127.md) | **判优结果** | **85组实验：inject-on硬停10% vs off30%但Holm p=0.28未达95%；n=74曾显著后反转（防p-hacking活教材）；需+230会话** |
| [AB_EXPERIMENT_FINAL_20261127.md](AB_EXPERIMENT_FINAL_20261127.md) | **实验结果** | **根治三项完成 + A/B 三组数据（off/on/inject-on）；诚实结论：机制生效但拿不到越学越聪明因果证据，需 n>=20 同批次随机化** |
| [CAPABILITY_MISMATCH_P1_EXECUTED_20261127.md](CAPABILITY_MISMATCH_P1_EXECUTED_20261127.md) | **已执行** | **P1三项做完并验证（绝对路径/compaction纠错必留/去重回归）+ P2工具面裁剪核查后主动不做（1948次/719次禁用反例）** |
| [REFLECTION_EFFECT_VERIFIED_20261127.md](REFLECTION_EFFECT_VERIFIED_20261127.md) | **实测/已落地** | **反思捕获 P0-P2 已实现并验证：reflection_mined 7条/skipped 1条、真实候选10个全hold(防污染)、去锚定90字符、outcome保留原始reasoning；含未验证项与下一步** |
| [MIND_GAPS_AND_TRUST_20261122.md](MIND_GAPS_AND_TRUST_20261122.md) | 解释 | 6 路广搜：心智还缺哪些拼图 |
| [AUTONOMY_AND_SELF_HARNESS_20261122.md](AUTONOMY_AND_SELF_HARNESS_20261122.md) | 方案 | harness 自进化四阶段（短期①实现路径，2026-11-19）|
| [GPU_ENGINE_GUARD.md](GPU_ENGINE_GUARD.md) | 操作 | 3D/Copy 引擎争抢诊断 + 主动降帧守护（2026-11-19）|
| [COMPACTION_CONTEXT_CADENCE_20261120.md](COMPACTION_CONTEXT_CADENCE_20261120.md) | 数据 | 自动化频次底稿：全部参数 + 5538 行 trace 真实触发数 |
| [COMPACTION_CONTEXT_CADENCE_20261120.md](COMPACTION_CONTEXT_CADENCE_20261120.md) | 解释 | 频次该怎么调：哪些不动、哪些改、社区依据 |
| [COMPACTION_CONTEXT_CADENCE_20261120.md](COMPACTION_CONTEXT_CADENCE_20261120.md) | 诊断 | 压缩触发/重复工作/角色可见性/过程折叠五问实证解答 |
| [MIND_MODEL_CAPABILITY_EVAL_20261121.md](MIND_MODEL_CAPABILITY_EVAL_20261121.md) | 评估 | 大小模型分工：判断类角色证伪 |
| [MIND_MODEL_CAPABILITY_EVAL_20261121.md](MIND_MODEL_CAPABILITY_EVAL_20261121.md) | 评估 | 超小模型当周围神经（感知/路由/反射）：方向成立 |
| [MIND_MODEL_CAPABILITY_EVAL_20261121.md](MIND_MODEL_CAPABILITY_EVAL_20261121.md) | 评估 | 前馈误差放大/NSED/主模型弱点/学生蒸馏三问 |
| [AUTONOMY_AND_SELF_HARNESS_20261122.md](AUTONOMY_AND_SELF_HARNESS_20261122.md) | 结果 | Self-Harness P0-P2：白名单/门禁/35B 真提案 |
| [AUTONOMY_AND_SELF_HARNESS_20261122.md](AUTONOMY_AND_SELF_HARNESS_20261122.md) | 结果 | 自适应 A/B 实测：token 未降故不开 |
| [AUTONOMY_AND_SELF_HARNESS_20261122.md](AUTONOMY_AND_SELF_HARNESS_20261122.md) | 结果 | 0.6B CPU 基准：4-6s，不适合实时外设 |
| [ROADMAP_EVOLUTION_20261120.md](ROADMAP_EVOLUTION_20261120.md) | 规划 | 路线图重定基线：完成盘点 + 重分级依据 |
| [CLASSIFIER_BENCH_SERIES_20261121.md](CLASSIFIER_BENCH_SERIES_20261121.md) | 评估 | 10 类分类器扩展心智模型：可行性+挂载点 |
| [CLASSIFIER_BENCH_SERIES_20261121.md](CLASSIFIER_BENCH_SERIES_20261121.md) | 协议 | 评测三铁律+E核绑定实证 |
| [CLASSIFIER_BENCH_SERIES_20261121.md](CLASSIFIER_BENCH_SERIES_20261121.md) | 结果 | 5候选实测：Horizon胜出93.3%/2.3%/102ms；版本+内存坑 |
| [MEMORY_AND_REFACTOR_20261120.md](MEMORY_AND_REFACTOR_20261120.md) | 维护 | 深度 bug 审计：1 P0 + 7 P1 修复 |
| [MEMORY_AND_REFACTOR_20261120.md](MEMORY_AND_REFACTOR_20261120.md) | 维护 | 完成状态验收：3 缺口修复 + 真实会话验证 |
| [PLATFORM_REPAIR_20261120.md](PLATFORM_REPAIR_20261120.md) | 维护 | 周期性 cmd 弹窗根因与修复 |
| [PLATFORM_REPAIR_20261120.md](PLATFORM_REPAIR_20261120.md) | 评估 | dsh 开源源码核查：DSH_HOME/插件/卸载机制 |
| [PLATFORM_REPAIR_20261120.md](PLATFORM_REPAIR_20261120.md) | 维护 | 平台层整治：插件升级/会话依赖/junction |
| [CITATION_AND_EVIDENCE_GOVERNANCE_20261120.md](CITATION_AND_EVIDENCE_GOVERNANCE_20261120.md) | 验收 | 真实 trace 验收路线图承诺（排除 89% 单测假数据） |
| [PLATFORM_REPAIR_20261120.md](PLATFORM_REPAIR_20261120.md) | 复盘/铁律 | 本次平台整治事故的 12 条可复用经验（证据分层/三副本/被证伪方向） |
| [PLATFORM_REPAIR_20261120.md](PLATFORM_REPAIR_20261120.md) | 源码核查 | dsh 默认工作区路径：documentsDirectory 正规配置 + 会话归属机制纠错 |
| [MEMORY_AND_REFACTOR_20261120.md](MEMORY_AND_REFACTOR_20261120.md) | 盘点 | 三层长期记忆→心智模型可迁移资产（含硬件可实现性）|
| [AUTONOMY_AND_SELF_HARNESS_20261122.md](AUTONOMY_AND_SELF_HARNESS_20261122.md) | 评估 | 心智模型"学会自己走路"现状 L1 与三级差距 |
| [MEMORY_AND_REFACTOR_20261120.md](MEMORY_AND_REFACTOR_20261120.md) | 模式/铁律 | 函数外置四段式：默认 import 转发（禁正则/整文件重建/手写转义）+ 反向检验铁律 |
| [MEMORY_AND_REFACTOR_20261120.md](MEMORY_AND_REFACTOR_20261120.md) | 维护/验收 | 反向检验深度维护：时间线错位总根因 + 四卡真完成 + S15 假生效 + 8 项修复 |
| [AUTONOMY_AND_SELF_HARNESS_20261122.md](AUTONOMY_AND_SELF_HARNESS_20261122.md) | 战略/源头 | 77轮战略会话完整通读：五阶段演进 + 我们路线缺战略陈述/元治理锁 + 6条启发 |
| [AUTONOMY_AND_SELF_HARNESS_20261122.md](AUTONOMY_AND_SELF_HARNESS_20261122.md) | 战略/调研 | 广泛调研定位：我们在harness递归自改进路线B；RRSI正则/Self-MoA质量>多样性/最高杠杆排序 |
| [AUTONOMY_AND_SELF_HARNESS_20261122.md](AUTONOMY_AND_SELF_HARNESS_20261122.md) | 架构/实证 | 同会话抗污染：两卡连推实验(第二张更顺)+污染真形态=未折叠噪声+分阶段边界标记方案 |
| [DEPENDENCY_UNLOCK_AUDIT_20261121.md](DEPENDENCY_UNLOCK_AUDIT_20261121.md) | 路线图/审计 | deps与unlocks一致性：8处显式解锁5一致3软解锁;灰实线硬依赖+紫虚线逻辑解锁 |
| [TECH_TREE_CLEANLINESS_20261121.md](TECH_TREE_CLEANLINESS_20261121.md) | 设计原则 | 科技树清爽化：只有阻塞关系才画线;闸门默认隐藏留角标;软关联按需开启;86M五卡处理 |
| [CITATION_AND_EVIDENCE_GOVERNANCE_20261120.md](CITATION_AND_EVIDENCE_GOVERNANCE_20261120.md) | 设计原则 | 闸门证据标准：需拍板≠空泛,数据支撑型闸门必须有data_gates;M5工具拍板实例+tool_audit修复 |
| [PIPELINE_AND_INFRA_BRIDGE_20261120.md](PIPELINE_AND_INFRA_BRIDGE_20261120.md) | 架构决策 | 人读版路线图下线：12条不做迁LADDER.rejected,三副本变两权威一视图 |
| [TECH_TREE_CLEANLINESS_20261121.md](TECH_TREE_CLEANLINESS_20261121.md) | 设计原则 | 科技树清爽化：只有阻塞关系才画线;闸门默认隐藏留角标;软关联按需开启;86M五卡处理 |
| [AUTONOMY_AND_SELF_HARNESS_20261122.md](AUTONOMY_AND_SELF_HARNESS_20261122.md) | 方案 | **学会自己走路 6 阶执行阶梯**（用现有器官逐步自主化）|
| [GROWTH_CARD_DESIGN_20261120.md](GROWTH_CARD_DESIGN_20261120.md) | 设计 | 能力阶梯成长卡片：what/why/解锁/好处/代价/坑/反思 |
| [FUTURE_CLAIM_AND_CONSISTENCY_20261120.md](FUTURE_CLAIM_AND_CONSISTENCY_20261120.md) | 事故自审 | GitHub/权威/生产一致性 verdict + 守卫机制 + agent 教训 |
| [GUARD_MANIFEST.yaml](../config/GUARD_MANIFEST.yaml) + `tools/consistency_guard.py` | 工具 | 三处一致性守卫（清单驱动、零 LLM、CRLF 归一化）|
| [BRAIN_PARITY.md](BRAIN_PARITY.md) | 解释 | 人脑功能分区覆盖度盘点（胼胝体/杏仁核等对应与空白）|
| [MIND_GAPS_AND_TRUST_20261122.md](MIND_GAPS_AND_TRUST_20261122.md) | 解释 | 社区对比：先进 / 落后 / 以为先进其实平凡 |
| [MIND_MODEL_CAPABILITY_EVAL_20261121.md](MIND_MODEL_CAPABILITY_EVAL_20261121.md) | 解释 | 同族 35B-A3B / dsh 生态 harness 逐项对标 + 可借鉴清单 |
| [MD_SYSTEM_PLAN.md](MD_SYSTEM_PLAN.md) | 解释 | 文档分层原则（三层体系：执行细节/知识沉淀/导航入口）|
| [MIND_MODEL_CAPABILITY_EVAL_20261121.md](MIND_MODEL_CAPABILITY_EVAL_20261121.md) | 解释 | MCP 等外围能力调研 |
| [USAGE_GUIDE.md](USAGE_GUIDE.md) | 操作 | 新机制怎么用 |
| [MEMORY_AND_REFACTOR_20261120.md](MEMORY_AND_REFACTOR_20261120.md) | 解释 | 架构盘点与优化清单 |
| [PLATFORM_REPAIR_20261120.md](PLATFORM_REPAIR_20261120.md) | 历史 | 某次自主作业原始记录（保留，不删）|

## 四、历史层（怎么走到这）

| 文档 | 职责 |
|---|---|
| [history/README.md](history/README.md) | 历史说明书总览 + 阶段划分 |
| [history/TIMELINE.md](history/TIMELINE.md) | 按时间的可扫读里程碑 |
| [history/tuning/](history/tuning/README.md) | **调优专题**：硬件/引擎/采样/温度的决策链 |

## 五、专题合并卷（2026-11-25 报告整理）

> 原 136 份主题关联报告已合并为 21 卷；原文件均已删除（可经 git tag `pre-md-consolidation-20261125` 追溯）。

| 卷 | 内容 |
|---|---|
| [PIPELINE_AND_INFRA_BRIDGE_20261120.md](PIPELINE_AND_INFRA_BRIDGE_20261120.md) | 从思考链依赖到落地桥接，再到下一步：IDE 落地机制的完整链条 |
| [GOAL_STATEMENT_EVOLUTION_20261122.md](GOAL_STATEMENT_EVOLUTION_20261122.md) | V2.1→V3→V3.1→最终版，及伴随的落地规划/质量评审/路线重绘 |
| [WALK_EXPERIMENT_SERIES_20261120.md](WALK_EXPERIMENT_SERIES_20261120.md) | 基线 + A1/A3.5/M1/M8 五张卡 + 三份反思，完整实验轨迹 |
| [AUTONOMY_AND_SELF_HARNESS_20261122.md](AUTONOMY_AND_SELF_HARNESS_20261122.md) | 自主化路线/差距/阶段规划与 Self-Harness P0-P2 实证 |
| [CITATION_AND_EVIDENCE_GOVERNANCE_20261120.md](CITATION_AND_EVIDENCE_GOVERNANCE_20261120.md) | 引用审计协议+结果、证据分层标准、闸门证据标准 |
| [COMPACTION_CONTEXT_CADENCE_20261120.md](COMPACTION_CONTEXT_CADENCE_20261120.md) | 压缩与角色诊断、频次审计与重设计、MECHANISM_TRIGGER_AUDIT |
| [FUTURE_CLAIM_AND_CONSISTENCY_20261120.md](FUTURE_CLAIM_AND_CONSISTENCY_20261120.md) | FUTURE_CLAIM_GUARD 设计+分析、一致性设计与裁决、DIAGNOSIS_CORRECTION、GAP_REVIEW |
| [S6_DECISION_WIRE_SERIES_20261122.md](S6_DECISION_WIRE_SERIES_20261122.md) | S6 模型证据审计→真实测试→延迟根因→下侧评估 |
| [S24_VERIFY_LOOP_SERIES_20261122.md](S24_VERIFY_LOOP_SERIES_20261122.md) | 验证/读取回路设计与复测修复 |
| [SKILLS_AB_SERIES_20261122.md](SKILLS_AB_SERIES_20261122.md) | 首轮 A/B 与受控复测 |
| [CLASSIFIER_BENCH_SERIES_20261121.md](CLASSIFIER_BENCH_SERIES_20261121.md) | 评测协议、V3/V4 基线、最终基准、生态调研 |
| [MIND_MODEL_CAPABILITY_EVAL_20261121.md](MIND_MODEL_CAPABILITY_EVAL_20261121.md) | 异构/外设/反馈蒸馏三类评估与科学测量 |
| [MIND_GAPS_AND_TRUST_20261122.md](MIND_GAPS_AND_TRUST_20261122.md) | MIND_GAPS 广搜、六路线调研、信任锚、竞争分析 |
| [MEMORY_AND_REFACTOR_20261120.md](MEMORY_AND_REFACTOR_20261120.md) | 三层记忆→心智模型、重构模式、深度维护两版、完成审计 |
| [PLATFORM_REPAIR_20261120.md](PLATFORM_REPAIR_20261120.md) | dsh 源码核查、平台层修复、弹窗修复、铁律复盘 |
| [ROADMAP_EVOLUTION_20261120.md](ROADMAP_EVOLUTION_20261120.md) | 重定基线→重绘→拆分分析→拆分完成 |
| [ENGINE_V1_RESEARCH_20261123.md](ENGINE_V1_RESEARCH_20261123.md) | v1.0 发布调研→升级部署→性能实测 |
| [ENGINE_OPT_CORE_20261123.md](ENGINE_OPT_CORE_20261123.md) | MoE 卸载优化、缓存与精度、混合精度专家质量 |
| [ENGINE_OPT_DEEP_20261123.md](ENGINE_OPT_DEEP_20261123.md) | Q4_K 预取、源码级优化、显存剖析、mmproj Q8 发现 |
| [ENGINE_OPT_VERIFY_20261124.md](ENGINE_OPT_VERIFY_20261124.md) | 流水线研究/带宽修正→理论极限→MTP/上下文→FA/DFlash→视觉/缓存 |
| [LEVERS_AND_BROAD_RESEARCH_20261124.md](LEVERS_AND_BROAD_RESEARCH_20261124.md) | BFCL 基线→杠杆落地计划→上线清单→广搜（本轮调研入口） |


## 六、决策层（为什么这么定，不可变）

| 文档 | 职责 |
|---|---|
| [../decisions/README.md](../decisions/README.md) | ADR 索引：按主题/状态列出全部决策 |

## 维护规则

1. **决策一旦 accepted 不改原文**——要改就写新 ADR 并 supersede 旧的
2. **历史只追加，不重写**——append-only 日志是本项目的铁律（KV cache 后缀税）
3. **README 保持薄**——超过 200 行就该把细节下沉到 docs/
4. **目标带验证方法**——ROADMAP 里每条都要能判定"做完了没"
