#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""GitHub 免加速器连通自检 + 最优 IP 自动选择（2026-12-02）

背景：本机 HTTPS_PROXY 指向不稳定的本地代理（git CONNECT 隧道 502），
而 github.com 的默认 DNS 解析常落到慢节点（8s+）。实测 20.205.243.166 最快（0.6s）。

用法：
  python gh_net_check.py            # 只检测，给出建议
  python gh_net_check.py --fix      # 自动把最快 IP 写入 hosts（需管理员权限）

原理：
  - git 对 github.com 设空代理（git config --global http.https://github.com/.proxy ""）→ 绕过不稳定代理
  - hosts 把 github.com 固定到最快节点 → 避开慢 DNS
  - api.github.com 通常通畅（gh/API 调用不受影响）
"""
import argparse
import re
import subprocess
import sys
import time

# GitHub 常用节点（2026 实测候选）
CANDIDATES = [
    '20.205.243.166',   # 亚太节点，通常最快
    '140.82.121.3',
    '140.82.113.3',
    '140.82.114.3',
    '140.82.112.3',
]
HOSTS = r'C:\Windows\System32\drivers\etc\hosts'


def probe(ip, timeout=8):
    """用 curl --resolve 测该 IP 的响应时间，返回 (ok, seconds)。"""
    cmd = ['curl', '-s', '-o', '/dev/null', '-w', '%{http_code} %{time_total}',
           '--noproxy', '*', '--max-time', str(timeout),
           '--resolve', f'github.com:443:{ip}', 'https://github.com']
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout + 3)
        code, secs = (r.stdout or '000 99').split()
        return (code == '200', float(secs))
    except Exception:
        return (False, 99.0)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--fix', action='store_true', help='写 hosts（需管理员）')
    args = ap.parse_args()

    print('=== 1) 测各候选 IP ===')
    best = None
    for ip in CANDIDATES:
        ok, secs = probe(ip)
        flag = 'OK ' if ok else 'FAIL'
        print(f'  {ip:<18} {flag} {secs:.2f}s')
        if ok and (best is None or secs < best[1]):
            best = (ip, secs)

    if not best:
        print('\n所有候选 IP 均不可达。检查网络，或等 GitHub 换节点后更新 CANDIDATES。')
        return 1
    print(f'\n最快节点: {best[0]} ({best[1]:.2f}s)')

    print('\n=== 2) 当前 hosts ===')
    with open(HOSTS, encoding='utf-8', errors='replace') as f:
        cur = f.read()
    m = re.search(r'^\s*(\S+)\s+github\.com\s*$', cur, re.M)
    print(f'  github.com -> {m.group(1) if m else "(未固定，走 DNS)"}')

    print('\n=== 3) 当前 git 代理配置 ===')
    try:
        r = subprocess.run(['git', 'config', '--global', '--get',
                            'http.https://github.com/.proxy'], capture_output=True, text=True)
        v = (r.stdout or '').strip()
        print(f'  http.github.proxy = {v if v else "(空=直连，正确)"}')
    except Exception:
        print('  读取失败')

    if not args.fix:
        print('\n提示：加 --fix 可自动把最快 IP 写入 hosts。')
        return 0

    print('\n=== 4) 写入 hosts ===')
    lines = [l for l in cur.splitlines() if not re.match(r'\s*\S+\s+github\.com\s*$', l)]
    lines.append(f'{best[0]} github.com')
    with open(HOSTS, 'w', encoding='ascii', errors='ignore') as f:
        f.write('\n'.join(lines) + '\n')
    print(f'  已写入 {best[0]} github.com')

    print('\n=== 5) 复测 ===')
    t0 = time.time()
    r = subprocess.run(['curl', '-s', '-o', '/dev/null', '-w', '%{http_code} %{time_total}',
                        '--noproxy', '*', '--max-time', '15', 'https://github.com'],
                       capture_output=True, text=True)
    print(f'  github.com: {r.stdout.strip()}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
