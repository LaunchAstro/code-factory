#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
import importlib.util, pathlib, unittest
p = pathlib.Path(__file__).resolve().parents[2] / 'orchestration/reviewer/opus_review.py'
import sys
sys.dont_write_bytecode = True
sys.path.insert(0, str(p.parent))
s = importlib.util.spec_from_file_location('opus_review', p)
m = importlib.util.module_from_spec(s)
s.loader.exec_module(m)
HEAD = 'a' * 40

class Record(unittest.TestCase):

    def body(self, verdict='approve'):
        return f'Read all changed paths.\nReviewer: Opus 5.5 (medium)\nModel: claude-opus-5-5\nHead SHA: {HEAD}\nVerdict: {verdict}\nCode review: ' + ('no findings' if verdict == 'approve' else 'changes requested')

    def test_approve(self):
        self.assertEqual(m.validate_record(self.body(), HEAD), 'approve')

    def test_refusal(self):
        self.assertEqual(m.validate_record('Criterion: correctness\nscenario\n' + self.body('changes requested'), HEAD), 'changes requested')

    def test_finding_refuses_approval(self):
        with self.assertRaises(ValueError):
            m.validate_record('Criterion: correctness\n' + self.body(), HEAD)

    def test_coverage_refuses_approval(self):
        with self.assertRaises(ValueError):
            m.validate_record('Coverage: unrun required test\n' + self.body(), HEAD)

    def test_wrong_head(self):
        with self.assertRaises(ValueError):
            m.validate_record(self.body(), 'b' * 40)

    def test_duplicate(self):
        with self.assertRaises(ValueError):
            m.validate_record('Verdict: approve\n' + self.body(), HEAD)

    def test_coverage_only_refusal(self):
        body = 'Coverage: check not run\n' + self.body('changes requested').replace('Code review: changes requested', 'Code review: no findings')
        self.assertEqual(m.validate_record(body, HEAD), 'changes requested')

    def test_formatted_coverage_refuses_approval(self):
        for prefix in ('- Coverage:', '**Coverage:**', '1. Criterion:', '> Finding:', '### Coverage:', '• Coverage:', '| Coverage |'):
            with self.subTest(prefix=prefix), self.assertRaises(ValueError):
                m.validate_record(prefix + ' required proof missing\n' + self.body(), HEAD)

    def test_prose_after_record(self):
        with self.assertRaises(ValueError):
            m.validate_record(self.body() + '\nMore text', HEAD)
if __name__ == '__main__':
    unittest.main()
