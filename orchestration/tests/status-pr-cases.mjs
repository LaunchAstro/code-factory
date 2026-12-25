// SPDX-License-Identifier: AGPL-3.0-only
// status-pr puts a status file `repo-map status` just wrote on a standing
// branch, in a commit GitHub signs, with one pull request, only when it
// differs from the default branch's copy. It never writes the default branch,
// never forces a branch, never opens a second pull request, logs each write with its undo
// before making it, and writes nothing in a dry run. A fake `gh` stands in for
// GitHub; nothing reaches the network.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const R = 'fixture/product';
const PATH = 'docs/map/status.md';
const BRANCH = 'map/status';
const TOOL = fileURLToPath(new URL('../status-pr.mjs', import.meta.url));

// A small GitHub over a state file: commits with their files, branch refs and pull requests.
const GH = `const fs = require('node:fs');
const args = process.argv.slice(2);
const state = JSON.parse(fs.readFileSync(process.env.STATE, 'utf8'));
const verb = args.includes('--method') ? args[args.indexOf('--method') + 1] : 'GET';
const input = args.includes('--input') ? JSON.parse(fs.readFileSync(0, 'utf8')) : null;
state.calls.push({ verb, path: args[1], input });
const save = () => fs.writeFileSync(process.env.STATE, JSON.stringify(state));
save();
const fail = (code) => { process.stderr.write('gh: HTTP ' + code); process.exit(1); };
const out = (v) => { save(); process.stdout.write(JSON.stringify(v)); process.exit(0); };
if (args[0] !== 'api') process.exit(90);
const newSha = () => (state.next++).toString(16).padStart(40, '0');
if (args[1] === 'graphql') {
  if (state.failWrites) fail(502);
  const { branch, expectedHeadOid, message, fileChanges } = input.variables.input;
  if (branch.repositoryNameWithOwner !== '${R}') fail(404);
  if (state.refs[branch.branchName] !== expectedHeadOid) fail(422);
  const sha = newSha();
  const files = { ...state.trees[state.commits[expectedHeadOid].tree] };
  for (const f of fileChanges.additions) files[f.path] = Buffer.from(f.contents, 'base64').toString('utf8');
  state.trees[sha] = files;
  state.commits[sha] = { tree: sha, parents: [expectedHeadOid], message: message.headline + '\\n\\n' + message.body };
  state.refs[branch.branchName] = sha;
  out({ data: { createCommitOnBranch: { commit: { oid: sha, signature: state.unsigned ? null : { isValid: true } } } } });
}
if (args[1] === 'user') out({ login: 'status-job' });
const prefix = 'repos/${R}';
if (!args[1].startsWith(prefix)) fail(404);
const rest = args[1].slice(prefix.length);
const url = new URL('https://x' + rest);
const path = decodeURIComponent(url.pathname);
let m;
if (state.failWrites && verb !== 'GET') fail(502);
if (path === '' || path === '/') out({ default_branch: 'main' });
if ((m = /^\\/git\\/ref\\/heads\\/(.+)$/.exec(path)))
  state.refs[m[1]] ? out({ object: { sha: state.refs[m[1]] } }) : fail(404);
if ((m = /^\\/git\\/commits\\/([0-9a-f]{40})$/.exec(path))) {
  const c = state.commits[m[1]] ?? fail(404);
  out({ sha: m[1], tree: { sha: c.tree }, parents: c.parents.map((sha) => ({ sha })), message: c.message });
}
if ((m = /^\\/contents\\/(.+)$/.exec(path))) {
  const ref = url.searchParams.get('ref');
  const sha = state.refs[ref] ?? fail(404);
  const text = state.trees[state.commits[sha].tree][m[1]];
  text === undefined ? fail(404) : out({ encoding: 'base64', content: Buffer.from(text).toString('base64') });
}
if (path === '/git/trees' && verb === 'POST') {
  const base = state.trees[input.base_tree] ?? fail(422);
  const files = { ...base };
  for (const e of input.tree) files[e.path] = e.content;
  const sha = newSha();
  state.trees[sha] = files;
  out({ sha });
}
if (path === '/git/commits' && verb === 'POST') {
  const sha = newSha();
  state.commits[sha] = { tree: input.tree, parents: input.parents, message: input.message };
  out({ sha });
}
if (path === '/git/refs' && verb === 'POST') {
  const name = input.ref.replace('refs/heads/', '');
  if (state.refs[name]) fail(422);
  state.refs[name] = input.sha;
  out({ ref: input.ref, object: { sha: input.sha } });
}
if ((m = /^\\/git\\/refs\\/heads\\/(.+)$/.exec(path)) && verb === 'PATCH') {
  if (!state.refs[m[1]]) fail(422);
  state.refs[m[1]] = input.sha;
  out({ object: { sha: input.sha } });
}
if (path === '/pulls' && verb === 'GET') {
  const head = url.searchParams.get('head');
  out(state.pulls.filter((p) => p.state === 'open' && 'fixture:' + p.head === head && p.base === url.searchParams.get('base')));
}
if (path === '/pulls' && verb === 'POST') {
  const pr = { number: 100 + state.pulls.length, state: 'open', head: input.head, base: input.base, title: input.title, body: input.body };
  state.pulls.push(pr);
  out({ ...pr, html_url: 'https://github.com/${R}/pull/' + pr.number });
}
if ((m = /^\\/pulls\\/(\\d+)$/.exec(path)) && verb === 'PATCH') {
  const pr = state.pulls.find((p) => p.number === Number(m[1])) ?? fail(404);
  Object.assign(pr, input);
  out({ ...pr, html_url: 'https://github.com/${R}/pull/' + pr.number });
}
process.exit(92);
`;

