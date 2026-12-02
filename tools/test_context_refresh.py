#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""内容变更检测单测（2026-12-03）：改库文件后必须能感知并触发重算"""
import sys, os, sqlite3
sys.path.insert(0, 'D:/Brain/publish/dsh-behavior-guard/tools')
import context_archive as ca

DB = 'D:/tmp/test_context_refresh.sqlite3'
if os.path.exists(DB):
    os.remove(DB)
con = ca.connect(DB)

# 1) 插入
assert ca.upsert_doc(con, 's1', 1, 'assistant', '方案A正确', 't1') == 'insert'
# 2) 同内容 → 幂等
assert ca.upsert_doc(con, 's1', 1, 'assistant', '方案A正确', 't1') is None
# 3) 内容变 → update + 清向量
assert ca.upsert_doc(con, 's1', 1, 'assistant', '方案A错误，改用方案B', 't1') == 'update'
r = con.execute('SELECT text, text_hash, embedding FROM docs WHERE sid=?', ('s1',)).fetchone()
assert r[0] == '方案A错误，改用方案B'
assert r[1] == ca.text_hash(r[0])
assert r[2] is None, '内容变了必须清向量，否则旧向量配新文本'
print('PASS upsert detects content change and clears vector')

# 4) 新文档带 hash
assert ca.upsert_doc(con, 's2', 2, 'tool_result', '另一个文档的内容', 't2') == 'insert'
r2 = con.execute('SELECT text_hash FROM docs WHERE sid=?', ('s2',)).fetchone()
assert r2[0] == ca.text_hash('另一个文档的内容')
print('PASS new doc has text_hash')

# 5) live JSONL 路径（match_by_text）
assert ca.upsert_doc(con, 's3', 3, 'live_smart_read', '实时归档内容一', 't3', True) == 'insert'
assert ca.upsert_doc(con, 's3', 3, 'live_smart_read', '实时归档内容一', 't3', True) is None
assert ca.upsert_doc(con, 's3', 3, 'live_smart_read', '实时归档内容二', 't3', True) == 'update'
print('PASS live JSONL upsert')

con.close()
print('\nALL PASS')
