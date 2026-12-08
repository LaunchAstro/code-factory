// SPDX-License-Identifier: AGPL-3.0-only
// The stand-ins for batch-land.mjs's cases (#286, #272): a real bare git
// repository as GitHub's copy, a fake gh that answers from it and from a
// state file, a fake trust gate, and a fake enqueue.mjs that merges in the
// bare repository as GitHub's merge would. Every git date and name is fixed,
// so every commit sha, and so every recorded markdown render, is the same on
// each run. Nothing reaches GitHub.
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const kit = (name) => fileURLToPath(new URL(`../${name}`, import.meta.url));
export const REPO = "fixture/repo";
const RENDERS = fileURLToPath(
  new URL("./fixtures/batch-land-renders.json", import.meta.url),
);

// One identity and clock for every commit, the tool's and the fakes' alike.
export const GIT_ENV = {
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_AUTHOR_DATE: "2026-12-09T00:00:00Z",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_DATE: "2026-12-09T00:00:00Z",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
};

// Sol's verdict comment for a head, as SOL-PROMPT.md has Sol write it.
export const solComment = (
  head,
  verdict = "approve",
  { fenced = false } = {},
) => {
  const foot = [
    "Reviewer: Sol (Codex)",
    "Model: gpt-6.1-sol",
    `Head SHA: ${head}`,
    `Verdict: ${verdict}`,
    `Code review: ${verdict === "approve" ? "no findings" : "changes requested"}`,
  ].join("\n");
  const open = "Open findings: 0 (none)\nOpen disputes: 0 (none)";
  return fenced ? `${open}\n\n\`\`\`\n${foot}\n\`\`\`` : `${open}\n\n${foot}`;
};

