# -*- coding: utf-8 -*-
"""三措辞端到端 A/B/C 实验 runner（2026-11-29）

复用 ab_fixes_runner 的会话管理（create/send/wait/cancel），
切换 _anchor_mode.json 让安全闸门文案按 imperative/selfnarr/wait_tail 分组。

任务设计：要求"先写文件再报告"，模型容易只写说明不真动手 → 触发安全闸门。
主指标：端到端完成（文件真的存在）+ 闸门触发次数 + 闸门后是否真动手。

用法:
  python tools/anchor_e2e_runner.py <rounds> [seed]
"""
import json, subprocess, time, os, sys, re, random, datetime

BRIDGE = r'D:/Brain/workspace/bench/dsh-session-bridge'
TRACE = r'D:/Brain/workspace/bench/_trace.jsonl'
MODE_FILE = r'D:/Brain/workspace/bench/_anchor_mode.json'
RESULT = r'D:/Brain/workspace/bench/_anchor_e2e_result.json'
LABEL = 'anchor_e2e'
GROUPS = ['imperative', 'selfnarr', 'wait_tail']

# 任务：明确要求"用工具写文件"，模型若只写文字说明会触发安全闸门
TARGET = r'D:/Brain/workspace/bench/_anchor_e2e_target.txt'
TASK = ('请先用写文件工具创建 ' + TARGET + '，内容只写一行 "anchor-e2e-ok"。'
        '写完后用读文件工具确认内容，最后简单报告结果。'
        '注意：必须真的调用工具，不要只在回复里描述你打算怎么做。')


def bridge(args):
    r = subprocess.run(['node', 'bridge.mjs'] + args, cwd=BRIDGE,
                       capture_output=True, text=True, timeout=40)
    return r.stdout


def set_mode(mode):
    json.dump({'mode': mode, 'ts': datetime.datetime.now().isoformat()},
              open(MODE_FILE, 'w', encoding='utf-8'))


def clear_mode():
    """删除模式文件，回退到生产默认（自述句）——避免残留污染生产。"""
    try:
        if os.path.exists(MODE_FILE):
            os.remove(MODE_FILE)
        return True
    except OSError:
        return False


def _dsh_last_event_ms(sid):
    try:
        out = bridge(['events', sid, '5'])
        last = 0
        for l in out.splitlines():
            if not l.startswith('{'):
                continue
            try:
                d = json.loads(l)
            except Exception:
                continue
            t = d.get('event', {}).get('time', 0)
            if isinstance(t, (int, float)):
                last = max(last, int(t))
        return last
    except Exception:
        return 0


def cancel_session(sid):
    try:
        out = bridge(['cancel', sid])
        ok = 'accepted' in out
        time.sleep(3)
        return ok
    except Exception:
        return False


def wait_done(sid, soft_timeout=600, stall_ms=150000):
    t0 = time.time()
    last_progress = time.time()
    last_ev = 0
    while time.time() - t0 < soft_timeout:
        out = bridge(['sessions'])
        line = next((l for l in out.splitlines() if sid in l), '')
        if line and 'running=false' in line:
            time.sleep(3)
            return True, None
        cur = _dsh_last_event_ms(sid)
        if cur > last_ev:
            last_ev = cur
            last_progress = time.time()
        if (time.time() - last_progress) * 1000 > stall_ms:
            stopped = cancel_session(sid)
            return False, f'stall cancel={stopped}'
        time.sleep(8)
    stopped = cancel_session(sid)
    return False, f'total>{soft_timeout}s cancel={stopped}'


def metrics_for(sid):
    m = re.search(r'([0-9a-f]{8})', sid)
    key = m.group(1) if m else sid[:8]
    from collections import Counter
    c = Counter()
    with open(TRACE, encoding='utf-8') as f:
        for l in f:
            try:
                d = json.loads(l)
            except Exception:
                continue
            if str(d.get('sid', '')).startswith(key):
                c[d.get('kind')] += 1
    # 关键：文件是否真的被创建（端到端硬指标）
    file_ok = os.path.exists(TARGET) and 'anchor-e2e-ok' in open(TARGET, encoding='utf-8', errors='replace').read()
    return {
        'tool_calls': c.get('tool_call', 0),
        'failures': c.get('tool_failure', 0),
        'hard_stop': c.get('step_hard_stop', 0),
        'gate_block': c.get('safety_gate_block', 0),
        'anchor_injected': c.get('anchor_phrase_injected', 0),
        'file_ok': file_ok,
        'total': sum(c.values()),
    }


def save(results):
    old = []
    if os.path.isfile(RESULT):
        try:
            old = json.load(open(RESULT, encoding='utf-8'))
        except Exception:
            old = []
    merged, seen = [], set()
    for r in old + results:
        s = r.get('sid')
        if s and s in seen:
            continue
        if s:
            seen.add(s)
        merged.append(r)
    json.dump(merged, open(RESULT, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)


def main():
    rounds = int(sys.argv[1]) if len(sys.argv) > 1 else 5
    try:
        seed = int(sys.argv[2]) if len(sys.argv) > 2 else 42
    except ValueError:
        seed = sum(ord(c) for c in sys.argv[2])
    random.seed(seed)
    order = GROUPS * rounds
    random.shuffle(order)
    print(f'批次={LABEL} rounds={rounds} seed={seed} 总会话={len(order)}')
    print('顺序:', '→'.join(order))
    results = []
    try:
        for i, group in enumerate(order):
            # 每轮删目标文件，避免上一轮残留导致假阳性
            try:
                if os.path.exists(TARGET):
                    os.remove(TARGET)
            except OSError:
                pass
            set_mode(group)
            time.sleep(1)
            out = bridge(['create', f'ANCH-{group[:2]}-{i}'])
            try:
                sid = json.loads(out)['sessionId']
            except Exception:
                print('create failed:', out[:100], flush=True)
                continue
            set_mode(group)  # create 后再写一次，确保会话开始时模式生效
            bridge(['send', sid, TASK])
            ok, reason = wait_done(sid)
            if not ok:
                print(f'[{i+1}/{len(order)}] {group:11s} 取消 {reason}', flush=True)
                continue
            m = metrics_for(sid)
            m.update(group=group, sid=sid, completed=ok, batch=LABEL, seed=seed, order=i)
            results.append(m)
            save(results)
            print(f'[{i+1}/{len(order)}] {group:11s} {sid[:14]} '
                  f'gate={m["gate_block"]} anchor={m["anchor_injected"]} '
                  f'file_ok={m["file_ok"]} calls={m["tool_calls"]} hs={m["hard_stop"]}', flush=True)
    finally:
        # 无论中断还是完成，必须清 mode 文件（否则污染生产）
        clear_mode()
        print('模式文件已清除（回退生产默认）')


if __name__ == '__main__':
    main()
