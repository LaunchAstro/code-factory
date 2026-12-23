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
//   repo-map which <path>...               the owner of each path
//   repo-map check --base <rev>            fails when a file added since <rev> is unowned
//   repo-map connections --write|--check   section and package dependencies, from the code
//
// Options: --map <file> (default docs/map/sections.json), --out <file> (the
// connections file, default docs/map/connections.md), --root <dir> (default:
// the current directory's repository).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DEFAULT_CONNECTIONS, connections, staleLines } from './repo-map/connections.mjs';
import { DEFAULT_MAP, addedSince, compile, git, lines, readMap } from './repo-map/map.mjs';

export { compile, globToRegExp, readMap } from './repo-map/map.mjs';

const VALUED = new Set(['--map', '--root', '--base', '--out']);

function parse(argv) {
  const opts = { map: DEFAULT_MAP, out: DEFAULT_CONNECTIONS, root: null, base: null, rest: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (VALUED.has(a)) {
      if (argv[i + 1] === undefined) throw new Error(`${a} needs a value`);
      opts[a.slice(2)] = argv[++i];
    } else opts.rest.push(a);
  }
  return opts;
}

function which(ctx) {
  if (ctx.opts.rest.length === 0) throw new Error('which needs at least one path');
  for (const p of ctx.opts.rest) ctx.out(`${p}\t${ctx.owner(p) ?? 'unowned'}`);
  return 0;
}

function check({ opts, root, owner, out, err }) {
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

function connectionsCommand({ opts, root, map, owner, out, err }) {
  const mode = opts.rest[0];
  if (mode !== '--write' && mode !== '--check')
    throw new Error('connections needs --write or --check');
  const file = join(root, opts.out);
  const want = connections(root, map, owner);
  if (mode === '--write') {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, want);
    out(`repo-map: wrote ${opts.out}.`);
    return 0;
  }
  if (!existsSync(file)) {
    err(`repo-map: ${opts.out} is missing. Run: repo-map connections --write`);
    return 1;
  }
  const stale = staleLines(readFileSync(file, 'utf8'), want);
  if (stale === null) {
    out(`repo-map: ${opts.out} matches the code.`);
    return 0;
  }
  err(`repo-map: ${opts.out} is out of date with the code:`);
  for (const l of stale) err(l);
  err('Run: repo-map connections --write, and commit the result.');
  return 1;
}

const COMMANDS = { which, check, connections: connectionsCommand };

export function main(argv, out = console.log, err = console.error) {
  const [command, ...args] = argv;
  try {
    const run = Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : null;
    if (!run)
      throw new Error(
        `unknown command ${JSON.stringify(command)}; use which, check or connections`,
      );
    const opts = parse(args);
    const root = opts.root ?? git(process.cwd(), ['rev-parse', '--show-toplevel']).trim();
    const map = readMap(join(root, opts.map));
    return run({ opts, root, map, owner: compile(map), out, err });
  } catch (error) {
    err(`repo-map: ${error.message}`);
    return 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  process.exit(main(process.argv.slice(2)));