export function setup(t) {
  const root = mkdtempSync(join(tmpdir(), "cf-286-batch-land-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "kit"),
    bin = join(root, "bin"),
    remote = join(root, "remote.git"),
    work = join(root, "work"),
    clone = join(root, "clone"),
    state = join(root, "state.json"),
    calls = join(root, "calls.jsonl");
  mkdirSync(join(dir, "trust-gate"), { recursive: true });
  mkdirSync(bin);
  for (const name of [
    "batch-land.mjs",
    "director-read.mjs",
    "description.mjs",
    "main-module.mjs",
  ])
    copyFileSync(kit(name), join(dir, name));
  const env = {
    ...process.env,
    ...GIT_ENV,
    PATH: `${bin}:${process.env.PATH}`,
    STATE: state,
    CALLS: calls,
    REMOTE: remote,
    RENDERS,
    ROOT: root,
  };
  const git = (cwd, ...args) =>
    execFileSync("git", args, {
      cwd,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  const write = (path, body) =>
    writeFileSync(path, `#!${process.execPath}\n${body}`, { mode: 0o755 });

  write(
    join(bin, "gh"),
    `const fs = require('node:fs'), cp = require('node:child_process');
const args = process.argv.slice(2);
const state = JSON.parse(fs.readFileSync(process.env.STATE, 'utf8'));
const verb = args.includes('--method') ? args[args.indexOf('--method') + 1] : 'GET';
const call = { args };
if (args.includes('--input')) call.input = JSON.parse(fs.readFileSync(0, 'utf8'));
fs.appendFileSync(process.env.CALLS, JSON.stringify(call) + '\\n');
const out = (v) => process.stdout.write(JSON.stringify(v));
const save = () => fs.writeFileSync(process.env.STATE, JSON.stringify(state));
const ref = (r) => { try { return cp.execFileSync('git', ['--git-dir', process.env.REMOTE, 'rev-parse', '--verify', '-q', r], { encoding: 'utf8' }).trim(); } catch { return null; } };
const path = args[1] ?? '';
if (state.fail && path.includes(state.fail)) process.exit(1);
if (path === 'markdown') {
  const key = require('node:crypto').createHash('sha256').update(call.input.text).digest('hex');
  const renders = JSON.parse(fs.readFileSync(process.env.RENDERS, 'utf8'));
  if (!(key in renders)) {
    if (!process.env.RECORD_MARKDOWN) process.exit(93);
    renders[key] = cp.execFileSync(process.env.REAL_GH, ['api', 'markdown', '--input', '-'], { input: JSON.stringify(call.input), encoding: 'utf8' });
    fs.writeFileSync(process.env.RENDERS, JSON.stringify(renders, null, 1) + '\\n');
  }
  process.stdout.write(renders[key]);
  process.exit(0);
}
if (path === 'graphql') { out({ data: { repository: { mergeQueue: state.queue ? { id: 'MQ_1' } : null } } }); process.exit(0); }
if (path === 'repos/${REPO}') { out({ full_name: '${REPO}', default_branch: 'main', allow_merge_commit: true, allow_squash_merge: true, allow_rebase_merge: true, ...(state.repo ?? {}) }); process.exit(0); }
const pull = path.match(/^repos\\/fixture\\/repo\\/pulls\\/(\\d+)$/);
if (pull) {
  const n = pull[1], p = state.prs[n];
  if (!p) process.exit(1);
  // A head that moves after a set number of reads (the re-read cases).
  if (p.moveAfter !== undefined && (p.reads = (p.reads ?? 0) + 1) > p.moveAfter) { cp.execFileSync('git', ['--git-dir', process.env.REMOTE, 'update-ref', 'refs/pull/' + n + '/head', p.moveTo]); delete p.moveAfter; }
  save();
  out({ number: Number(n), state: p.merged ? 'closed' : p.state ?? 'open', draft: p.draft ?? false, merged: p.merged ?? false,
    merge_commit_sha: p.mergeCommit ?? null, labels: (p.labels ?? []).map((name) => ({ name })), body: p.body ?? '',
    base: { ref: p.base ?? 'main', repo: { full_name: '${REPO}' } },
    head: { sha: ref('refs/pull/' + n + '/head'), repo: { full_name: p.fork ? 'someone/fork' : '${REPO}' } } });
  process.exit(0);
}
const mainRef = path.match(/^repos\\/fixture\\/repo\\/git\\/ref\\/heads\\/main$/);
if (mainRef) {
  // Main that moves after a set number of reads: a commit lands outside the batch.
  if (state.moveMainAfter !== undefined && (state.mainReads = (state.mainReads ?? 0) + 1) > state.moveMainAfter) {
    const g = (...a) => cp.execFileSync('git', ['--git-dir', process.env.REMOTE, ...a], { encoding: 'utf8' }).trim();
    const main = g('rev-parse', 'refs/heads/main');
    g('update-ref', 'refs/heads/main', g('commit-tree', '-p', main, '-m', 'outside', main + '^{tree}'));
    delete state.moveMainAfter;
  }
  save();
  out({ object: { sha: ref('refs/heads/main'), type: 'commit' } });
  process.exit(0);
}
const statuses = path.match(/\\/commits\\/([0-9a-f]{40})\\/statuses/);
if (statuses) { out([state.statuses[statuses[1]] ?? []]); process.exit(0); }
const post = path.match(/\\/statuses\\/([0-9a-f]{40})$/);
if (post && verb === 'POST') {
  const f = Object.fromEntries(args.filter((_, i) => args[i - 1] === '-f').map((a) => [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]));
  (state.statuses[post[1]] ??= []).push({ id: 1000 + (state.next = (state.next ?? 0) + 1), ...f, creator: { login: 'fixture-user' } });
  save(); out({ state: f.state }); process.exit(0);
}
const comments = path.match(/\\/issues\\/(\\d+)\\/comments$/);
if (comments && verb === 'POST') {
  const id = 900 + (state.next = (state.next ?? 0) + 1);
  const url = 'https://github.com/${REPO}/pull/' + comments[1] + '#issuecomment-' + id;
  (state.comments[comments[1]] ??= []).push({ id: 'IC_' + id, url, login: 'fixture-user', body: call.input.body });
  // Something that happens while the carry's comment posts (the re-read cases).
  if (state.onComment) { const o = state.onComment; delete state.onComment;
    if (o.status) (state.statuses[o.sha] ??= []).push(o.status);
    if (o.edit) state.comments[comments[1]][0].body += o.edit;
    if (o.label) (state.prs[comments[1]].labels ??= []).push(o.label); }
  save(); out({ id, html_url: url, body: call.input.body }); process.exit(0);
}
process.exit(90);
`,
  );
  write(
    join(dir, "trust-gate", "trust-gate.sh"),
    `const fs = require('node:fs');
const state = JSON.parse(fs.readFileSync(process.env.STATE, 'utf8'));
fs.appendFileSync(process.env.CALLS, JSON.stringify({ args: ['trust-gate', ...process.argv.slice(2)] }) + '\\n');
process.stdout.write(JSON.stringify({ comments: state.comments[process.argv[3]] ?? [], reviews: [], review_comments: [], kept: 0, dropped: 0 }));
`,
  );
  // The merge script's stand-in: GitHub's merge commit of the head onto main,
  // refused when --base is not main (as enqueue.mjs now does), unless the case
  // lets another merge land first (state.sneak: a commit pushed to main
  // between the base read and the merge).
  write(
    join(dir, "enqueue.mjs"),
    `import fs from 'node:fs';
import cp from 'node:child_process';
const args = process.argv.slice(2), get = (k) => args[args.indexOf(k) + 1];
const state = JSON.parse(fs.readFileSync(process.env.STATE, 'utf8'));
fs.appendFileSync(process.env.CALLS, JSON.stringify({ args: ['enqueue', ...args] }) + '\\n');
const g = (...a) => cp.execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const pr = get('--pr'), head = get('--head');
if (state.enqueueRefuses) { console.log('WAIT gate=sol reason=missing'); process.exit(1); }
const main = g('--git-dir', process.env.REMOTE, 'rev-parse', 'refs/heads/main');
if (main !== get('--base') && !state.sneak) { console.log('WAIT gate=base reason=moved'); process.exit(1); }
const w = fs.mkdtempSync(process.env.ROOT + '/merge-');
g('clone', '-q', process.env.REMOTE, w);
const at = (...a) => g('-C', w, ...a);
if (state.sneak) { fs.writeFileSync(w + '/sneak.txt', 'outside the batch\\n'); at('add', 'sneak.txt'); at('commit', '-q', '-m', 'sneak'); delete state.sneak; }
at('fetch', '-q', 'origin', 'refs/pull/' + pr + '/head');
if (at('rev-parse', 'FETCH_HEAD') !== head) { console.log('WAIT gate=head reason=moved-or-stale'); process.exit(1); }
at('merge', '-q', '--no-ff', '--no-edit', '-m', 'Merge pull request #' + pr, head);
at('push', '-q', 'origin', 'HEAD:refs/heads/main');
state.prs[pr].merged = true;
state.prs[pr].mergeCommit = at('rev-parse', 'HEAD');
const lost = state.lostResponse; delete state.lostResponse;
fs.writeFileSync(process.env.STATE, JSON.stringify(state));
// GitHub merged, but the answer never arrived.
if (lost) { console.log('WAIT gate=merge reason=failed-or-incomplete-response'); process.exit(2); }
console.log('MERGED #' + pr + ' head=' + head + ' method=merge risk=medium');
`,
  );

  // GitHub's copy: main with one file per member to touch, and the operator's clone.
  git(root, "init", "-q", "--bare", "-b", "main", remote);
  git(root, "clone", "-q", remote, work);
  for (const f of ["a.txt", "b.txt", "c.txt", "shared.txt"])
    writeFileSync(join(work, f), `${f} base\n`);
  git(work, "add", ".");
  git(work, "commit", "-q", "-m", "base");
  git(work, "push", "-q", "origin", "HEAD:refs/heads/main");
  const base = git(work, "rev-parse", "HEAD");
  git(root, "clone", "-q", remote, clone);
  const data = { prs: {}, statuses: {}, comments: {}, queue: false };
  const save = () => writeFileSync(state, JSON.stringify(data));
  const load = () =>
    Object.assign(data, JSON.parse(readFileSync(state, "utf8")));
  save();

  // A commit on top of `from` changing `file`, published as `ref`.
  const commit = (from, file, text, message = `change ${file}`, ref = null) => {
    git(work, "checkout", "-q", "--detach", from);
    writeFileSync(join(work, file), text);
    git(work, "add", file);
    git(work, "commit", "-q", "-m", message);
    const sha = git(work, "rev-parse", "HEAD");
    if (ref) git(work, "push", "-q", "-f", "origin", `${sha}:${ref}`);
    return sha;
  };
  const f = {
    root,
    dir,
    clone,
    work,
    base,
    data,
    git,
    commit,
    main: () => git(root, "--git-dir", remote, "rev-parse", "refs/heads/main"),
    tree: (rev) => git(root, "--git-dir", remote, "rev-parse", `${rev}^{tree}`),
    // Publish a commit as PR n's head.
    pr(n, sha, extra = {}) {
      load();
      git(work, "push", "-q", "-f", "origin", `${sha}:refs/pull/${n}/head`);
      data.prs[n] = { ...(data.prs[n] ?? {}), ...extra };
      save();
      return sha;
    },
    // A commit pushed straight to main, outside any batch.
    pushMain(file, text) {
      const sha = commit(f.main(), file, text, `outside ${file}`);
      git(work, "push", "-q", "origin", `${sha}:refs/heads/main`);
      return sha;
    },
    // Sol's approval of a head: its status, and its verdict comment on the PR.
    approve(
      n,
      sha,
      { comment = true, fenced = false, state = "success" } = {},
    ) {
      load();
      (data.statuses[sha] ??= []).push({
        id: 100 + Object.keys(data.statuses).length,
        context: "Sol verdict",
        state,
        description: state === "success" ? "approve" : "changes requested",
      });
      if (comment)
        (data.comments[n] ??= []).push({
          id: `IC_${sha.slice(0, 6)}`,
          url: `https://github.com/${REPO}/pull/${n}#issuecomment-${700 + (data.comments[n]?.length ?? 0)}`,
          login: "fixture-user",
          body: solComment(
            sha,
            state === "success" ? "approve" : "changes requested",
            { fenced },
          ),
        });
      save();
    },
    set(change) {
      load();
      change(data);
      save();
    },
    load,
    calls: () =>
      readFileSync(calls, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map(JSON.parse),
    posts: () => f.calls().filter((c) => c.args.includes("POST")),
    enqueues: () => f.calls().filter((c) => c.args[0] === "enqueue"),
    // The merge script's stand-in, run directly (a merge a stopped land left behind).
    enqueue(...args) {
      return spawnSync(process.execPath, [join(dir, "enqueue.mjs"), ...args], {
        cwd: clone,
        env,
        encoding: "utf8",
      });
    },
    record(id, change) {
      const file = join(
        git(clone, "rev-parse", "--path-format=absolute", "--git-common-dir"),
        "code-factory-batch",
        `${id}.json`,
      );
      const r = JSON.parse(readFileSync(file, "utf8"));
      if (change) writeFileSync(file, JSON.stringify(change(r) ?? r));
      return r;
    },
    run(...args) {
      writeFileSync(calls, "");
      return spawnSync(
        process.execPath,
        [join(dir, "batch-land.mjs"), ...args],
        { cwd: clone, env, encoding: "utf8" },
      );
    },
  };
  writeFileSync(calls, "");
  return f;
}

// The id a check printed on its BATCH-GREEN or BATCH-RED line.
export const batchId = (stdout) =>
  stdout.match(/^BATCH-(?:GREEN|RED) (\S+)/mu)?.[1];
