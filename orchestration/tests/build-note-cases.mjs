// SPDX-License-Identifier: AGPL-3.0-only
// Each ticket a merge closes or advances gets one build note (#35).
import assert from 'node:assert/strict';
import test from 'node:test';
import { R, SHA, world } from './ticket-fixture.mjs';

const body = [
  '**Why:** a private reason that stays in the pull request.',
  '**Left undone:** #4',
  'Closes #1',
  'Advances #2',
  '',
  '## What changed',
  '',
  'Messages now send twice as fast, says @someone.',
  '',
  '## How it was tested',
  '',
  '- 6 of 6 cases pass.',
  '',
  '## Agent context',
  '',
  'Not for the note.',
].join('\n');
const pull = (extra = {}) => ({
  title: 'Faster messages',
  body,
  merged: true,
  sha: SHA,
  files: ['apps/chat/send.ts', 'tests/chat/send.test.ts', 'tests/fixtures/a.json'],
  ...extra,
});
const tickets = () => ({ 1: { title: 'A' }, 2: { title: 'B' }, 4: { title: 'Later' } });
const note = (w, repo = R) => w.run('build-note.mjs', '--repo', repo, '--pr', '9');

test('each closed and advanced ticket gets one note with the commit, the change and the tests', (t) => {
  const w = world(t, { issues: tickets(), pulls: { 9: pull() } });
  const r = note(w);
  assert.equal(r.status, 0, r.stdout);
  const [closed, ...more] = w.comments(1);
  assert.equal(more.length, 0);
  assert.match(closed, new RegExp(`^Built in ${R}#9, merged as ${R}@${SHA}\\.`, 'u'));
  assert.match(closed, /Messages now send twice as fast/u);
  assert.match(closed, /6 of 6 cases pass\./u);
  assert.match(closed, /`tests\/chat\/send\.test\.ts`/u);
  assert.doesNotMatch(closed, /private reason|Not for the note|fixtures|@someone/u);
  assert.match(w.comments(2)[0], /^Advanced in /u);
  assert.equal(w.comments(4).length, 0);
});

test('running it again adds nothing', (t) => {
  const w = world(t, { issues: tickets(), pulls: { 9: pull() } });
  note(w);
  const again = note(w);
  assert.equal(again.status, 0);
  assert.equal(w.comments(1).length, 1);
  assert.equal(w.comments(2).length, 1);
  assert.match(again.stdout, /^NOTE present fixture\/product#1$/mu);
});

test('with a security ticket or label, the note names only the pull request and commit', (t) => {
  for (const [issues, extra] of [
    [{ ...tickets(), 1: { title: 'A', labels: ['sensitive'] } }, {}],
    [tickets(), { labels: ['security'] }],
  ]) {
    const w = world(t, { issues, pulls: { 9: pull(extra) } });
    note(w);
    for (const n of [1, 2]) {
      const [text] = w.comments(n);
      assert.match(text, new RegExp(SHA, 'u'));
      assert.doesNotMatch(text, /Messages|cases pass|send\.test|security|sensitive/iu);
    }
  }
});

test('a private pull request leaves no note on another repository', (t) => {
  const w = world(t, {
    repos: {
      'fixture/secret': {
        private: true,
        issues: {},
        pulls: { 9: pull({ body: `Closes ${R}#1` }) },
      },
    },
    issues: tickets(),
  });
  const r = note(w, 'fixture/secret');
  assert.equal(w.comments(1).length, 0);
  assert.match(r.stdout, /^NOTE skipped fixture\/product#1 reason=private-repository$/mu);
});

test('an unmerged pull request, or one that closes nothing, writes nothing', (t) => {
  const open = world(t, { issues: tickets(), pulls: { 9: pull({ merged: false }) } });
  assert.equal(note(open).status, 2);
  assert.equal(open.writes().length, 0);
  const none = world(t, { pulls: { 9: pull({ body: 'Closes: none' }) } });
  assert.equal(note(none).status, 0);
  assert.equal(none.writes().length, 0);
});
