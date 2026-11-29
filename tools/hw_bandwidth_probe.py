#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""内存带宽 + CPU 算力裸测 v2（numpy 向量化，避开 Python 解释器开销）
目的：判断 i7-12650H + DDR4-3200 双通道上，推理上限是 CPU 算力 / 内存频率 / 带宽。

测三项：
1. 内存带宽（numpy 大数组，>> L3 缓存 24MB）
   - read / copy / scale / triad（STREAM 四件套），对照理论 51.2 GB/s
2. CPU 算力（numpy 浮点向量运算，全在 L1/寄存器）
3. 内存延迟（指针追逐，cache-miss 路径）
"""
import sys
import time
import numpy as np

GB = 1024 ** 3
N = 64 * 1024 * 1024  # float32: 256 MB per array（>> L3 24MB，4 数组=1GB < 64GB）

def now():
    return time.perf_counter()


def stream_bench(reps=8):
    """STREAM 风格：copy / scale / add / triad，numpy 底层 C 循环"""
    a = np.ones(N, dtype=np.float32)
    b = np.full(N, 2.0, dtype=np.float32)
    c = np.zeros(N, dtype=np.float32)
    results = {}
    tests = [
        ('copy',  lambda: np.copyto(c, a),                N * 4 * 2),
        ('scale', lambda: np.multiply(b, 3.0, out=c),     N * 4 * 2),
        ('add',   lambda: np.add(a, b, out=c),            N * 4 * 3),
        ('triad', lambda: np.add(a, b * 3.0, out=c),      N * 4 * 3),
    ]
    # warmup
    for _, fn, _ in tests:
        fn()
    for name, fn, bytes_op in tests:
        ts = []
        for _ in range(reps):
            t = now()
            fn()
            ts.append(now() - t)
        med = sorted(ts)[len(ts)//2]
        results[name] = bytes_op / GB / med
    return results


def cpu_flops(reps=8, size=20_000_000):
    """CPU 纯算力：向量乘加，数据远小于 L3? 不，20M float=80MB 仍在内存；
    改小到 1M float=4MB 放进 L3，测纯算术吞吐"""
    n = 1_000_000
    x = np.random.rand(n).astype(np.float32)
    y = np.random.rand(n).astype(np.float32)
    z = np.empty(n, dtype=np.float32)
    np.multiply(x, y, out=z)  # warm
    ts = []
    for _ in range(reps):
        t = now()
        for _ in range(20):
            np.add(z, x * y, out=z)
        ts.append(now() - t)
    med = sorted(ts)[len(ts)//2]
    # 每次 np.add(z, x*y) = 2 flop/element (mul + add)
    return (n * 2 * 20) / med / 1e9


def mem_latency(iterations=100000):
    """伪随机指针追逐：测 cache-miss 延迟（numpy 索引开销大，仅供参考）"""
    a = np.arange(32 * 1024 * 1024, dtype=np.int64)  # 256MB
    mask = len(a) - 1
    idx = 0
    t = now()
    s = 0
    for _ in range(iterations):
        idx = (idx * 6364136223846793005 + 1) & 0x7FFFFFFFFFFFFFFF & mask
        s += a[idx]
    dt = now() - t
    return dt / iterations * 1e9


def main():
    print('硬件: i7-12650H (6P+4E) / DDR4-3200 双通道 / 理论带宽 51.2 GB/s')
    print(f'STREAM 数组: {N*4/GB:.1f} GB each (>> L3 24MB)')
    print('=' * 62)
    print('[内存带宽 STREAM, numpy 向量化]')
    r = stream_bench()
    for k, v in r.items():
        print(f'  {k:8s} {v:6.2f} GB/s  ({v/51.2*100:4.0f}% of 理论)')
    print('[CPU 算力]')
    gf = cpu_flops()
    print(f'  单线程向量乘加 {gf:6.2f} GFLOP/s')
    print('[内存延迟]')
    try:
        lat = mem_latency()
        print(f'  随机读延迟   {lat:6.1f} ns')
    except Exception as e:
        print(f'  随机读延迟 ERR {e}')
    print('=' * 62)
    print('说明: numpy 向量化已消除 Python 循环开销，但沙箱派生进程可能被 CPU 限速，')
    print('      绝对值偏保守；判据看相对量级与 STREAM 占理论带宽比例。')


if __name__ == '__main__':
    main()
