#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
import json, os, pathlib, subprocess, tempfile, unittest
ROOT = pathlib.Path(__file__).resolve().parents[2]

class Runner(unittest.TestCase):

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.d = pathlib.Path(self.temp.name)
        self.repo = self.d / 'source'
        self.home = self.d / 'home'
        self.bin = self.home / 'bin'
        self.bin.mkdir(parents=True)

        def git(*a):
            return subprocess.check_output(['git', *a], text=True, stderr=subprocess.DEVNULL).strip()
        git('init', '-q', '-b', 'main', str(self.repo))
        for k, v in [('user.name', 'Fixture'), ('user.email', 'fixture@example.invalid'), ('commit.gpgsign', 'false')]:
            git('-C', str(self.repo), 'config', k, v)
        (self.repo / 'a').write_text('base')
        git('-C', str(self.repo), 'add', 'a')
        git('-C', str(self.repo), 'commit', '-qm', 'base')
        self.base = git('-C', str(self.repo), 'rev-parse', 'HEAD')
        (self.repo / 'a').write_text('change')
        git('-C', str(self.repo), 'commit', '-qam', 'change')
        self.head = git('-C', str(self.repo), 'rev-parse', 'HEAD')
        remote = self.d / 'LaunchAstro/fixture.git'
        remote.parent.mkdir()
        git('clone', '-q', '--bare', str(self.repo), str(remote))
        git('-C', str(self.repo), 'remote', 'add', 'origin', str(remote))
        policy = self.home / '.claude/skills/build-review'
        policy.mkdir(parents=True)
        for name in ('ALWAYS-BLOCKS.md', 'REVIEWER.md'):
            (policy / name).write_text('Read the full diff. Coverage gaps refuse approval.')
        (self.bin / 'claude-fixture').write_text("#!/usr/bin/env python3\nimport json,os,sys\nprompt=sys.stdin.read();a=sys.argv\nassert a[a.index('--model')+1]=='claude-opus-5-5'\nassert a[a.index('--effort')+1]=='medium'\nassert a[a.index('--permission-mode')+1]=='dontAsk'\nassert a[a.index('--permission-prompts')+1]=='none'\nassert '--restricted' in a and '--safe-mode' in a\nassert 'Bash(python3 -B orchestration/tests/opus-record-cases.py)' in a\nassert 'GH_TOKEN' not in os.environ and 'ANTHROPIC_API_KEY' not in os.environ\nj=json.load(open(os.environ['FIXTURE']))\nbody=('Coverage: required check unrun\\n' if j['case']=='coverage' else '')+'Read all changes.\\nReviewer: Opus 5.5 (medium)\\nModel: claude-opus-5-5\\nHead SHA: '+j['head']+'\\nVerdict: approve\\nCode review: no findings'\nprint(json.dumps({'is_error':False,'result':body}))\nopen(os.environ['MODEL_DONE'],'w').close()\n")
        (self.bin / 'gh').write_text("#!/usr/bin/env python3\nimport json,os,pathlib,sys\nj=json.load(open(os.environ['FIXTURE']));a=sys.argv\nif a[1]=='api' and a[2]=='user': print(json.dumps({'login':'reviewer-fixture'}))\nelif a[1]=='api' and '/pulls/' in a[2]:\n head='b'*40 if j['case']=='moved' and pathlib.Path(os.environ['MODEL_DONE']).exists() else j['head']\n print(json.dumps({'state':'open','head':{'sha':head,'repo':{'full_name':'LaunchAstro/fixture'}},'base':{'sha':j['base']},'labels':[{'name':'builder:codex'}],'body':'1. Review fixture'}))\nelif a[1:3]==['pr','view']:print(json.dumps({'closingIssuesReferences':[{'number':7,'repository':{'owner':{'login':'Elsewhere'},'name':'specs'}}] if j['case']=='crossrepo' else []}))\nelif a[1:3]==['issue','view']:\n assert a[a.index('-R')+1]=='Elsewhere/specs'\n print('{}')\nelif a[1:3]==['pr','comment']:\n with open(os.environ['POSTS'],'a') as f:f.write('comment\\n')\n print('https://github.com/LaunchAstro/fixture/pull/1#issuecomment-1')\nelif a[1]=='api' and '/statuses/' in a[2]:\n with open(os.environ['POSTS'],'a') as f:f.write('status\\n')\n print('{}')\nelse:sys.exit('unexpected call')\n")
        for f in self.bin.iterdir():
            f.chmod(493)
        self.fixture = self.d / 'fixture.json'
        self.posts = self.d / 'posts'
        self.posts.write_text('')
        self.env = dict(os.environ, HOME=str(self.home), PATH=str(self.bin) + ':' + os.environ['PATH'], FIXTURE=str(self.fixture), MODEL_DONE=str(self.d / 'done'), POSTS=str(self.posts), GH_TOKEN='fixture-credential', ANTHROPIC_API_KEY='must-not-reach-model')

    def tearDown(self):
        self.temp.cleanup()

    def check(self, case, okay):
        self.fixture.write_text(json.dumps(dict(case=case, head=self.head, base=self.base)))
        p = subprocess.run(['python3', '-B', str(ROOT / 'orchestration/reviewer/opus_review.py'), '1', self.head, '--repo', 'LaunchAstro/fixture', '--clone', str(self.repo), '--artifacts', str(self.d / 'artifacts'), '--reviewer-account', 'reviewer-fixture', '--claude', str(self.bin / 'claude-fixture'), '--allow-check', 'python3 -B orchestration/tests/opus-record-cases.py'], env=self.env, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        self.assertEqual(p.returncode, 0 if okay else 2, p.stdout)
        self.assertEqual(self.posts.read_text(), 'comment\nstatus\n' if okay else '')

    def test_cross_repository_criteria(self):
        self.check('crossrepo', True)

    def test_approve_posts_once(self):
        self.check('approve', True)

    def test_coverage_cannot_publish(self):
        self.check('coverage', False)

    def test_moved_head_cannot_publish(self):
        self.check('moved', False)
if __name__ == '__main__':
    unittest.main()
