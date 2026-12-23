// SPDX-License-Identifier: AGPL-3.0-only
// A ticket carries its section and type from the moment it is written (#35),
// named by its own text and the repository's section map, never guessed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { R, world } from './ticket-fixture.mjs';

const TOOL = 'ticket-labels.mjs';
const create = (w, title, body, ...extra) => {
  const file = join(w.root, 'body.md');
  writeFileSync(file, body);
  return w.run(TOOL, 'create', '--repo', R, '--title', title, '--body-file', file, ...extra);
};
const label = (w, n = 1) => w.run(TOOL, 'label', '--repo', R, '--issue', String(n));
const one = (t, issue) => world(t, { issues: { 1: { title: 'A ticket', ...issue } } });

test('create puts the named section and type on in the same call that writes the ticket', (t) => {
  const w = world(t);
  const r = create(
    w,
    'Send a message',
    'Section: chat\nType: feature\n',
    '--label',
    'ready-for-agent',
  );
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(w.labels(100), ['ready-for-agent', 'area: chat', 'type: feature']);
  assert.equal(w.writes().length, 1);
  assert.match(r.stdout, /^CREATED fixture\/product#100 https:\/\/github\.com\/\S+$/mu);
});

test('create with no named section still writes the ticket and says what is missing', (t) => {
  const w = world(t);
  const r = create(w, 'Tidy up', 'Make it nicer.\n');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(w.labels(100), []);
  assert.match(r.stdout, /^MISSING fixture\/product#100 section: /mu);
  assert.match(r.stdout, /^MISSING fixture\/product#100 type: /mu);
});

test('the files a ticket names are a hint for its missing Section line, never a label', (t) => {
  for (const [files, hint] of [
    ['Change `apps/chat/src/send.ts:12` and docs/chat.md.', '; it names files of chat'],
    ['apps/runs/b.ts and apps/chat/a.ts', '; it names files of chat, runs'],
    ['package.json and legacy/x.ts', ''],
  ]) {
    const w = one(t, { body: `Type: feature\n${files}` });
    const lines = label(w).stdout.split('\n');
    assert.ok(lines.includes(`MISSING ${R}#1 section: no Section line${hint}`), lines.join('\n'));
    assert.deepEqual(w.labels(1), ['type: feature']);
  }
});

test('a Section line wins over the files; outside is a place; an unknown or second id is not', (t) => {
  const line = one(t, { body: '**Section:** `runs`\nType: other\napps/chat/a.ts' });
  label(line);
  assert.deepEqual(line.labels(1), ['area: runs', 'type: other']);
  const outside = one(t, { body: 'Section: outside\nType: other' });
  label(outside);
  assert.deepEqual(outside.labels(1), ['area: outside', 'type: other']);
  for (const body of ['Section: nowhere\napps/chat/a.ts', 'Section: chat\nSection: runs']) {
    const w = one(t, { body });
    assert.match(label(w).stdout, /MISSING \S+ section: /u);
    assert.deepEqual(w.labels(1), []);
  }
});

test('a line inside a code block or a comment, and a path inside a link, name nothing', (t) => {
  const w = one(t, {
    body: '```\nSection: chat\nType: bug\n```\n<!-- Section: runs -->\nhttps://github.com/o/r/blob/main/apps/chat/a.ts',
  });
  label(w);
  assert.deepEqual(w.labels(1), []);
});

test('a bug gets the rating its text states, and an unrated one is listed', (t) => {
  const rated = one(t, { body: 'Section: chat\nType: bug\nSeverity: minor' });
  label(rated);
  assert.deepEqual(rated.labels(1), ['area: chat', 'type: bug', 'severity:minor']);
  const unrated = one(t, { labels: ['bug'], body: 'Section: chat' });
  assert.match(label(unrated).stdout, /MISSING \S+ severity: /u);
  assert.deepEqual(unrated.labels(1), ['bug', 'area: chat', 'type: bug']);
  // A rating is a bug's: on a feature the line is ignored.
  const feature = one(t, { body: 'Section: chat\nType: feature\nSeverity: major' });
  label(feature);
  assert.deepEqual(feature.labels(1), ['area: chat', 'type: feature']);
});

test('a security ticket gets section and type only, and its rating is never mentioned', (t) => {
  for (const mark of ['security', 'sensitive']) {
    const w = one(t, { labels: [mark], body: 'Section: chat\nType: bug\nSeverity: major' });
    const r = label(w);
    assert.deepEqual(w.labels(1), [mark, 'area: chat', 'type: bug']);
    assert.doesNotMatch(r.stdout, /severity|major|security|sensitive/iu);
  }
  const w = world(t);
  create(w, 'x', 'Section: chat\nType: bug\nSeverity: major', '--label', 'sensitive');
  assert.deepEqual(w.labels(100), ['sensitive', 'area: chat', 'type: bug']);
});

test('labels already on a ticket stand, and a complete ticket is not written to', (t) => {
  const w = one(t, {
    labels: ['area: runs', 'type: bug', 'severity:major'],
    body: 'Section: chat\nType: feature\nSeverity: minor',
  });
  const r = label(w);
  assert.equal(r.status, 0);
  assert.equal(w.writes().length, 0);
  assert.match(r.stdout, /^COMPLETE fixture\/product#1$/mu);
  const twice = one(t, { labels: ['area: runs', 'area: chat', 'type: other'], body: '' });
  assert.match(label(twice).stdout, /MISSING \S+ section: two section labels/u);
  assert.equal(twice.writes().length, 0);
});

test('a spec or a map is type other; a decision ticket needs no type', (t) => {
  const spec = one(t, { title: 'Spec: chat', body: 'Section: chat' });
  label(spec);
  assert.deepEqual(spec.labels(1), ['area: chat', 'type: other']);
  const question = one(t, { labels: ['wayfinder:research'], body: 'Section: chat' });
  assert.doesNotMatch(label(question).stdout, /MISSING/u);
  assert.deepEqual(question.labels(1), ['wayfinder:research', 'area: chat']);
});

test('a label GitHub does not show afterwards fails', (t) => {
  const w = world(t, {
    issues: { 1: { title: 'A', body: 'Section: chat\nType: bug\nSeverity: minor' } },
    dropLabels: true,
  });
  const r = label(w);
  assert.equal(r.status, 2);
  assert.match(r.stdout, /^FAILED fixture\/product#1 /mu);
});

test('a pull request labels each ticket it closes or advances, its own Section standing in', (t) => {
  const w = world(t, {
    issues: {
      1: { title: 'Named', body: 'Section: runs\nType: feature' },
      2: { title: 'Not named', body: 'Type: other' },
      3: { title: 'Left', body: 'Section: chat\nType: feature' },
    },
    pulls: {
      9: { title: 'P', body: '**Left undone:** #3\nCloses #1, closes #2\nSection: chat' },
      10: { title: 'P', body: 'Closes: none\nAdvances #3\nSection: chat' },
    },
  });
  assert.equal(w.run(TOOL, 'pr', '--repo', R, '--pr', '9').status, 0);
  assert.deepEqual(w.labels(1), ['area: runs', 'type: feature']);
  assert.deepEqual(w.labels(2), ['area: chat', 'type: other']);
  assert.deepEqual(w.labels(3), []);
  w.run(TOOL, 'pr', '--repo', R, '--pr', '10');
  assert.deepEqual(w.labels(3), ['area: chat', 'type: feature']);
});

test("a ticket in another repository is placed by that repository's map, not the pull request", (t) => {
  const w = world(t, {
    pulls: { 9: { title: 'P', body: 'Closes other/tool#5\nSection: chat' } },
    repos: { 'other/tool': { issues: { 5: { title: 'T', body: 'Type: other' } } } },
  });
  const r = w.run(TOOL, 'pr', '--repo', R, '--pr', '9');
  assert.deepEqual(w.labels(5, 'other/tool'), ['type: other']);
  assert.match(r.stdout, /MISSING other\/tool#5 section: other\/tool has no section map/u);
});

test('sweep lists every open ticket missing a label and writes only with --write', (t) => {
  const w = world(t, {
    issues: {
      1: { title: 'Named', body: 'Section: chat\nType: feature' },
      2: { title: 'Silent', body: 'nothing' },
      3: { title: 'Done', labels: ['area: chat', 'type: other'] },
      4: { title: 'Closed', state: 'closed', body: 'Section: chat' },
      5: { title: 'A pull request', pull: true, body: 'Section: chat' },
    },
  });
  const listed = w.run(TOOL, 'sweep', '--repo', R);
  assert.equal(listed.status, 0, listed.stderr);
  assert.equal(w.writes().length, 0);
  assert.match(listed.stdout, /^WOULD-LABEL fixture\/product#1 area: chat, type: feature$/mu);
  assert.match(listed.stdout, /^SWEEP fixture\/product open=3 complete=1 labelled=0 missing=1$/mu);
  const written = w.run(TOOL, 'sweep', '--repo', R, '--write');
  assert.deepEqual(w.labels(1), ['area: chat', 'type: feature']);
  assert.deepEqual(w.labels(2), []);
  assert.deepEqual(w.labels(4), []);
  assert.deepEqual(w.labels(5), []);
  assert.match(written.stdout, /^MISSING fixture\/product#2 section: /mu);
  assert.match(written.stdout, /^SWEEP fixture\/product open=3 complete=1 labelled=1 missing=1$/mu);
});

test('sweep runs from a copied folder outside any checkout, and says plainly when it fails', (t) => {
  const w = world(t, {
    issues: {
      1: {
        title: 'Kept private',
        labels: ['sensitive'],
        body: 'Section: chat\nType: bug\nSeverity: major',
      },
    },
  });
  const kit = join(w.root, 'kit');
  for (const path of ['ticket-labels.mjs', 'ticket-labels', 'repo-map/map.mjs'])
    cpSync(new URL(`../${path}`, import.meta.url), join(kit, path), { recursive: true });
  const sweep = (repo) =>
    spawnSync(process.execPath, [join(kit, TOOL), 'sweep', '--repo', repo, '--write'], {
      cwd: w.root,
      env: w.env,
      encoding: 'utf8',
    });
  const r = sweep(R);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(w.labels(1), ['sensitive', 'area: chat', 'type: bug']);
  const failed = sweep('fixture/absent');
  assert.equal(failed.status, 2);
  assert.match(failed.stderr, /^ticket-labels: gh api \S+ failed \(HTTP 404\)\n$/u);
});

test('a failed read or a bad flag exits 2 and writes nothing', (t) => {
  const w = world(t);
  assert.equal(label(w, 77).status, 2);
  assert.equal(w.run(TOOL, 'label', '--repo', R).status, 2);
  assert.equal(w.run(TOOL, 'guess', '--repo', R).status, 2);
  assert.equal(w.writes().length, 0);
});
