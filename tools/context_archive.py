#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""context_archive.py — 外部上下文归档 + 混合检索（2026-12-02）

无限上下文的数据底座：把 dsh 会话（zstd）里的可检索内容抽出来存 SQLite，
用 FTS5 词法检索 + 可选 embedding 向量检索，按需注入到 35B 上下文。

设计原则（今晚已验证）：
  1. append-only：只往归档库加记录，绝不改写历史消息 → 零 KV 后缀税
  2. 事实优先：只索引 assistant 正文 / tool result / 用户原话 / 压缩摘要；
     不索引 reasoning 里的一次性念头（context rot 来源）
  3. 可验证：每条记录带 sid + seq + 来源类型，检索结果可溯源

用法：
  python tools/context_archive.py index <会话目录> [--db <path>]
  python tools/context_archive.py search "查询" [--db <path>] [--limit 5]
  python tools/context_archive.py stats [--db <path>]
"""
import argparse
import glob
import json
import os
import sqlite3
import sys

try:
    import zstandard as zstd
except ImportError:
    zstd = None

DEFAULT_DB = 'D:/Brain/dsh-data/context_archive.sqlite3'
SESSION_GLOB = 'D:/Brain/dsh-data/sessions/**/session.v4.jsonl.zstd'


def connect(db_path=DEFAULT_DB):
    os.makedirs(os.path.dirname(db_path), exist_ok=True)
    con = sqlite3.connect(db_path)
    con.execute('PRAGMA journal_mode=WAL')
    con.execute('''CREATE TABLE IF NOT EXISTS docs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sid TEXT NOT NULL,
        seq INTEGER,
        kind TEXT NOT NULL,
        text TEXT NOT NULL,
        created TEXT
    )''')
    con.execute('CREATE INDEX IF NOT EXISTS idx_docs_sid ON docs(sid)')
    con.execute('CREATE INDEX IF NOT EXISTS idx_docs_kind ON docs(kind)')
    # 向量列（SQLite 原生无 vector 类型，用 BLOB 存 float32）
    try:
        con.execute('ALTER TABLE docs ADD COLUMN embedding BLOB')
    except sqlite3.Error:
        pass  # 列已存在
    try:
        con.execute('CREATE VIRTUAL TABLE IF NOT EXISTS docs_fts USING fts5(text, content="docs", content_rowid="id")')
    except sqlite3.Error:
        pass
    return con


def text_of_block(b):
    if not isinstance(b, dict):
        return ''
    if b.get('type') in ('text', 'output_text'):
        return str(b.get('text', ''))
    # 不索引 reasoning：一次性念头是 context rot 来源
    return ''


def message_text(msg):
    if not isinstance(msg, dict):
        return ''
    c = msg.get('content', [])
    if isinstance(c, str):
        return c
    if isinstance(c, list):
        return '\n'.join(filter(None, (text_of_block(b) for b in c)))
    return ''


def index_session(con, path):
    if zstd is None:
        raise RuntimeError('zstandard not installed')
    sid = os.path.basename(os.path.dirname(path))
    inserted = 0
    raw = zstd.ZstdDecompressor().stream_reader(open(path, 'rb')).read()
    for line in raw.decode('utf-8', errors='replace').splitlines():
        try:
                o = json.loads(line)
        except Exception:
                continue
        e = o.get('event', o)
        t = e.get('type', '')
        data = e.get('data', {}) or {}
        seq = e.get('seq')
        txt = ''
        kind = ''
        if t == 'user/message':
                txt, kind = message_text(data.get('message')), 'user'
        elif t == 'assistant/message':
                txt, kind = message_text(data.get('message')), 'assistant'
        elif t == 'tool/result':
                txt, kind = message_text(data.get('message')), 'tool_result'
        elif t == 'compaction/summary':
                s = data.get('summary', [])
                txt = '\n'.join(filter(None, (text_of_block(b) for b in s))) if isinstance(s, list) else str(s)
                kind = 'summary'
        if not txt or len(txt.strip()) < 8:
                continue
        # 幂等：同 sid+seq+kind 不重复插
        exists = con.execute('SELECT 1 FROM docs WHERE sid=? AND seq=? AND kind=? LIMIT 1',
                                 (sid, seq, kind)).fetchone()
        if exists:
                continue
        cur = con.execute('INSERT INTO docs(sid,seq,kind,text,created) VALUES(?,?,?,?,?)',
                              (sid, seq, kind, txt[:20000], data.get('ts') or ''))
        try:
                con.execute('INSERT INTO docs_fts(rowid,text) VALUES(?,?)', (cur.lastrowid, txt[:20000]))
        except sqlite3.Error:
                pass
        inserted += 1
    return inserted


def index_live_jsonl(con, path):
    """索引实时归档 JSONL（harness post-execute 写入），返回新增条数"""
    if not os.path.exists(path):
        return 0
    n = 0
    with open(path, 'r', encoding='utf-8', errors='replace') as fh:
        for line in fh:
            try:
                o = json.loads(line)
            except Exception:
                continue
            sid, tool, text = o.get('sid', ''), o.get('tool', ''), o.get('text', '')
            if not text or len(text) < 8:
                continue
            # 幂等：同 sid+tool+text前80字+ts 不重复
            key = (sid, tool, text[:80], o.get('ts', ''))
            if con.execute('SELECT 1 FROM docs WHERE sid=? AND kind=? AND substr(text,1,80)=? AND created=? LIMIT 1',
                           (sid, 'live_' + tool, text[:80], o.get('ts', ''))).fetchone():
                continue
            cur = con.execute('INSERT INTO docs(sid,seq,kind,text,created) VALUES(?,?,?,?,?)',
                              (sid, o.get('step'), 'live_' + tool, text[:20000], o.get('ts', '')))
            try:
                con.execute('INSERT INTO docs_fts(rowid,text) VALUES(?,?)', (cur.lastrowid, text[:20000]))
            except sqlite3.Error:
                pass
            n += 1
    return n


def cmd_index(args):
    con = connect(args.db)
    # 先索引实时 JSONL（如果有）
    live = getattr(args, 'live', 'D:/Brain/dsh-data/context_live.jsonl')
    n_live = index_live_jsonl(con, live)
    con.commit()
    if n_live:
        print('live JSONL: %d new docs' % n_live, file=sys.stderr)
    files = glob.glob(args.session_glob, recursive=True)
    if args.limit:
        files = files[:args.limit]
    total = 0
    for i, f in enumerate(files):
        try:
            n = index_session(con, f)
            con.commit()
            total += n
            if (i + 1) % 100 == 0:
                print('indexed %d/%d sessions, %d docs' % (i + 1, len(files), total), file=sys.stderr)
        except Exception as e:
            print('skip %s: %s' % (f, str(e)[:100]), file=sys.stderr)
    print('DONE: %d sessions, %d new docs' % (len(files), total))
    return 0


def cmd_search(args):
    con = connect(args.db)
    q = ' '.join(args.query)
    # FTS5 查询：中文按字切，用 OR 提高召回
    terms = [t for t in q.replace('"', '').split() if t]
    if not terms:
        return 1
    fts_q = ' OR '.join('"%s"' % t.replace('"', '') for t in terms)
    try:
        rows = con.execute('''SELECT d.sid, d.seq, d.kind, substr(d.text,1,?) AS snippet,
                              bm25(docs_fts) AS score
                              FROM docs_fts f JOIN docs d ON d.id=f.rowid
                              WHERE docs_fts MATCH ? ORDER BY score LIMIT ?''',
                           (args.snippet, fts_q, args.limit)).fetchall()
    except sqlite3.Error as e:
        print('FTS error:', e, file=sys.stderr)
        return 1
    for r in rows:
        print('--- [%s] sid=%s seq=%s score=%.3f' % (r[2], r[0], r[1], r[4]))
        print(' '.join(str(r[3]).split())[:args.snippet])
    return 0


def cmd_stats(args):
    con = connect(args.db)
    print('docs:', con.execute('SELECT COUNT(*) FROM docs').fetchone()[0])
    for r in con.execute('SELECT kind, COUNT(*) FROM docs GROUP BY kind ORDER BY 2 DESC'):
        print(' ', r[0], r[1])
    print('sessions:', con.execute('SELECT COUNT(DISTINCT sid) FROM docs').fetchone()[0])
    return 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--db', default=DEFAULT_DB)
    ap.add_argument('--session-glob', default=SESSION_GLOB)
    sub = ap.add_subparsers(dest='cmd')
    p = sub.add_parser('index'); p.add_argument('session_glob', nargs='?'); p.add_argument('--limit', type=int)
    p.set_defaults(func=cmd_index)
    p = sub.add_parser('search'); p.add_argument('query', nargs='+')
    p.add_argument('--limit', type=int, default=5); p.add_argument('--snippet', type=int, default=240)
    p.set_defaults(func=cmd_search)
    p = sub.add_parser('stats'); p.set_defaults(func=cmd_stats)
    args = ap.parse_args()
    if not hasattr(args, 'func'):
        ap.print_help(); return 1
    if args.cmd == 'index' and getattr(args, 'session_glob', None):
        args.session_glob = args.session_glob
    return args.func(args)


if __name__ == '__main__':
    sys.exit(main())