const READ = 'GitHub was read on 2026-12-22 at 03:20 UTC, for the Work Map Sync of x.';
const page = (n) => `# Status\n\n${READ}\n\n| a | ${n} |\n`;
const MAIN = '1'.repeat(40);

function world(t, { onMain = page(1), pulls = [], failWrites = false, unsigned = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cf-status-pr-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'state.json');
  const files = { 'README.md': 'x\n', ...(onMain === null ? {} : { [PATH]: onMain }) };
  writeFileSync(
    file,
    JSON.stringify({
      next: 0x100,
      calls: [],
      failWrites,
      unsigned,
      trees: { t0: files },
      commits: { [MAIN]: { tree: 't0', parents: [], message: 'main' } },
      refs: { main: MAIN },
      pulls,
    }),
  );
  writeFileSync(join(root, 'gh'), `#!${process.execPath}\n${GH}`, { mode: 0o755 });
  const state = () => JSON.parse(readFileSync(file, 'utf8'));
  const log = join(root, 'undo.jsonl');
  return {
    root,
    log,
    state,
    writes: () => state().calls.filter((c) => c.verb !== 'GET'),
    run(text, ...extra) {
      const status = join(root, 'status.md');
      writeFileSync(status, text);
      return spawnSync(
        process.execPath,
        [TOOL, '--repo', R, '--file', status, '--path', PATH, '--branch', BRANCH, ...extra],
        {
          env: { ...process.env, PATH: `${root}:${process.env.PATH}`, STATE: file },
          encoding: 'utf8',
        },
      );
    },
  };
}
const entries = (file) =>
  readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
/** The standing branch's head commit and the file it holds. */
const branch = (w) => {
  const s = w.state();
  const head = s.commits[s.refs[BRANCH]];
  return { head, file: s.trees[head.tree][PATH] };
};

test('a page the same as the default branch copy writes nothing and logs nothing', (t) => {
  const w = world(t);
  const r = w.run(page(1), '--undo-log', w.log);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^UNCHANGED /mu);
  assert.deepEqual(w.writes(), []);
  assert.equal(existsSync(w.log), false);
});

test('a changed page goes on the standing branch, a commit on main, with one pull request', (t) => {
  const w = world(t);
  const r = w.run(page(2), '--undo-log', w.log);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const s = w.state();
  assert.equal(s.refs.main, MAIN, 'the default branch is never moved');
  const { head, file } = branch(w);
  assert.equal(file, page(2));
  assert.deepEqual(head.parents, [MAIN]);
  assert.equal(s.pulls.length, 1);
  assert.equal(s.pulls[0].head, BRANCH);
  assert.equal(s.pulls[0].base, 'main');
  assert.match(s.pulls[0].body, /GitHub was read on 2026-12-22 at 03:20 UTC/u);
  assert.match(r.stdout, /^OPENED https:\/\/github\.com\/\S+\/pull\/100$/mu);
});

test('every write is logged with its undo before it is made', (t) => {
  const w = world(t);
  w.run(page(2), '--undo-log', w.log);
  const log = entries(w.log);
  assert.deepEqual(
    log.map((e) => [e.action, e.undo]),
    [
      ['create-branch', { delete_branch: BRANCH }],
      ['open-pull-request', { close_pull_request_from: BRANCH }],
    ],
  );
  for (const e of log) {
    assert.equal(e.repo, R);
    assert.ok(!Number.isNaN(Date.parse(e.time)));
  }
  const failed = world(t, { failWrites: true });
  const r = failed.run(page(2), '--undo-log', failed.log);
  assert.equal(r.status, 2);
  assert.deepEqual(
    entries(failed.log).map((e) => e.action),
    ['create-branch'],
  );
});

