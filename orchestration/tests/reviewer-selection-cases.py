# SPDX-License-Identifier: AGPL-3.0-only
import sys
sys.dont_write_bytecode = True
import argparse
import importlib.util
from pathlib import Path
import unittest

path = Path(__file__).resolve().parents[1]/'reviewer/review-pr.py'
spec = importlib.util.spec_from_file_location('review_pr', path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class Selection(unittest.TestCase):
    def command(self, labels, head='a'*40, state='OPEN', options=()):
        args = argparse.Namespace(pr=1, head='a'*40, repo='example/project', clone=Path('/fixture'),
                                  reviewer_account='reviewer', claude='claude', lane='lane',
                                  sol_setup=None, opus_args=list(options))
        facts = dict(headRefOid=head, state=state, labels=[dict(name=x) for x in labels])
        return module.review_command(args, facts)

    def test_codex_selects_opus(self):
        self.assertTrue(self.command(['builder:codex'])[0].endswith('/opus-review.sh'))

    def test_opus_selects_sol(self):
        self.assertTrue(self.command(['builder:opus'])[0].endswith('/sol-pr-cf.sh'))

    def test_existing_unlabelled_pr_selects_sol(self):
        self.assertTrue(self.command([])[0].endswith('/sol-pr-cf.sh'))

    def test_ambiguous_builder_refused(self):
        with self.assertRaises(ValueError): self.command(['builder:codex', 'builder:opus'])

    def test_stale_refused(self):
        with self.assertRaises(ValueError): self.command(['builder:codex'], head='b'*40)

    def test_closed_refused(self):
        with self.assertRaises(ValueError): self.command(['builder:codex'], state='MERGED')

    def test_opus_options_cannot_change_sol(self):
        with self.assertRaises(ValueError): self.command([], options=['--fix-from', 'b'*40])


if __name__ == '__main__':
    unittest.main()
