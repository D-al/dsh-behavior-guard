#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""GitHub 稳健推送：自动选最快 IP -> 清代理 -> push -> 校验 -> 失败重试 (2026-12-02)

背景：本机 git push 反复失败的根因有两个，且都是动态的：
  1) HTTPS_PROXY 指向不稳定的本地代理（加速器残留，端口会变：55628 -> 51932），
     对 git 的 CONNECT 隧道返回 502；
  2) github.com 的默认 DNS / 静态 hosts IP 常落到慢节点（8s+），git 因此超时。
     IP 最优性随时间变化，写死单个 IP 不可靠。

本脚本每次推送前重新测速选最快节点，写入 hosts，清代理环境变量，再 push，
push 后校验本地不再领先 origin/main；失败则换新 IP 重试。

用法：
  python tools/gh_push.py                 # 推送当前目录所在仓库
  python tools/gh_push.py --dry-run       # 只诊断，不 push
  python tools/gh_push.py --repo <path>   # 指定仓库
  python tools/gh_push.py --branch <b>    # 指定分支（默认 main）
  python tools/gh_push.py --retries 3     # 失败重试次数（默认 3）

 git alias（可选，一次配置后 git ghp 即可）：
  git config --global alias.ghp '!D:/Python/python.exe D:/Brain/publish/dsh-behavior-guard/tools/gh_push.py'