test('a second Sync adds a commit to the branch, forces nothing, and updates the one pull request', (t) => {
  const w = world(t);
  w.run(page(2), '--undo-log', w.log);
  const first = w.state().refs[BRANCH];
  const r = w.run(page(3), '--undo-log', w.log);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const s = w.state();
  assert.equal(s.pulls.length, 1, 'never a second pull request');
  assert.equal(branch(w).file, page(3));
  assert.deepEqual(branch(w).head.parents, [first]);
  assert.ok(!w.writes().some((c) => c.input?.force), 'no branch is forced');
  assert.equal(s.refs.main, MAIN);
  assert.match(r.stdout, /^UPDATED https:\/\/github\.com\/\S+\/pull\/100$/mu);
  const [, , update, pr] = entries(w.log);
  assert.deepEqual(update.undo, { reset_branch: BRANCH, to: first });
  assert.equal(pr.action, 'update-pull-request');
  assert.equal(pr.undo.restore_pull_request, 100);
  // The same page again: the branch already holds it, so nothing is written.
  const before = w.writes().length;
  const again = w.run(page(3), '--undo-log', w.log);
  assert.equal(again.status, 0);
  assert.equal(w.writes().length, before);
});

test('GitHub makes and signs the commit, with a conventional title and the trailers given', (t) => {
  const w = world(t);
  const trailers = ['--trailer', 'Assisted-by: LLM', '--trailer', 'Agent-tool: status-pr'];
  const r = w.run(page(2), '--undo-log', w.log, ...trailers);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(
    branch(w).head.message,
    `docs(map): refresh the status page from a Work Map Sync\n\n${READ}\n\nAssisted-by: LLM\nAgent-tool: status-pr`,
  );
  assert.ok(!w.writes().some((c) => c.path.endsWith('/git/commits')), 'no unsigned commit is made');
  const bad = world(t);
  assert.equal(bad.run(page(2), '--undo-log', bad.log, '--trailer', 'no key').status, 2);
  assert.deepEqual(bad.writes(), []);
});

test('a commit GitHub did not sign stops the run before a pull request is opened', (t) => {
  const w = world(t, { unsigned: true });
  const r = w.run(page(2), '--undo-log', w.log);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /did not sign/u);
  assert.equal(w.state().pulls.length, 0);
});

test('with --as it writes only as that account, since the commit takes the author from it', (t) => {
  const w = world(t);
  const r = w.run(page(2), '--undo-log', w.log, '--as', 'someone-else');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /signed in as status-job, not someone-else/u);
  assert.deepEqual(w.writes(), []);
  assert.equal(w.run(page(2), '--undo-log', w.log, '--as', 'status-job').status, 0);
});

test('a dry run reads and says what it would do, and writes nothing', (t) => {
  const w = world(t);
  const r = w.run(page(2), '--dry-run');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^WOULD create-branch /mu);
  assert.match(r.stdout, /^WOULD open-pull-request /mu);
  assert.deepEqual(w.writes(), []);
  assert.equal(existsSync(w.log), false);
});

test('it refuses, writing nothing: the default branch, two open pull requests, no log, no read date', (t) => {
  const onMain = world(t);
  assert.equal(onMain.run(page(2), '--undo-log', onMain.log, '--branch', 'main').status, 2);
  assert.deepEqual(onMain.writes(), []);
  const pr = (number) => ({
    number,
    state: 'open',
    head: BRANCH,
    base: 'main',
    title: 't',
    body: 'b',
  });
  const two = world(t, { pulls: [pr(1), pr(2)] });
  const r = two.run(page(2), '--undo-log', two.log);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /more than one open pull request/u);
  assert.deepEqual(two.writes(), []);
  const unlogged = world(t);
  assert.match(unlogged.run(page(2)).stderr, /--undo-log/u);
  assert.deepEqual(unlogged.writes(), []);
  const undated = world(t);
  const u = undated.run('# Status\n\nno date here\n', '--undo-log', undated.log);
  assert.equal(u.status, 2);
  assert.match(u.stderr, /when GitHub was read/u);
  assert.deepEqual(undated.writes(), []);
});

test('a page new to the repository is a change', (t) => {
  const w = world(t, { onMain: null });
  assert.equal(w.run(page(1), '--undo-log', w.log).status, 0);
  assert.equal(branch(w).file, page(1));
});
