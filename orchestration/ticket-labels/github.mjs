// SPDX-License-Identifier: AGPL-3.0-only
// The GitHub reads and writes ticket-labels.mjs and build-note.mjs share.
import { execFileSync } from 'node:child_process';

export const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;

export class Failed extends Error {}

/** One `gh api` call. @param {string[]} args @param {unknown} [input] @returns {any} */
export function gh(args, input) {
  try {
    return JSON.parse(
      execFileSync('gh', ['api', ...args, ...(input === undefined ? [] : ['--input', '-'])], {
        encoding: 'utf8',
        timeout: 60_000,
        maxBuffer: 64 * 1024 * 1024,
        input: input === undefined ? undefined : JSON.stringify(input),
        stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      }),
    );
  } catch (error) {
    const status = /HTTP (\d{3})/u.exec(String(/** @type {any} */ (error)?.stderr ?? ''))?.[1];
    throw Object.assign(
      new Failed(`gh api ${args[0]} failed${status ? ` (HTTP ${status})` : ''}`),
      {
        status: Number(status ?? 0),
      },
    );
  }
}

/** Every page of a list. @param {string} path @returns {any[]} */
export const pages = (path) => {
  const all = gh([path, '--method', 'GET', '--paginate', '--slurp']);
  if (!Array.isArray(all) || !all.every(Array.isArray)) throw new Failed(`${path}: not a list`);
  return all.flat();
};

/** @param {any} issue */
export const labelsOf = (issue) =>
  (issue?.labels ?? []).map((/** @type {any} */ l) => (typeof l === 'string' ? l : l.name));

/** The value of each flag in `known`; anything else stops. @param {string[]} args @param {Record<string, 'value'|'list'|'flag'>} known */
export function flags(args, known) {
  /** @type {Record<string, any>} */
  const got = {};
  for (let i = 0; i < args.length; i++) {
    const kind = known[args[i] ?? ''];
    const name = (args[i] ?? '').slice(2);
    if (!kind) throw new Failed(`unknown option ${args[i]}`);
    if (kind === 'flag') {
      got[name] = true;
      continue;
    }
    const value = args[++i];
    if (value === undefined) throw new Failed(`--${name} needs a value`);
    if (kind === 'list') (got[name] ??= []).push(value);
    else got[name] = value;
  }
  if (!REPO.test(got.repo ?? '')) throw new Failed('--repo OWNER/NAME is needed');
  return got;
}

/** @param {string|undefined} value @param {string} name */
export function number(value, name) {
  if (!/^[1-9]\d{0,8}$/u.test(value ?? '')) throw new Failed(`${name} needs a number`);
  return Number(value);
}
