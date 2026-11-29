#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""harness_loop 单测：水位触发 + 三级分诊 + 循环开关。"""
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness_loop import (load_loop, triage, should_wake, should_propose,
                          extract_signatures, P0_SIGNATURES, P1_SIGNATURES)


class TestLoadLoop(unittest.TestCase):
    def test_running_true(self):
        with tempfile.NamedTemporaryFile('w', suffix='.json', delete=False, encoding='utf-8') as f:
            json.dump({'running': True, 'paused_by': '', 'ts': 'x'}, f)
            p = f.name
        try:
            self.assertTrue(load_loop(p)['running'])
        finally:
            os.unlink(p)

    def test_missing_file_fail_closed(self):
        r = load_loop('/nonexistent/loop.json')
        self.assertFalse(r['running'])
        self.assertEqual(r['paused_by'], 'fail-closed')

    def test_corrupt_file_fail_closed(self):
        with tempfile.NamedTemporaryFile('w', suffix='.json', delete=False) as f:
            f.write('not json')
            p = f.name
        try:
            self.assertFalse(load_loop(p)['running'])
        finally:
            os.unlink(p)


class TestTriage(unittest.TestCase):
    def test_p0_high_risk(self):
        t = triage(['step_hard_stop', 'verify_bypassed'])
        self.assertEqual(len(t['p0']), 2)
        self.assertEqual(t['p1'], [])
        self.assertEqual(t['p2'], [])

    def test_p1_batched(self):
        t = triage(['d1_probe_guard', 'tool_detour'])
        self.assertEqual(len(t['p1']), 2)
        self.assertEqual(t['p0'], [])

    def test_p2_archive(self):
        t = triage(['some_random_kind', 'reflact_align'])
        self.assertEqual(len(t['p2']), 2)

    def test_dedup(self):
        t = triage(['d1_probe_guard', 'd1_probe_guard'])
        self.assertEqual(len(t['p1']), 1)

    def test_seen_before_skipped(self):
        t = triage(['d1_probe_guard'], seen_before={'d1_probe_guard'})
        self.assertEqual(t['p1'], [])

    def test_p0_priority_over_p1(self):
        t = triage(['step_hard_stop', 'tool_detour'])
        self.assertEqual(len(t['p0']), 1)
        self.assertEqual(len(t['p1']), 1)


class TestShouldWake(unittest.TestCase):
    def test_zero_new_data_never_wakes(self):
        r = should_wake({}, [], 0, loop={'running': True})
        self.assertFalse(r['wake'])
        self.assertEqual(r['reason'], 'no_new_data')

    def test_paused_never_wakes(self):
        r = should_wake({}, ['step_hard_stop'], 100, loop={'running': False})
        self.assertFalse(r['wake'])
        self.assertEqual(r['reason'], 'loop_paused')

    def test_p0_wakes_immediately(self):
        r = should_wake({}, ['step_hard_stop'], 1, loop={'running': True})
        self.assertTrue(r['wake'])
        self.assertEqual(r['reason'], 'p0_immediate')

    def test_water_mark_traces(self):
        r = should_wake({}, [], 50, loop={'running': True})
        self.assertTrue(r['wake'])
        self.assertEqual(r['reason'], 'water_mark')

    def test_water_mark_signatures(self):
        r = should_wake({}, ['unknown_kind'] * 20, 0, loop={'running': True})
        self.assertTrue(r['wake'])
        self.assertEqual(r['reason'], 'water_mark')

    def test_below_water_mark(self):
        r = should_wake({}, ['unknown_kind'] * 3, 10, loop={'running': True})
        self.assertFalse(r['wake'])
        self.assertEqual(r['reason'], 'below_water_mark')

    def test_custom_wake_threshold(self):
        r = should_wake({}, [], 5, wake_cfg={'new_traces': 5}, loop={'running': True})
        self.assertTrue(r['wake'])


class TestShouldPropose(unittest.TestCase):
    def test_p0_immediate(self):
        ok, why = should_propose({'p0': ['x'], 'p1': [], 'p2': []}, [])
        self.assertTrue(ok)
        self.assertEqual(why, 'p0')

    def test_p1_below_batch(self):
        ok, why = should_propose({'p0': [], 'p1': ['a'], 'p2': []}, ['a', 'b'])
        self.assertFalse(ok)
        self.assertEqual(why, 'p1_queued')

    def test_p1_batch_ready(self):
        q = ['a', 'b', 'c', 'd', 'e']
        ok, why = should_propose({'p0': [], 'p1': q, 'p2': []}, q)
        self.assertTrue(ok)
        self.assertEqual(why, 'p1_batch')

    def test_p2_never_proposes(self):
        ok, _ = should_propose({'p0': [], 'p1': [], 'p2': ['a'] * 10}, [])
        self.assertFalse(ok)


class TestExtractSignatures(unittest.TestCase):
    def test_extract_kinds(self):
        rows = [{'kind': 'a'}, {'kind': 'b'}, {'x': 1}]
        self.assertEqual(extract_signatures(rows), ['a', 'b'])

    def test_empty(self):
        self.assertEqual(extract_signatures([]), [])


if __name__ == '__main__':
    n = len(P0_SIGNATURES) + len(P1_SIGNATURES)
    print(f'P0 签名 {len(P0_SIGNATURES)} 条 / P1 签名 {len(P1_SIGNATURES)} 条')
    unittest.main(verbosity=2)
