#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Puts a status file `repo-map status` just wrote up for review (repo-map.md,
// "Publishing the status file"). When it differs from the default branch's
// copy, it becomes the one commit of a standing branch on top of the default
// branch, with one pull request from that branch: opened the first time,
// updated after. The default branch is never written, and a second pull
// request is never opened. Each write is logged with its undo before it is
// made; --dry-run reads and says what it would do, and writes nothing.
//
//   status-pr --repo OWNER/NAME --file status.md --path docs/map/status.md \
//             --branch map/status (--undo-log FILE | --dry-run)
//
// It is a tool only: nothing here runs it on a schedule.
import { appendFileSync, readFileSync } from 'node:fs';
import { Failed, flags, gh } from './ticket-labels/github.mjs';

/** The line `repo-map status` writes to say when the Sync read GitHub. */
const READ_LINE = /^GitHub was read on \d{4}-\d{2}-\d{2} at \d{2}:\d{2} UTC\b.*$/mu;
const SAFE_PATH = /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9._/ -]+$/u;
const SAFE_BRANCH = /^(?!.*\.\.)(?!\/)(?!.*\/$)[A-Za-z0-9._/-]+$/u;

const encodePath = (/** @type {string} */ p) => p.split('/').map(encodeURIComponent).join('/');

/** The file's text at `ref`, or null when the branch or the file is not there. */
function textAt(/** @type {string} */ repo, /** @type {string} */ path, /** @type {string} */ ref) {
  try {
    const file = gh([`repos/${repo}/contents/${encodePath(path)}?ref=${encodeURIComponent(ref)}`]);
    return Buffer.from(String(file.content ?? ''), 'base64').toString('utf8');
  } catch (error) {
    if (/** @type {any} */ (error).status === 404) return null;
    throw error;
  }
}

/** The branch's head commit, or null when there is no such branch. */
function headOf(/** @type {string} */ repo, /** @type {string} */ branch) {
  try {
    return String(gh([`repos/${repo}/git/ref/heads/${branch}`]).object.sha);
  } catch (error) {
    if (/** @type {any} */ (error).status === 404) return null;
    throw error;
  }
}

function main(/** @type {string[]} */ args) {
  const o = flags(args, {
    '--repo': 'value',
    '--file': 'value',
    '--path': 'value',
    '--branch': 'value',
    '--undo-log': 'value',
    '--dry-run': 'flag',
  });
  const dry = o['dry-run'] === true;
  const log = o['undo-log'] ?? null;
  if (!o.file) throw new Failed('--file is needed: the status file repo-map status wrote');
  if (!SAFE_PATH.test(o.path ?? '')) throw new Failed('--path needs a path in the repository');
  if (!SAFE_BRANCH.test(o.branch ?? '')) throw new Failed('--branch needs a branch name');
  if (!dry && !log) throw new Failed('--undo-log FILE is needed to write; or use --dry-run');
  const text = readFileSync(o.file, 'utf8');
  const read = READ_LINE.exec(text)?.[0];
  if (!read)
    throw new Failed(
      'the status file does not say when GitHub was read; run repo-map status again',
    );
  const { repo, path, branch } = o;

  const main = String(gh([`repos/${repo}`]).default_branch);
  if (branch === main) throw new Failed('the standing branch cannot be the default branch');
  const base = String(gh([`repos/${repo}/git/ref/heads/${main}`]).object.sha);
  if (textAt(repo, path, main) === text) {
    console.log(`UNCHANGED ${repo} ${path} matches ${main}`);
    return;
  }
  const owner = repo.split('/')[0];
  const pulls = gh([
    `repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}&base=${encodeURIComponent(main)}`,
  ]);
  if (!Array.isArray(pulls)) throw new Failed('the open pull requests could not be read');
  if (pulls.length > 1)
    throw new Failed(`more than one open pull request from ${branch}; close all but one first`);
  const open = pulls[0] ?? null;

  const head = headOf(repo, branch);
  const holds =
    head !== null &&
    (() => {
      const commit = gh([`repos/${repo}/git/commits/${head}`]);
      const parents = (commit.parents ?? []).map((/** @type {any} */ p) => p.sha);
      return parents.length === 1 && parents[0] === base && textAt(repo, path, branch) === text;
    })();
  const title = `Update ${path} from a Work Map Sync`;
  const body = [
    `Written by \`repo-map status\` and put here by \`status-pr\`. Review it and merge it by hand.`,
    '',
    read,
    '',
    `This is the only pull request from \`${branch}\`. The next Sync whose page differs replaces its one commit.`,
  ].join('\n');

  /** @type {{action: string, undo: Record<string, unknown>, extra?: Record<string, unknown>, run: () => void}[]} */
  const steps = [];
  if (!holds)
    steps.push({
      action: head ? 'update-branch' : 'create-branch',
      undo: head ? { reset_branch: branch, to: head } : { delete_branch: branch },
      extra: { branch, onto: base },
      run: () => {
        const tree = gh([`repos/${repo}/git/commits/${base}`]).tree.sha;
        const made = gh([`repos/${repo}/git/trees`, '--method', 'POST'], {
          base_tree: tree,
          tree: [{ path, mode: '100644', type: 'blob', content: text }],
        });
        const commit = gh([`repos/${repo}/git/commits`, '--method', 'POST'], {
          message: `${title}\n\n${read}`,
          tree: made.sha,
          parents: [base],
        });
        if (head)
          gh([`repos/${repo}/git/refs/heads/${branch}`, '--method', 'PATCH'], {
            sha: commit.sha,
            force: true,
          });
        else
          gh([`repos/${repo}/git/refs`, '--method', 'POST'], {
            ref: `refs/heads/${branch}`,
            sha: commit.sha,
          });
        if (headOf(repo, branch) !== commit.sha)
          throw new Failed(`${branch} does not show the new commit after the write`);
        console.log(`${head ? 'RESET' : 'CREATED'} ${branch} ${commit.sha}`);
      },
    });
  if (!open)
    steps.push({
      action: 'open-pull-request',
      undo: { close_pull_request_from: branch },
      extra: { branch, base: main },
      run: () => {
        const pr = gh([`repos/${repo}/pulls`, '--method', 'POST'], {
          title,
          head: branch,
          base: main,
          body,
        });
        console.log(`OPENED ${pr.html_url}`);
      },
    });
  else if (!holds || open.title !== title || open.body !== body)
    steps.push({
      action: 'update-pull-request',
      undo: { restore_pull_request: open.number, title: open.title, body: open.body },
      extra: { pull_request: open.number },
      run: () => {
        const pr = gh([`repos/${repo}/pulls/${open.number}`, '--method', 'PATCH'], {
          title,
          body,
        });
        console.log(`UPDATED ${pr.html_url}`);
      },
    });

  if (!steps.length) {
    console.log(`UNCHANGED ${repo} ${branch} already holds this page and its pull request is open`);
    return;
  }
  for (const step of steps) {
    if (dry) {
      console.log(`WOULD ${step.action} ${repo} ${branch}`);
      continue;
    }
    const entry = {
      time: new Date().toISOString(),
      repo,
      action: step.action,
      ...step.extra,
      undo: step.undo,
    };
    try {
      appendFileSync(/** @type {string} */ (log), `${JSON.stringify(entry)}\n`);
    } catch (error) {
      throw new Failed(
        `cannot append to the undo log: ${/** @type {Error} */ (error).message}; nothing more was written`,
      );
    }
    step.run();
  }
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(`status-pr: ${/** @type {Error} */ (error).message}`);
  process.exitCode = 2;
}
