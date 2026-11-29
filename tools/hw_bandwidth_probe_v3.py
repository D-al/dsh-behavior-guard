#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""内存带宽 + CPU 算力裸测 v3（修正 v2 的临时数组与 BLAS 线程问题）

v2 问题:
- triad = a + b*3.0 创建临时数组 → 测的是 malloc 不是带宽
- CPU = np.add(z, x*y) 同样临时数组 + OpenBLAS MAX_THREADS=2 → 1.27 GFLOP/s 假象

v3 修正:
- STREAM 全部用 out= 参数，零临时分配
- CPU 算力用 np.dot (走 OpenBLAS GEMM, 可多线程) + 显式 threadpoolctl 控线程
- 数组 256MB >> L3 24MB
"""
import time
import numpy as np

GB = 1024 ** 3
N = 64 * 1024 * 1024  # float32 256MB


def now():
    return time.perf_counter()


def stream(reps=6):
    a = np.full(N, 1.0, dtype=np.float32)
    b = np.full(N, 2.0, dtype=np.float32)
    c = np.empty(N, dtype=np.float32)
    three = np.float32(3.0)
    out = {}
    def copy():
        np.copyto(c, a)
    def scale():
        np.multiply(a, three, out=c)
    def add():
        np.add(a, b, out=c)
    def triad():
        np.multiply(b, three, out=c)
        np.add(a, c, out=c)   # 2 passes, 但零临时分配
    for fn in (copy, scale, add, triad):
        fn()
    for name, fn, nbytes in [
        ('copy', copy, N*4*2), ('scale', scale, N*4*2),
        ('add', add, N*4*3), ('triad(2pass)', triad, N*4*5),
    ]:
        ts = []
        for _ in range(reps):
            t = now(); fn(); ts.append(now()-t)
        med = sorted(ts)[len(ts)//2]
        out[name] = nbytes / GB / med
    return out


def gemm_gflops(n=4000, reps=3, threads=None):
    """用 SGEMM 测真实算力（走 OpenBLAS），n=4000 矩阵 64MB > L3"""
    try:
        from threadpoolctl import threadpool_limits
        ctx = threadpool_limits(limits=threads)
    except Exception:
        ctx = None
    a = np.random.rand(n, n).astype(np.float32)
    b = np.random.rand(n, n).astype(np.float32)
    c = np.empty((n, n), dtype=np.float32)
    np.dot(a, b, out=c)
    ts = []
    for _ in range(reps):
        t = now(); np.dot(a, b, out=c); ts.append(now()-t)
    med = sorted(ts)[len(ts)//2]
    gf = (2 * n**3) / med / 1e9  # SGEMM = 2*n^3 flops
    if ctx:
        ctx.__exit__(None, None, None)
    return gf


def vector_gflops(reps=6, inner=20):
    """纯向量 mul+add，全部 out=，零临时分配"""
    n = 1_000_000  # 4MB, 放 L3
    x = np.random.rand(n).astype(np.float32)
    y = np.random.rand(n).astype(np.float32)
    z = np.empty(n, dtype=np.float32)
    tmp = np.empty(n, dtype=np.float32)
    def once():
        np.multiply(x, y, out=tmp)
        np.add(tmp, z, out=z)
    once()
    ts = []
    for _ in range(reps):
        t = now()
        for _ in range(inner):
            once()
        ts.append(now()-t)
    med = sorted(ts)[len(ts)//2]
    return (n * 2 * 2 * inner) / med / 1e9


def main():
    print('i7-12650H / DDR4-3200 双通道 / 理论 51.2 GB/s')
    print('=' * 64)
    print('[STREAM 带宽, out= 零临时分配]')
    for k, v in stream().items():
        print(f'  {k:14s} {v:6.2f} GB/s ({v/51.2*100:3.0f}%)')
    print('[CPU 算力]')
    print(f'  向量 mul+add(L3内)  {vector_gflops():6.2f} GFLOP/s')
    for th in (1, 2, 4, 8):
        try:
            print(f'  SGEMM {th}线程        {gemm_gflops(threads=th):6.2f} GFLOP/s')
        except Exception as e:
            print(f'  SGEMM {th}线程 ERR {e}')


if __name__ == '__main__':
    main()
