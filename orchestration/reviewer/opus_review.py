#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Review a pinned PR with subscription Opus; publish one validated record."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
from sol_links import link_problems
REVIEWER = 'Opus 5.5 (medium)'
MODEL = 'claude-opus-5-5'

def run(argv, **kwargs):
    return subprocess.check_output(argv, text=True, **kwargs).strip()

def validate_record(body, head):
    lines = body.splitlines()
    expected = [f'Reviewer: {REVIEWER}', f'Model: {MODEL}', f'Head SHA: {head}']
    for prefix, value in zip(('Reviewer:', 'Model:', 'Head SHA:'), expected):
        if [line for line in lines if line.startswith(prefix)] != [value]:
            raise ValueError('missing, duplicate or incorrect ' + prefix)
    verdicts = [line[9:] for line in lines if line.startswith('Verdict: ')]
    if len(verdicts) != 1 or verdicts[0] not in ('approve', 'changes requested'):
        raise ValueError('need exactly one valid verdict')
    verdict = verdicts[0]
    code_lines = [line for line in lines if line.startswith('Code review: ')]
    if len(code_lines) != 1 or code_lines[0] not in ('Code review: no findings', 'Code review: changes requested'):
        raise ValueError('need exactly one code-review result')
    if verdict == 'approve' and code_lines[0] != 'Code review: no findings':
        raise ValueError('approval has code findings')
    if lines[-5:] != expected + [f'Verdict: {verdict}', code_lines[0]]:
        raise ValueError('incorrect final record')
    if verdict == 'approve' and re.search(r'^[\W\d_]*(?:Criterion|Coverage|Finding)\b', body, re.M):
        raise ValueError('approval has a finding or coverage gap')
    return verdict