"""
import argparse
import os
import re
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve()
DEFAULT_REPO = HERE.parent.parent
HOSTS = Path(r'C:\Windows\System32\drivers\etc\hosts')

# 覆盖 GitHub 常见的 443 节点；每次推送前全部测速，取最快且可达者
CANDIDATES = [
    '20.205.243.166',   # 亚太节点，通常最快
    '140.82.121.3',
    '140.82.113.3',
    '140.82.114.3',
    '140.82.112.3',
    '140.82.116.3',
]
PROXY_KEYS = ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY',
              'https_proxy', 'http_proxy', 'all_proxy']


def clean_env():
    """返回去掉代理变量的环境副本（git 走直连）。"""
    env = os.environ.copy()
    for k in PROXY_KEYS:
        env.pop(k, None)
    return env


def probe(ip, timeout=8):
    """curl --resolve 测该 IP 响应时间，返回 (ok, secs)。"""
    cmd = ['curl', '-s', '-o', 'NUL', '-w', '%{http_code} %{time_total}',
           '--noproxy', '*', '--max-time', str(timeout),
           '--resolve', f'github.com:443:{ip}', 'https://github.com']
    try:
        r = subprocess.run(cmd, capture_output=True, text=True,
                           timeout=timeout + 3, env=clean_env())
        parts = (r.stdout or '000 99').split()
        return (parts[0] == '200', float(parts[1]))
    except Exception:
        return (False, 99.0)


def pick_fastest(exclude=()):
    """测所有候选 IP，返回 (ip, secs)；排除集用于重试时避开刚失败的节点。"""
    scored = []
    for ip in CANDIDATES:
        if ip in exclude:
            continue
        ok, secs = probe(ip)
        if ok:
            scored.append((secs, ip))
    if not scored:
        return None
    scored.sort()
    secs, ip = scored[0]
    return (ip, secs)


def current_hosts_ip():
    try:
        cur = HOSTS.read_text(encoding='utf-8', errors='replace')
    except Exception:
        return None, None
    m = re.search(r'^\s*(\S+)\s+github\.com\s*$', cur, re.M)
    return (m.group(1) if m else None), cur


def write_hosts(ip):
    """把 github.com 固定到 ip（保留 hosts 其他行）。"""
    cur_ip, cur = current_hosts_ip()
    if cur is None:
        raise RuntimeError('无法读取 hosts（需管理员权限运行）')
    lines = [l for l in cur.splitlines()
             if not re.match(r'\s*\S+\s+github\.com\s*$', l)]
    lines.append(f'{ip} github.com')
    HOSTS.write_text('\n'.join(lines) + '\n', encoding='ascii', errors='ignore')
    return cur_ip


def ensure_git_noproxy():
    """确保 git 对 github.com 走直连（空代理）。"""
    subprocess.run(['git', 'config', '--global',
                    'http.https://github.com/.proxy', ''],
                   capture_output=True, text=True)


def git(args, cwd, timeout=90):
    r = subprocess.run(['git'] + args, cwd=str(cwd), env=clean_env(),
                       capture_output=True, text=True, timeout=timeout)
    return (r.returncode, (r.stdout or '') + (r.stderr or ''))


def ahead_count(repo, branch):
    """本地领先 origin/<branch> 的提交数。"""
    rc, out = git(['rev-list', '--count', f'origin/{branch}..HEAD'], repo)
    if rc != 0:
        # origin/main 不存在时，视为全部本地提交待推
        rc2, out2 = git(['rev-list', '--count', 'HEAD'], repo)
        return int(out2.strip()) if rc2 == 0 else -1
    try:
        return int(out.strip())
    except ValueError:
        return -1


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dry-run', action='store_true', help='只诊断，不 push')
    ap.add_argument('--force', action='store_true', help='即使已同步也走完整链路（用于自检连通性）')
    ap.add_argument('--repo', default=None, help='仓库路径（默认当前目录）')
    ap.add_argument('--branch', default='main', help='分支（默认 main）')
    ap.add_argument('--retries', type=int, default=3, help='失败重试次数')
    args = ap.parse_args()

    # 默认当前目录（配合 git alias 时更自然）；显式 --repo 优先
    repo = Path(args.repo).resolve() if args.repo else Path.cwd().resolve()
    if not (repo / '.git').exists():
        print(f'错误：{repo} 不是 git 仓库')
        return 2

    ahead = ahead_count(repo, args.branch)
    print(f'仓库: {repo}')
    print(f'分支: {args.branch} | 本地领先: {ahead} 个提交')
    if ahead == 0 and not args.force:
        print('已与远端同步，无需推送。（--force 可强制走完整链路自检）')
        return 0
    if ahead < 0:
        print('无法解析 ahead 状态，仍尝试推送。')

    ensure_git_noproxy()
    print('git github.com 代理已设为直连。')

    excluded = set()
    for attempt in range(1, args.retries + 1):
        print(f'\n--- 第 {attempt}/{args.retries} 次尝试 ---')
        picked = pick_fastest(exclude=excluded)
        if not picked:
            print('所有候选 IP 均不可达，检查基础网络。')
            return 1
        ip, secs = picked
        print(f'最快节点: {ip} ({secs:.2f}s)')
        try:
            old = write_hosts(ip)
            print(f'hosts: {old or "DNS"} -> {ip}')
        except Exception as e:
            print(f'写 hosts 失败: {e}')
            print('（可用管理员权限运行，或手动执行 gh_net_check.py --fix）')
            return 1

        # 复测：确认 hosts 生效后确实可达
        ok, real = probe(ip, timeout=10)
        print(f'复测 github.com: {"OK" if ok else "FAIL"} {real:.2f}s')
        if not ok:
            excluded.add(ip)
            continue

        if args.dry_run:
            print('dry-run：跳过 push。')
            return 0

        print('执行 git push ...')
        try:
            rc, out = git(['push', 'origin', args.branch], repo, timeout=90)
        except subprocess.TimeoutExpired:
            print('push 超时（90s）')
            excluded.add(ip)
            continue
        tail = '\n'.join(out.strip().splitlines()[-4:])
        print(tail)
        if rc != 0:
            print('push 失败，换节点重试。')
            excluded.add(ip)
            continue

        # 校验：确认真的同步了
        time.sleep(1)
        remain = ahead_count(repo, args.branch)
        if remain == 0:
            print(f'\n✅ 推送成功并校验通过（{ip}）：本地已与 origin/{args.branch} 同步。')
            return 0
        else:
            print(f'\n⚠ push 返回成功但仍有 {remain} 个提交领先，继续重试。')
            excluded.add(ip)

    print(f'\n❌ {args.retries} 次尝试均失败。建议：')
    print('  1) python tools/gh_net_check.py  # 看当前哪个 IP 可达')
    print('  2) 检查 HTTPS_PROXY 是否指向可用代理')
    print('  3) 网络恢复后重跑本脚本')
    return 1


if __name__ == '__main__':
    sys.exit(main())
