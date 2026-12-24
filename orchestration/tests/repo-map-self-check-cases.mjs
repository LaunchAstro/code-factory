// SPDX-License-Identifier: AGPL-3.0-only
// The repository checks its own map: every tracked file belongs to a section
// or to the shared list, and docs/map/connections.md matches the code. Run
// with the kit's tests, so a pull request that adds an unowned file or
// changes an import without regenerating the connections fails them. A
// planted copy proves each check fails when it should.
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../repo-map.mjs', import.meta.url));
const root = fileURLToPath(new URL('../..', import.meta.url));
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
const repoMap = (dir, ...args) =>
  spawnSync(process.execPath, [cli, ...args, '--root', dir], { encoding: 'utf8' });

/** Tracked files the map gives to no section and not to shared. */
function unowned(dir) {
  // -z: git would otherwise quote a path with spaces or non-ASCII characters.
  const tracked = git(dir, 'ls-files', '-z').split('\0').filter(Boolean);
  const r = repoMap(dir, 'which', ...tracked);
  assert.equal(r.status, 0, r.stderr);
  return r.stdout
    .split('\n')
    .filter((line) => line.endsWith('\tunowned'))
    .map((line) => line.slice(0, -'\tunowned'.length));
}

/** A clone of this repository's committed tree, removed after the test. */
function copy(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cf-repo-map-self-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  git(root, 'clone', '-q', '--local', '--no-hardlinks', root, dir);
  git(dir, 'config', 'user.email', 'fixture@example.invalid');
  git(dir, 'config', 'user.name', 'Fixture');
  git(dir, 'config', 'commit.gpgsign', 'false');
  return dir;
}

test('every tracked file in this repository belongs to a section or to shared', () => {
  const gaps = unowned(root);
  assert.deepEqual(gaps, [], `Add these to docs/map/sections.json:\n${gaps.join('\n')}`);
});

test("this repository's connections file matches its code", () => {
  const r = repoMap(root, 'connections', '--check');
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
});

test('a planted unowned file fails the file check, naming it', (t) => {
  const dir = copy(t);
  writeFileSync(join(dir, 'planted-unowned.bin'), 'x\n');
  git(dir, 'add', 'planted-unowned.bin');
  assert.deepEqual(unowned(dir), ['planted-unowned.bin']);
});

test('a connections file out of step with the code fails the connections check', (t) => {
  const dir = copy(t);
  appendFileSync(join(dir, 'docs/map/connections.md'), '- planted → nothing\n');
  const r = repoMap(dir, 'connections', '--check');
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /planted/u);
});