def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('pr', type=int)
    ap.add_argument('head')
    ap.add_argument('--repo', required=True)
    ap.add_argument('--clone', type=Path, required=True)
    ap.add_argument('--reviewer-account', required=True)
    ap.add_argument('--claude', default='claude', help='subscription-authenticated Claude CLI or seat launcher')
    ap.add_argument('--policy-root', type=Path, default=Path.home() / '.claude/skills')
    ap.add_argument('--criteria', type=Path)
    ap.add_argument('--checks', type=Path)
    ap.add_argument('--allow-check', action='append', default=[], help='exact existing test command the reviewer may run; only trusted commands')
    ap.add_argument('--fix-from', help='previous full head, for the fix diff only')
    ap.add_argument('--findings', type=Path, help='previous review including every open finding')
    ap.add_argument('--artifacts', type=Path, default=Path.home() / 'Desktop/Agents/temp/cf-opus')
    args = ap.parse_args()
    if args.pr < 1 or not re.fullmatch('[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+', args.repo):
        ap.error('need a positive PR and owner/repository')
    for head in (args.head, args.fix_from):
        if head is not None and (not re.fullmatch('[0-9a-f]{40}', head)):
            ap.error('heads must be full lowercase SHAs')
    if bool(args.fix_from) != bool(args.findings):
        ap.error('fix-from and findings must be supplied together')
    clone = args.clone.resolve()
    gh = ['gh']

    def api(path):
        return json.loads(run(gh + ['api', path]))

    def pr():
        return api(f'repos/{args.repo}/pulls/{args.pr}')

    def pin(j):
        if j['state'] != 'open' or j['head']['sha'] != args.head:
            raise ValueError('PR is closed or head moved')
        if j['head']['repo']['full_name'].lower() != args.repo.lower():
            raise ValueError('fork PR unsupported')
        labels = {x['name'] for x in j['labels']}
        if {label for label in labels if label.lower().startswith('builder:')} != {'builder:codex'}:
            raise ValueError('Opus requires an unambiguous builder:codex label')
    first = pr()
    pin(first)
    if api('user')['login'] != args.reviewer_account:
        raise ValueError('wrong reviewer account')
    remote = run(['git', '-C', str(clone), 'remote', 'get-url', 'origin'])
    if not re.search('[:/]' + re.escape(args.repo) + '(?:\\.git)?$', remote, re.I):
        raise ValueError('clone origin does not match the requested repository')
    args.artifacts.mkdir(parents=True, exist_ok=True)
    folder = Path(tempfile.mkdtemp(prefix=f'opus-pr{args.pr}-{args.head[:7]}-', dir=args.artifacts.resolve()))
    folder.chmod(448)
    print(f'artifacts={folder}', flush=True)
    work = folder / 'source'
    run(['git', 'clone', '-q', '--shared', '--no-checkout', str(clone), str(work)])
    git = ['git', '-C', str(work)]
    for head in (args.head, first['base']['sha'], args.fix_from):
        if head:
            run(git + ['fetch', '-q', remote, head])
    run(git + ['-c', 'core.hooksPath=/dev/null', 'checkout', '-q', '--detach', args.head])
    if link_problems(work):
        raise ValueError('review copy contains unsafe symlinks')
    base = args.fix_from or run(git + ['merge-base', first['base']['sha'], args.head])
    if args.fix_from:
        run(git + ['merge-base', '--is-ancestor', base, args.head])
    empty = run(git + ['hash-object', '-t', 'tree', '--stdin'], input='')
    patch = subprocess.check_output(['git', f'--attr-source={empty}', '-C', str(work), 'diff', '--binary', '--no-ext-diff', '--no-textconv', f'{base}..{args.head}', '--'], text=True)
    (folder / 'review.patch').write_text(patch)
    criteria = args.criteria.read_text() if args.criteria else first['body'] or ''
    if not args.criteria:
        linked = json.loads(run(gh + ['pr', 'view', str(args.pr), '-R', args.repo, '--json', 'closingIssuesReferences']))
        for issue in linked['closingIssuesReferences']:
            issue_repo = issue['repository']['owner']['login'] + '/' + issue['repository']['name']
            criteria += '\n\n' + run(gh + ['issue', 'view', str(issue['number']), '-R', issue_repo, '--json', 'title,body,comments'])
    if not criteria.strip():
        raise ValueError('no review criteria')
    checks = args.checks.read_text() if args.checks else "Use the named targeted checks in the criteria. Required CI is the merge gate's job; report its state only under Notes. Any required proof you cannot run is Coverage and changes requested."
    policy = args.policy_root / 'build-review'
    always = (policy / 'ALWAYS-BLOCKS.md').read_text()
    rubric = (policy / 'REVIEWER.md').read_text().replace("You are Sol (GPT-6.1-Sol at the prompt's risk-selected effort through the assigned shim)", f'You are {REVIEWER}')
    fix = f'Fix pass only: {base}..{args.head}. Answer every earlier finding, and inspect changed dependencies. Earlier review:\n{args.findings.read_text()}' if args.findings else ''
    prompt = Path(__file__).with_name('OPUS-PROMPT.md').read_text().format(repo=args.repo, pr=args.pr, head=args.head, base=base, work=work, patch_path=folder / 'review.patch', criteria=criteria, always=always, rubric=rubric, checks=checks, granted='\n'.join(args.allow_check) or 'None. Use read tools only.', fix=fix, REVIEWER=REVIEWER, MODEL=MODEL)
    (folder / 'prompt.txt').write_text(prompt)
    pin(pr())
    env = {k: v for k, v in os.environ.items() if k not in ('GH_TOKEN', 'GITHUB_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDECODE', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY')}
    command = [args.claude, '-p', '--model', MODEL, '--effort', 'medium', '--output-format', 'json', '--permission-mode', 'dontAsk', '--permission-prompts', 'none', '--tools', 'Read,Glob,Grep,Bash', '--allowedTools', 'Read', 'Glob', 'Grep', *[f'Bash({check})' for check in args.allow_check], '--add-dir', str(folder), '--restricted', '--safe-mode', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence']
    with (folder / 'stderr.log').open('w') as err:
        raw = run(command, input=prompt, cwd=work, env=env, stderr=err, timeout=1800)
    (folder / 'response.json').write_text(raw)
    response = json.loads(raw)
    if response.get('is_error'):
        raise ValueError('Opus run failed; see private artifacts')
    body = response['result'].strip()
    verdict = validate_record(body, args.head)
    if run(git + ['rev-parse', 'HEAD']) != args.head or run(git + ['status', '--porcelain', '--untracked-files=no']):
        raise ValueError('review checkout changed')
    comment = folder / 'comment.md'
    comment.write_text(body + '\n')
    pin(pr())
    url = run(gh + ['pr', 'comment', str(args.pr), '-R', args.repo, '--body-file', str(comment)])
    print('comment=' + url, flush=True)
    pin(pr())
    run(gh + ['api', f'repos/{args.repo}/statuses/{args.head}', '-f', 'context=Sol verdict', '-f', 'state=' + ('success' if verdict == 'approve' else 'failure'), '-f', 'description=Opus 5.5 (medium): ' + verdict, '-f', 'target_url=' + url])
    print(f'verdict={verdict} head={args.head}')
if __name__ == '__main__':
    try:
        main()
    except (ValueError, KeyError, subprocess.SubprocessError) as e:
        print(f'opus-review: refused ({type(e).__name__}): ' + (str(e) if isinstance(e, ValueError) else 'command or response failed; no approval inferred'), file=sys.stderr)
        sys.exit(2)
