#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""service_watchdog.py — 父进程看门狗（2026-12-03）

用途：dsh 被强杀时 ctx.effect disposer 来不及跑，detached 的 embedding 子进程会变孤儿。
本脚本作为中间层：监控 --parent-pid，父死则 taskkill 自己拉起的子进程（按端口精确匹配）。
仅用于无法改源码的外部服务（llama-server embedding）；recall server 自带 --parent-pid。

用法：
  python service_watchdog.py --parent-pid 1234 --kill-port 8092 --child-exe <exe> --child-args "..."
"""
import argparse
import os
import subprocess
import sys
import time


def process_alive(pid):
    if os.name == 'nt':
        import ctypes
        handle = ctypes.windll.kernel32.OpenProcess(0x1000, False, pid)
        if not handle:
            return False
        code = ctypes.c_ulong()
        ok = ctypes.windll.kernel32.GetExitCodeProcess(handle, ctypes.byref(code))
        ctypes.windll.kernel32.CloseHandle(handle)
        return bool(ok) and code.value == 259  # STILL_ACTIVE
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def harness_alive():
    """dsh 主进程是否存在。Windows 用 tasklist 精确匹配进程名。"""
    if os.name == 'nt':
        try:
            out = subprocess.run(['tasklist', '/FI', 'IMAGENAME eq DeepSeek Harness.exe', '/NH'],
                                 capture_output=True, text=True, timeout=5)
            return 'DeepSeek Harness.exe' in (out.stdout or '')
        except Exception:
            return True  # 检测失败时 fail-safe：不误杀
    return process_alive(_HARNESS_PID_HINT)


_HARNESS_PID_HINT = 0


def kill_by_port(port):
    """按命令行 --port N 精确匹配杀进程树，不误伤其它服务"""
    if os.name != 'nt':
        return
    ps = ("Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match '--port\\s+%d\\b' } "
          "| ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }" % port)
    try:
        subprocess.run(['powershell', '-NoProfile', '-Command', ps],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
    except Exception:
        pass


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--parent-pid', type=int, required=True)
    ap.add_argument('--kill-port', type=int, required=True)
    ap.add_argument('--child-exe', default='')
    ap.add_argument('--child-args', default='')
    ap.add_argument('--poll', type=float, default=2.0)
    args = ap.parse_args()

    # 可选：watchdog 自己拉起子进程（本插件中 embedding 由 Node 直接 spawn，
    # 这里只做监控，child-exe 留空）
    print('watchdog ready: parent=%d kill-port=%d' % (args.parent_pid, args.kill_port), flush=True)
    # 关键（2026-12-03 实测）：parent_pid 是插件 fiber 进程，dsh 热重载/重启时它会先死，
    # 但 dsh 主进程还活着 —— 若只判 parent 会误杀刚起的服务（实测：重启后服务又被杀）。
    # 改为直接监控 harness 主进程存在性：dsh 整体退出才清理，reload 不误杀。
    while True:
        time.sleep(args.poll)
        if not harness_alive():
            print('no harness process, killing port %d' % args.kill_port, flush=True)
            kill_by_port(args.kill_port)
            sys.exit(0)


if __name__ == '__main__':
    main()
