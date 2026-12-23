#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// repo-map: a project's section map, read from a file in the project itself
// (repo-map.md). Every tracked path belongs to one section, to the shared
// list, or to no one (unowned). The rule is the Work Map's, so the two agree:
// "**" spans folders, "*" stays inside one, "?" is one character, a leading
// "**/" may match nothing; the matching glob with the most literal characters
// owns a path, and on a tie the earlier rule wins (shared first, then the
// sections in file order).
//
//   repo-map which <path>...            the owner of each path
//   repo-map check --base <rev>         fails when a file added since <rev> is unowned
//
// Options: --map <file> (default docs/map/sections.json), --root <dir>
// (default: the current directory's repository).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SCHEMA = 'repo-map/1';
export const DEFAULT_MAP = 'docs/map/sections.json';
const ID = /^[a-z][a-z0-9-]{0,39}$/u;

/** "**" spans folders, "*" stays inside one, "?" is one character. */
export function globToRegExp(glob) {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      const slash = glob[i + 2] === '/';
      out += slash ? '(?:.*/)?' : '.*';
      i += slash ? 2 : 1;
    } else if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else out += c.replaceAll(/[.+^${}()|[\]\\]/gu, '\\$&');
  }
  return new RegExp(`^${out}$`, 'u');
}

/** Reads and validates a map file; throws with every problem found. */
export function readMap(file) {
  let map;
  try {
    map = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`cannot read the map ${file}: ${error.message}`, { cause: error });
  }
  const problems = [];
  if (map?.schema !== SCHEMA) problems.push(`schema must be "${SCHEMA}"`);
  if (!Array.isArray(map?.shared)) problems.push('shared must be a list of globs');
  if (!Array.isArray(map?.sections) || map.sections.length === 0)
    problems.push('sections must be a non-empty list');
  const seen = new Set();
  for (const [i, s] of (Array.isArray(map?.sections) ? map.sections : []).entries()) {
    const where = `section ${s?.id ?? `#${i + 1}`}`;
    if (typeof s?.id !== 'string' || !ID.test(s.id)) problems.push(`${where}: id must match ${ID}`);
    else if (seen.has(s.id)) problems.push(`${where}: id appears twice`);
    else seen.add(s.id);
    if (typeof s?.title !== 'string' || !s.title.trim()) problems.push(`${where}: title is empty`);
    if (typeof s?.does !== 'string' || !s.does.trim()) problems.push(`${where}: does is empty`);
    if (!Array.isArray(s?.paths)) problems.push(`${where}: paths must be a list of globs`);
  }
  const globs = [
    ...(Array.isArray(map?.shared) ? map.shared : []),
    ...(Array.isArray(map?.sections) ? map.sections : []).flatMap((s) =>
      Array.isArray(s?.paths) ? s.paths : [],
    ),
  ];
  for (const g of globs)
    if (typeof g !== 'string' || !g) problems.push(`not a glob: ${JSON.stringify(g)}`);
  if (problems.length > 0)
    throw new Error(`the map ${file} is not valid:\n  ${problems.join('\n  ')}`);
  return map;
}

/** The owner function for a validated map: a section id, 'shared', or null (unowned). */
export function compile(map) {
  const rule = (section, glob) => ({
    section,
    re: globToRegExp(glob),
    weight: glob.replaceAll(/[*?]/gu, '').length,
  });
  const rules = [
    ...map.shared.map((g) => rule(null, g)),
    ...map.sections.flatMap((s) => s.paths.map((g) => rule(s.id, g))),
  ];
  return (path) => {
    let best = null;
    for (const r of rules) if (r.re.test(path) && (!best || r.weight > best.weight)) best = r;
    return best ? (best.section ?? 'shared') : null;
  };
}

const git = (root, args) =>
  execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
const lines = (text) => text.split('\n').filter(Boolean);

/** Paths added (or renamed to) between the merge base of <base> and HEAD. */
export function addedSince(root, base) {
  const mergeBase = git(root, ['merge-base', base, 'HEAD']).trim();
  return lines(
    git(root, ['diff', '--name-only', '--no-renames', '--diff-filter=A', mergeBase, 'HEAD']),
  );
}

function parse(argv) {
  const opts = { map: DEFAULT_MAP, root: null, base: null, rest: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--map' || a === '--root' || a === '--base') {
      if (argv[i + 1] === undefined) throw new Error(`${a} needs a value`);
      opts[a.slice(2)] = argv[++i];
    } else opts.rest.push(a);
  }
  return opts;
}

export function main(argv, out = console.log, err = console.error) {
  const [command, ...args] = argv;
  try {
    const opts = parse(args);
    const root = opts.root ?? git(process.cwd(), ['rev-parse', '--show-toplevel']).trim();
    const mapFile = join(root, opts.map);
    const owner = compile(readMap(mapFile));
    if (command === 'which') {
      if (opts.rest.length === 0) throw new Error('which needs at least one path');
      for (const p of opts.rest) out(`${p}\t${owner(p) ?? 'unowned'}`);
      return 0;
    }
    if (command === 'check') {
      if (!opts.base) throw new Error('check needs --base <rev>');
      const tracked = lines(git(root, ['ls-files']));
      const unowned = tracked.filter((p) => owner(p) === null);
      const added = new Set(addedSince(root, opts.base));
      const newUnowned = unowned.filter((p) => added.has(p));
      out(`repo-map: ${tracked.length} tracked files, ${unowned.length} owned by no section.`);
      if (newUnowned.length > 0) {
        err(`repo-map: ${newUnowned.length} added file(s) belong to no section in ${opts.map}:`);
        for (const p of newUnowned) err(`  ${p}`);
        err(`Add a path glob for each to the section that owns it in ${opts.map}, or to "shared".`);
        return 1;
      }
      out(`repo-map: every file added since ${opts.base} belongs to a section.`);
      return 0;
    }
    throw new Error(`unknown command ${JSON.stringify(command)}; use which or check`);
  } catch (error) {
    err(`repo-map: ${error.message}`);
    return 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  process.exit(main(process.argv.slice(2)));
