# SPDX-License-Identifier: AGPL-3.0-only
import sys
sys.dont_write_bytecode = True
import argparse
import importlib.util
from pathlib import Path
import unittest
import os
import subprocess
import tempfile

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

    def test_unknown_or_miscased_builder_refused(self):
        for label in ('builder:sol', 'builder:astra', 'Builder:Codex', 'builder:Codex'):
            for labels in ([label], [label, 'builder:codex']):
                with self.subTest(labels=labels), self.assertRaises(ValueError):
                    self.command(labels)

    def test_local_preflight_precedes_github(self):
        with tempfile.TemporaryDirectory() as scratch:
            root = Path(scratch)
            bins = root/'bin'
            bins.mkdir()
            marker = root/'github-called'
            gh = bins/'gh'
            gh.write_text('#!/bin/sh\n: > "$GH_MARKER"\n')
            gh.chmod(0o755)
            env = dict(os.environ, HOME=scratch, PATH=f'{bins}:/usr/bin:/bin', GH_MARKER=str(marker))
            result = subprocess.run(['/bin/zsh', str(path.with_name('sol-pr-cf.sh')), '1', 'fixture'],
                                    env=env, text=True, capture_output=True, timeout=10)
            self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
            self.assertIn('no codex found', result.stdout)
            self.assertFalse(marker.exists(), 'local preflight must not call GitHub')

    def test_direct_sol_refuses_codex_and_unknown_builders(self):
        with tempfile.TemporaryDirectory() as scratch:
            root = Path(scratch)
            bins = root/'bin'
            bins.mkdir()
            gh = bins/'gh'
            gh.write_text('#!/bin/sh\nprintf "%s\\n" "$BUILDER_LABEL"\n')
            codex = bins/'codex'
            codex.write_text('#!/bin/sh\necho "codex-cli 0.162.1"\n')
            for executable in (gh, codex):
                executable.chmod(0o755)
            kit = root/'.cache/code-factory/orchestration/reviewer'
            kit.mkdir(parents=True)
            (kit/'codex-shim.sh').write_text('codex_slot() { "$@"; }\n')
            (kit/'sol_links.py').write_text('')
            for label in ('builder:codex', 'builder:astra', 'Builder:Codex'):
                env = dict(os.environ, HOME=scratch, PATH=f'{bins}:/usr/bin:/bin', BUILDER_LABEL=label)
                result = subprocess.run(['/bin/zsh', str(path.with_name('sol-pr-cf.sh')), '1', 'fixture'],
                                        env=env, text=True, capture_output=True, timeout=10)
                self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
                self.assertIn('builder', result.stdout)
                self.assertFalse((root/'Desktop').exists(), 'refusal must not create a review copy')

    def test_stale_refused(self):
        with self.assertRaises(ValueError): self.command(['builder:codex'], head='b'*40)

    def test_closed_refused(self):
        with self.assertRaises(ValueError): self.command(['builder:codex'], state='MERGED')

    def test_opus_options_cannot_change_sol(self):
        with self.assertRaises(ValueError): self.command([], options=['--fix-from', 'b'*40])


if __name__ == '__main__':
    unittest.main()
