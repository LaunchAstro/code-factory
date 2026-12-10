#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Select the independent reviewer from the PR's builder label."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess


def review_command(args, facts):
    if facts['headRefOid'] != args.head or facts['state'] != 'OPEN':
        raise ValueError('PR is closed or the requested head moved')
    labels = {item['name'] for item in facts['labels']}
    if any(label.lower().startswith('builder:') and label not in {'builder:codex', 'builder:opus'} for label in labels):
        raise ValueError('unknown or miscased builder label')
    if {'builder:codex', 'builder:opus'} <= labels:
        raise ValueError('conflicting builder labels')
    here = Path(__file__).resolve().parent
    if 'builder:codex' in labels:
        return [str(here/'opus-review.sh'), str(args.pr), args.head, '--repo', args.repo,
                '--clone', str(args.clone), '--reviewer-account', args.reviewer_account,
                '--claude', args.claude, *args.opus_args]
    if args.opus_args:
        raise ValueError('Opus options supplied for a Sol review; use sol-pr-cf.sh for Sol fix passes')
    setup = ['--setup', str(args.sol_setup)] if args.sol_setup else []
    return [str(here/'sol-pr-cf.sh'), '--repo', args.repo, *setup, str(args.pr), args.lane]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('pr', type=int)
    parser.add_argument('head')
    parser.add_argument('--repo', required=True)
    parser.add_argument('--clone', type=Path, required=True)
    parser.add_argument('--reviewer-account', required=True)
    parser.add_argument('--claude', default='claude')
    parser.add_argument('--lane', required=True)
    parser.add_argument('--sol-setup', type=Path)
    args, args.opus_args = parser.parse_known_args()
    if args.pr < 1 or not re.fullmatch('[0-9a-f]{40}', args.head):
        parser.error('need a positive PR number and full head SHA')
    if not re.fullmatch(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+', args.repo):
        parser.error('need owner/repository')
    facts = json.loads(subprocess.check_output(
        ['gh', 'pr', 'view', str(args.pr), '-R', args.repo,
         '--json', 'headRefOid,state,labels'], text=True))
    try:
        command = review_command(args, facts)
    except ValueError as error:
        parser.error(str(error))
    os.execv(command[0], command)


if __name__ == '__main__':
    main()
