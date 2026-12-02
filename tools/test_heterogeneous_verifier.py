# -*- coding: utf-8 -*-
"""test_heterogeneous_verifier.py — 异族验收器配置与判定单测（2026-12-03）"""
import json
import os
import subprocess
import sys
import tempfile

TOOLS_DIR = os.path.dirname(os.path.abspath(__file__))
PY = sys.executable

passed = 0
failed = 0


def check(label, ok):
    global passed, failed
    if ok:
        passed += 1
    else:
        failed += 1
        print('FAIL:', label)


def probe_config(env_extra=None):
    """在干净环境里 import verify_agent，读它的端点配置"""
    e = dict(os.environ)
    e.pop('VERIFY_URL', None)
    e.pop('VERIFY_MODEL', None)
    if env_extra:
        e.update(env_extra)
    code = ("import sys;sys.path.insert(0,%r);import verify_agent as v;"
            "print(v.BASE+'|'+v.VERIFY_MODEL)" % TOOLS_DIR)
    r = subprocess.run([PY, '-B', '-c', code], capture_output=True, text=True, env=e)
    return (r.stdout or '').strip()


# 1) 默认端点 = 同源 35B（零行为变化）
d = probe_config()
check('默认端点8081', d.startswith('http://127.0.0.1:8081/v1/chat/completions|'))
check('默认模型35B', 'Qwen3.6-35B-A3B-UD-Q4_K_XL' in d)

# 2) 环境变量切换到异族端点
h = probe_config({'VERIFY_URL': 'http://127.0.0.1:8094/v1/chat/completions',
                  'VERIFY_MODEL': 'Phi-4-mini-Instruct'})
check('异族URL生效', h.startswith('http://127.0.0.1:8094/v1/chat/completions|'))
check('异族模型生效', h.endswith('|Phi-4-mini-Instruct'))

# 3) 只设URL不设模型 → 模型仍默认（部分配置可用）
p = probe_config({'VERIFY_URL': 'http://127.0.0.1:8094/v1/chat/completions'})
check('部分配置URL', p.startswith('http://127.0.0.1:8094/'))
check('部分配置模型回落', 'Qwen3.6-35B-A3B-UD-Q4_K_XL' in p)

# 4) 确定性预筛：产物不存在 → FAIL，零 LLM（异族与否都先过这层）
fd, missing = tempfile.mkstemp(suffix='.tmp')
os.close(fd)
os.unlink(missing)
r = subprocess.run([PY, '-B', os.path.join(TOOLS_DIR, 'verify_agent.py'), missing, '产物存在'],
                   capture_output=True, text=True)
check('产物不存在FAIL', r.returncode == 1 and '[FAIL]' in (r.stdout or ''))

# 5) 空文件 → FAIL（确定性，不调 LLM）
fd, empty = tempfile.mkstemp(suffix='.txt')
os.close(fd)
r = subprocess.run([PY, '-B', os.path.join(TOOLS_DIR, 'verify_agent.py'), empty, '内容非空'],
                   capture_output=True, text=True)
check('空文件FAIL', r.returncode == 1 and '[FAIL]' in (r.stdout or ''))
os.unlink(empty)

# 6) 三态解析：normalizeVerdict 在 Node 侧，这里测 Python 输出契约是 [VERDICT] 首行
# （用不存在产物触发 FAIL，验证格式严格）
r = subprocess.run([PY, '-B', os.path.join(TOOLS_DIR, 'verify_agent.py'), missing, '产物存在'],
                   capture_output=True, text=True)
line = (r.stdout or '').strip().splitlines()[0] if (r.stdout or '').strip() else ''
check('输出首行三态格式', line.startswith('[FAIL]') or line.startswith('[PASS]') or line.startswith('[INCONCLUSIVE]'))

print('test_heterogeneous_verifier: %d pass, %d fail' % (passed, failed))
sys.exit(1 if failed else 0)
