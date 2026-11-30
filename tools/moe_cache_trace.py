#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""MoE cache 命中率分析（2026-12-01）

背景：llama.cpp v1.1.0 新增 LLAMA_MOE_CACHE_TRACE，导出每次查表的专家选择。
log_stats() 因在析构函数里，强杀拿不到；但 trace 文件本身可用本脚本离线分析。

用法:
  1. 设环境变量 LLAMA_MOE_CACHE_TRACE=<path> 起 llama-server
  2. 跑真实负载
  3. python tools/moe_cache_trace.py <trace.bin> [--cap N]

输出：分 group 的 LRU 命中率曲线 + 当前配置估算
"""
import struct, sys
from collections import defaultdict, OrderedDict, Counter


def parse(path):
    data = open(path, 'rb').read()
    if data[:4] != b'MCT1':
        raise ValueError('不是 MCT1 格式')
    layers, nexpert, ngroups = struct.unpack_from('<III', data, 4)
    off = 16
    groups = []
    for gi in range(ngroups):
        gid, ne, nl = struct.unpack_from('<III', data, off); off += 12
        gl = list(struct.unpack_from('<%dI' % nl, data, off)); off += 4*nl
        split, split_sum = struct.unpack_from('<dd', data, off); off += 16
        host_bytes, dev_host_bytes, align = struct.unpack_from('<QQQ', data, off); off += 24
        nref, = struct.unpack_from('<I', data, off); off += 4
        off += 8*nref  # skip refs nb[2]
        groups.append({'gid': gid, 'ne': ne, 'layers': set(gl),
                       'split': split, 'host_bytes': host_bytes, 'nref': nref,
                       'expert_bytes': host_bytes / ne if ne else 0})
    recs = []
    while off + 12 <= len(data):
        il, nused, nids = struct.unpack_from('<iii', data, off); off += 12
        if nids < 0 or nids > 100000 or off + 4*nids > len(data):
            break
        ids = struct.unpack_from('<%di' % nids, data, off); off += 4*nids
        recs.append((il, nused, ids))
    return groups, recs


def gid_for_layer(il, groups):
    for gi, g in enumerate(groups):
        if il in g['layers']:
            return gi
    return None


def analyze(path, caps=None):
    caps = caps or [32, 48, 64, 96, 128, 160, 192, 224, 256]
    groups, recs = parse(path)
    print('layers/groups:', len(groups), 'records:', len(recs))
    for gi, g in enumerate(groups):
        print('group%d: experts=%d layers=%d expert_bytes=%.1f MiB split=%.4f' %
              (gi, g['ne'], len(g['layers']), g['expert_bytes']/1024/1024, g['split']))

    per_group = defaultdict(list)
    for il, nused, ids in recs:
        gi = gid_for_layer(il, groups)
        if gi is not None:
            per_group[gi].extend(ids)

    print('\n=== 分 group LRU 命中率 ===')
    print('%8s %12s' % ('cap/group', 'hit rate'))
    for cap in caps:
        hits = total = 0
        for gi, ids in per_group.items():
            lru = OrderedDict(); h = 0
            for eid in ids:
                if eid in lru:
                    h += 1; lru.move_to_end(eid)
                else:
                    lru[eid] = 1
                    if len(lru) > cap:
                        lru.popitem(last=False)
            hits += h; total += len(ids)
        print('%8d %11.1f%%' % (cap, 100.0*hits/total if total else 0))

    # 估算当前 cache 能放多少 slot（按最大 group 的 expert_bytes）
    g0 = groups[0]
    print('\n=== 当前配置估算 ===')
    print('group0 每专家 %.1f MiB' % (g0['expert_bytes']/1024/1024))
    for mib in [512, 1024, 1350, 1536, 1830, 2048, 2304, 3072]:
        slots = int(mib * 1024 * 1024 / g0['expert_bytes']) if g0['expert_bytes'] else 0
        # 线性插值命中率
        rate = None
        for i in range(1, len(caps)):
            if caps[i-1] <= slots <= caps[i]:
                lo = caps[i-1]; hi = caps[i]
                # 需要上表数据，简化重算
                rate = (lo, hi)
                break
        print('cache %5d MiB → ~%3d slots/group' % (mib, slots))


if __name__ == '__main__':
    analyze(sys.argv[1] if len(sys.argv) > 1 else 'D:/tmp/dsh-investigate/moe_trace.bin')
