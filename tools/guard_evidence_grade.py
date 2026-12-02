#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""守卫必要性审计：三层证据链（2026-12-02，取代 p95 频率法）

调研铁律（见 docs/TOOL_ORCHESTRATION_MASTER_PLAN §13）：
  p95 统计的是曝光量，不是价值。价值 = 反事实收益 × 精确率 − 成本。
  三层证据链：
    L0 因果层 — 随机 A/B（on/off/shadow）测 ATE，金标准，回答"关掉会不会变差"
    L1 判别层 — precision/recall，需人工 gold set，回答"拦得对不对"
    L2 必要性层 — 基线发生率 + 维护成本，回答"值不值得留"

本脚本只做「证据等级分类」，**不做删除/保留的自动决策**——
因为本机除 read 守卫外，没有任何守卫达到能决策的证据强度（样本量 89/组 vs 需 4582/组）。

输出每个守卫的：证据等级 / 已知证据 / 缺口 / 建议下一步实验。
"""
import argparse
import json
import sys

# 证据等级（来自 docs/ 考古 + trace 核验，2026-12-02）
# level: 0=死配置 1=立项案例(无对照) 2=相关统计 3=反事实A/B
# status: verified / polluted / unverified
FOUNDATION = {
    'read_denied': dict(level=3, status='verified',
        evidence='READ_GUARD_ACI A/B: 55→12→7(-87%)，唯一本机因果证据',
        caveat='单次对照±10%；样本小于统计所需4582/组；164次trace触发是A/B假数据；曾有两bug致长期未生效',
        gap='在冻结标注集上复现 A/B，补齐样本量'),
    'd1_probe_guard': dict(level=1, status='polluted',
        evidence='MEMORY_AND_REFACTOR:946 read×5无产物；READ_GUARD_ACI同文件read37次',
        caveat='trace显示274次全部escalated=true（确认重复，精确率信号强）；但立项的FAIL判断受32.3%栈溢出放大',
        gap='跑 shadow logging 对照（触发但不拦）测 ATE'),
    'd2_corrector_triggered': dict(level=1, status='polluted',
        evidence='WARGAME_ALL_FIXED:8 受控实验 corrector 0→1',
        caveat='攻防演练人为制造；46次触发中恢复率0.91但可能是选择偏差',
        gap='标注集算 precision；随机 A/B 测 ATE'),
    'verify_on_stop': dict(level=1, status='unverified',
        evidence='2026-11-18实测抽象措辞被忽略；GUARD_AUDIT 14次正常',
        caveat='核验发现 n=1→n=2→overflow 是设计的升级序列，非无效循环；79次空sid是诊断残留已排除',
        gap='标注"验证证据"的gold set，算 Prec@R=0.90'),
    'handoff_gate': dict(level=1, status='polluted',
        evidence='ACCEPTANCE_CONTROLLED_EXPERIMENT:17 触发4次全部blocked:false',
        caveat='条件设计缺陷：toolCalls===0 与实际放弃式完成(step44)矛盾——闸门形同虚设',
        gap='修触发条件（改为"正文声明完成但无产物"的确定性判据），再跑 A/B'),
    'breaker_denied': dict(level=1, status='polluted',
        evidence='THREE_FIXES_IMPLEMENTED:91 阈值2/3/6来自社区经验',
        caveat='原文自述"未经A/B"；GUARD_AUDIT open3/denied0',
        gap='阈值拍脑袋——先做 L1 baseline（这类工具失败本机真实发生几次）'),
    'gate_audit_block': dict(level=1, status='verified',
        evidence='REMAINING_ERROR_TYPES: DOING_RIGHT_BLOCKED 2次真实误拦',
        caveat='样本仅2次，不足以算 precision',
        gap='扩大标注窗口，累积≥30个误拦样本'),
    'mind_state': dict(level=1, status='unverified',
        evidence='COMPACTION_CONTEXT_CADENCE 43次(0.8%)；调研"质疑式措辞推翻76.6%正确答案"',
        caveat='documents 显示拦不住（AUDIT_WARGAME_LONGTASK 6次）',
        gap='这是内容策略问题不是阈值问题；需 A/B 测措辞'),
    'control_turn': dict(level=1, status='unverified',
        evidence='GUARD_AUDIT 417次；LOOP_POSTMORTEM snapshot自相矛盾但不阻断',
        caveat='触发频繁但不等于有效',
        gap='shadow logging 测 ATE'),
    'target_equiv_block': dict(level=0, status='unverified',
        evidence='DSH_PLUGIN_SUBSTITUTION: 社区无现成品，自研防御',
        caveat='2次触发，无本机失败案例立项',
        gap='决定：归档（标"未验证假设"）或启用并测 A/B'),
    'tool_risk_denied': dict(level=0, status='unverified',
        evidence='MASTER_PLAN M5 借鉴MCP annotations；dsh不支持annotations',
        caveat='默认off，从未触发；前提（dsh有annotations）不成立',
        gap='决定：删除死配置 或 改为本机可实现的风险判据'),
    'cross_tool_probe': dict(level=0, status='unverified',
        evidence='MASTER_PLAN P1；绕路假设（换工具名绕过D1）未验证',
        caveat='从未触发，门槛过高',
        gap='先验证假设：本机是否真有"换工具绕过D1"案例？无则删'),
    'present_gate': dict(level=1, status='polluted',
        evidence='IOV Labs社区虚假完成~13%；ACCEPTANCE_CONTROLLED_EXPERIMENT放弃式完成复发',
        caveat='真实会话0次spawn/wait触发条件不存在；MEMORY_AND_REFACTOR:946"0次是假警报"',
        gap='基线发生率≈0——决定：保留作纵深(标注未验证) 或 收窄触发条件'),
    'fake_verify': dict(level=1, status='unverified',
        evidence='三判据之一；M6产物可定位调研',
        caveat='误拦风险：相对路径产物（已修）',
        gap='标注集算 precision'),
}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', default=None)
    args = ap.parse_args()
    rows = []
    for guard, f in FOUNDATION.items():
        rows.append({
            'guard': guard, 'evidence_level': f['level'], 'status': f['status'],
            'evidence': f['evidence'], 'caveat': f['caveat'], 'next_experiment': f['gap'],
            'can_decide': f['level'] >= 3 and f['status'] == 'verified',
        })
    out = {
        '_framework': {
            'L0': '反事实A/B（on/off/shadow），ATE + 95%CI — 金标准',
            'L1': 'precision/recall，需人工gold set — Prec@R / Recall@FPR',
            'L2': '基线发生率 + 维护成本 — 判断是否假想敌',
            'p95': '只统计曝光量，不能作决策依据（本脚本已弃用）',
        },
        '_decision_rule': '只有 level>=3 且 status=verified 才能自动决策；否则只标缺口，不改生产',
        '_reality_check': '本机A/B样本89/组 vs 统计所需4582/组 → 除read守卫外无任何守卫达到决策证据强度',
        'rows': rows,
    }
    text = json.dumps(out, ensure_ascii=False, indent=2)
    if args.out:
        open(args.out, 'w', encoding='utf-8').write(text)
        print('written to', args.out)
    else:
        print(text)
    print('\n=== 守卫证据等级（三层证据链）===', file=sys.stderr)
    for r in rows:
        flag = '可决策' if r['can_decide'] else '证据不足'
        print(f"  {r['guard']:24s} L{r['evidence_level']} {r['status']:12s} [{flag}]", file=sys.stderr)
    return 0


if __name__ == '__main__':
    sys.exit(main())
