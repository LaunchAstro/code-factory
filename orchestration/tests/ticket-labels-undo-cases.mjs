// SPDX-License-Identifier: AGPL-3.0-only
// With an undo log (--undo-log FILE, or TICKET_LABELS_UNDO_LOG), each label
// ticket-labels writes is appended to it before the write is made: the time,
// the ticket, the label, the rule and the ticket's own line that named it,
// and the label to remove to undo it. Without one, nothing changes.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { R, world } from './ticket-fixture.mjs';

const TOOL = 'ticket-labels.mjs';
const read = (file) =>
  readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
const without = (entries) => entries.map(({ time: _, ...rest }) => rest);

test('sweep --write logs each label with its rule, its line and its undo', (t) => {
  const w = world(t, {
    issues: {
      1: { title: 'A', body: 'Intro.\n**Section:** `chat`\nType: bug\nSeverity: minor' },
      2: { title: 'Spec: runs', body: 'Section: runs' },
      3: { title: 'Done', labels: ['area: chat', 'type: other'], body: 'Section: runs' },
    },
  });
  const log = join(w.root, 'undo.jsonl');
  const r = w.run(TOOL, 'sweep', '--repo', R, '--write', '--undo-log', log);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const entries = read(log);
  for (const e of entries) assert.ok(!Number.isNaN(Date.parse(e.time)), e.time);
  assert.deepEqual(without(entries), [
    {
      ticket: `${R}#1`,
      label: 'area: chat',
      rule: 'section',
      line: '**Section:** `chat`',
      undo: { remove: 'area: chat' },
    },
    {
      ticket: `${R}#1`,
      label: 'type: bug',
      rule: 'type',
      line: 'Type: bug',
      undo: { remove: 'type: bug' },
    },
    {
      ticket: `${R}#1`,
      label: 'severity:minor',
      rule: 'severity',
      line: 'Severity: minor',
      undo: { remove: 'severity:minor' },
    },
    {
      ticket: `${R}#2`,
      label: 'area: runs',
      rule: 'section',
      line: 'Section: runs',
      undo: { remove: 'area: runs' },
    },
    {
      ticket: `${R}#2`,
      label: 'type: other',
      rule: 'type',
      line: 'title: Spec: runs',
      undo: { remove: 'type: other' },
    },
  ]);
});

test('each label is logged before the write is made, so a failed write is still logged', (t) => {
  const w = world(t, {
    issues: { 1: { title: 'A', body: 'Section: chat\nType: feature' } },
    failLabelWrites: true,
  });
  const log = join(w.root, 'undo.jsonl');
  const r = w.run(TOOL, 'label', '--repo', R, '--issue', '1', '--undo-log', log);
  assert.equal(r.status, 2);
  assert.deepEqual(
    read(log).map((e) => e.label),
    ['area: chat', 'type: feature'],
  );
});

test('the environment names the log; the flag wins over it; pr logs too', (t) => {
  const w = world(t, {
    issues: { 1: { title: 'Named', body: 'Type: other' } },
    pulls: { 9: { title: 'P', body: 'Closes #1\nSection: chat' } },
  });
  const fromEnv = join(w.root, 'env.jsonl');
  const fromFlag = join(w.root, 'flag.jsonl');
  w.env.TICKET_LABELS_UNDO_LOG = fromEnv;
  assert.equal(w.run(TOOL, 'pr', '--repo', R, '--pr', '9', '--undo-log', fromFlag).status, 0);
  assert.equal(existsSync(fromEnv), false);
  assert.deepEqual(without(read(fromFlag)), [
    {
      ticket: `${R}#1`,
      label: 'area: chat',
      rule: 'section',
      line: 'pull request Section: chat',
      undo: { remove: 'area: chat' },
    },
    {
      ticket: `${R}#1`,
      label: 'type: other',
      rule: 'type',
      line: 'Type: other',
      undo: { remove: 'type: other' },
    },
  ]);
  const again = world(t, { issues: { 1: { title: 'A', body: 'Section: runs\nType: feature' } } });
  again.env.TICKET_LABELS_UNDO_LOG = join(again.root, 'env.jsonl');
  assert.equal(again.run(TOOL, 'label', '--repo', R, '--issue', '1').status, 0);
  assert.deepEqual(
    read(again.env.TICKET_LABELS_UNDO_LOG).map((e) => e.label),
    ['area: runs', 'type: feature'],
  );
});

test('a security ticket logs section and type only, never a rating', (t) => {
  const w = world(t, {
    issues: {
      1: { title: 'A', labels: ['sensitive'], body: 'Section: chat\nType: bug\nSeverity: major' },
    },
  });
  const log = join(w.root, 'undo.jsonl');
  w.run(TOOL, 'label', '--repo', R, '--issue', '1', '--undo-log', log);
  const text = readFileSync(log, 'utf8');
  assert.deepEqual(
    read(log).map((e) => e.label),
    ['area: chat', 'type: bug'],
  );
  assert.doesNotMatch(text, /severity|major/iu);
});

test('no log without the flag or the environment, and none for a sweep that only lists', (t) => {
  const w = world(t, { issues: { 1: { title: 'A', body: 'Section: chat\nType: feature' } } });
  delete w.env.TICKET_LABELS_UNDO_LOG;
  assert.equal(w.run(TOOL, 'sweep', '--repo', R, '--write').status, 0);
  assert.deepEqual(w.labels(1), ['area: chat', 'type: feature']);
  const listing = world(t, { issues: { 1: { title: 'A', body: 'Section: chat\nType: feature' } } });
  const log = join(listing.root, 'undo.jsonl');
  listing.run(TOOL, 'sweep', '--repo', R, '--undo-log', log);
  assert.equal(existsSync(log), false);
  assert.equal(listing.writes().length, 0);
});

test('a log that cannot be written stops before any label is written', (t) => {
  const w = world(t, { issues: { 1: { title: 'A', body: 'Section: chat\nType: feature' } } });
  const r = w.run(
    TOOL,
    'label',
    '--repo',
    R,
    '--issue',
    '1',
    '--undo-log',
    join(w.root, 'no', 'such', 'dir', 'log'),
  );
  assert.equal(r.status, 2);
  assert.match(r.stderr, /undo log/u);
  assert.equal(w.writes().length, 0);
  assert.deepEqual(w.labels(1), []);
});
