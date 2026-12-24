// SPDX-License-Identifier: AGPL-3.0-only
// The stand-in for the ticket-labels and build-note cases (#35): a fake `gh`
// over a state file, holding issues, pull requests and a section map per
// repository. Nothing reaches GitHub.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const R = 'fixture/product';
export const SHA = 'c'.repeat(40);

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
const [, repo, rest] = /^repos\\/([^/]+\\/[^/?]+)\\/?(.*)$/.exec(args[1]) ?? process.exit(91);
const r = state.repos[repo] ?? fail(404);
const issue = (n, i) => ({ number: Number(n), title: i.title, body: i.body ?? null, state: i.state ?? 'open',
  labels: (i.labels ?? []).map((name) => ({ name })), html_url: 'https://github.com/' + repo + '/issues/' + n,
  ...(i.pull ? { pull_request: {} } : {}) });
let m;
if (rest === '') out({ full_name: repo, private: r.private ?? false });
if (rest === 'contents/docs/map/sections.json') r.map ? out(r.map) : fail(404);
if (rest === 'issues' && verb === 'POST') {
  const n = 100 + Object.keys(r.issues).length;
  r.issues[n] = { title: input.title, body: input.body, labels: input.labels ?? [] };
  out(issue(n, r.issues[n]));
}
if (rest.startsWith('issues?')) out([Object.entries(r.issues).filter(([, i]) => (i.state ?? 'open') === 'open').map(([n, i]) => issue(n, i))]);
if ((m = /^issues\\/(\\d+)$/.exec(rest))) r.issues[m[1]] ? out(issue(m[1], r.issues[m[1]])) : fail(404);
if ((m = /^issues\\/(\\d+)\\/labels$/.exec(rest)) && verb === 'POST') {
  const i = r.issues[m[1]] ?? fail(404);
  if (state.failLabelWrites) fail(502);
  if (!state.dropLabels) i.labels = [...new Set([...(i.labels ?? []), ...input.labels])];
  out((i.labels ?? []).map((name) => ({ name })));
}
if ((m = /^issues\\/(\\d+)\\/comments/.exec(rest))) {
  const i = r.issues[m[1]] ?? fail(404);
  i.comments ??= [];
  if (verb !== 'POST') out([i.comments.map((body) => ({ body }))]);
  i.comments.push(input.body);
  out({ body: input.body });
}
if ((m = /^pulls\\/(\\d+)$/.exec(rest))) {
  const p = r.pulls?.[m[1]] ?? fail(404);
  out({ number: Number(m[1]), title: p.title, body: p.body ?? null, merged: p.merged ?? false,
    merge_commit_sha: p.sha ?? null, labels: (p.labels ?? []).map((name) => ({ name })) });
}
if ((m = /^pulls\\/(\\d+)\\/files/.exec(rest))) out([(r.pulls[m[1]].files ?? []).map((filename) => ({ filename, status: 'modified' }))]);
process.exit(92);
`;

export const map = {
  schema: 'repo-map/1',
  shared: ['package.json', 'docs/**'],
  sections: [
    { id: 'chat', title: 'Chat', does: 'x', paths: ['apps/chat/**'] },
    { id: 'runs', title: 'Runs', does: 'x', paths: ['apps/runs/**'] },
  ],
};

/** @param {any} t @param {{issues?: any, pulls?: any, repos?: any, dropLabels?: boolean, failLabelWrites?: boolean}} [world] */
export function world(
  t,
  { issues = {}, pulls = {}, repos = {}, dropLabels = false, failLabelWrites = false } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'cf-35-ticket-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'state.json');
  writeFileSync(
    file,
    JSON.stringify({
      calls: [],
      dropLabels,
      failLabelWrites,
      repos: { [R]: { map, issues, pulls }, ...repos },
    }),
  );
  writeFileSync(join(root, 'gh'), `#!${process.execPath}\n${GH}`, { mode: 0o755 });
  const state = () => JSON.parse(readFileSync(file, 'utf8'));
  return {
    root,
    env: {
      ...process.env,
      PATH: `${root}:${process.env.PATH}`,
      STATE: file,
      TICKET_WRITE_GAP_MS: '0',
    },
    state,
    labels: (n, repo = R) => state().repos[repo].issues[n].labels ?? [],
    comments: (n, repo = R) => state().repos[repo].issues[n].comments ?? [],
    writes: () => state().calls.filter((c) => c.verb !== 'GET'),
    /** @param {string} tool @param {string[]} args */
    run(tool, ...args) {
      return spawnSync(
        process.execPath,
        [fileURLToPath(new URL(`../${tool}`, import.meta.url)), ...args],
        { env: this.env, encoding: 'utf8' },
      );
    },
  };
}
