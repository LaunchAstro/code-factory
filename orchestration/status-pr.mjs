#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Puts a status file `repo-map status` just wrote up for review (repo-map.md,
// "Publishing the status file"). When it differs from the default branch's
// copy, it is committed to a standing branch, with one pull request from that
// branch: opened the first time, updated after. GitHub makes and signs the
// commit, since a branch rule may ask for signed commits, and an unsigned one
// is refused. The default branch is never written, no branch is ever forced,
// and a second pull request is never opened. A branch or pull request of that
// name that this tool's account did not make is refused, and words a person
// wrote in the pull request are left alone. Each write is logged with its
// undo before it is made; --dry-run reads and says what it would do, and
// writes nothing.
//
//   status-pr --repo OWNER/NAME --file status.md --path docs/map/status.md \
//             --branch map/status [--sign-off] [--trailer "Key: value"]... \
//             (--as LOGIN --undo-log FILE | --dry-run)
//
// It is a tool only: nothing here runs it on a schedule.
import { appendFileSync, readFileSync } from 'node:fs';
import { Failed, flags, gh } from './ticket-labels/github.mjs';

/** The line `repo-map status` writes to say when the Sync read GitHub. */
const READ_LINE =
  /^GitHub was read on (\d{4}-\d{2}-\d{2} at \d{2}:\d{2}) UTC, for the Work Map Sync of (?:an unknown time|\d{4}-\d{2}-\d{2}T[\d:.]+Z)\.$/mu;
const TITLE = 'docs(map): refresh the status page from a Work Map Sync';
const SAFE_PATH = /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9._/ -]+$/u;
const SAFE_BRANCH = /^(?!refs\/|heads\/)(?!.*\.\.)(?!\/)(?!.*\/$)[A-Za-z0-9._/-]+$/u;

const TRAILER = /^[A-Za-z][A-Za-z-]*: \S.*$/u;
const COMMIT = `mutation ($input: CreateCommitOnBranchInput!) {
  createCommitOnBranch(input: $input) { commit { oid signature { isValid } author { email } } }
}`;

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

/**
 * Refuses a standing branch this tool's account did not make: every commit it
 * has beyond the default branch must be one of this tool's, signed, and the
 * page the only file they change. With none beyond it (its pull request was
 * merged), its head must be one.
 * @param {{repo: string, branch: string, base: string, head: string, path: string, login: string, email: string | null}} b
 */
function refuseOthersBranch({ repo, branch, base, head, path, login, email }) {
  const { total_commits: total, commits, files } = gh([`repos/${repo}/compare/${base}...${head}`]);
  if (!Array.isArray(commits) || !Array.isArray(files) || commits.length !== total)
    throw new Failed(`what ${branch} changes could not be read in full; nothing was written`);
  const made = total ? commits : [gh([`repos/${repo}/commits/${head}`])];
  const other = made.find(
    (/** @type {any} */ c) =>
      c.author?.login !== login ||
      c.commit?.verification?.verified !== true ||
      String(c.commit.message).split('\n')[0] !== TITLE ||
      (email && c.commit.author?.email !== email),
  );
  if (other)
    throw new Failed(
      `${branch} holds ${other.sha}, which is not a signed commit of this tool by ${login}; nothing was written`,
    );
  const beside = files.find((/** @type {any} */ f) => f.filename !== path);
  if (beside) throw new Failed(`${branch} also changes ${beside.filename}; nothing was written`);
}

/** The pull request's text for one read line. */
const bodyFor = (/** @type {string} */ branch, /** @type {string} */ read) =>
  [
    `Written by \`repo-map status\` and put here by \`status-pr\`. Review it and merge it by hand.`,
    '',
    read,
    '',
    `This is the only pull request from \`${branch}\`. The next Sync whose page differs adds a commit to it.`,
    '',
    '**Why:** the status page should match the last complete Sync.',
    '',
    '**Left undone:** none',
    'Closes: none',
  ].join('\n');

/** Whether a pull request still has only this tool's words. */
function ownWords(/** @type {any} */ pull, /** @type {string} */ branch) {
  const body = String(pull.body ?? '').replaceAll('\r\n', '\n');
  const read = READ_LINE.exec(body)?.[0];
  return pull.title === TITLE && read !== undefined && body === bodyFor(branch, read);
}

/**
 * Commits the page to `branch` when its head is still `head`. GitHub makes the
 * commit as the signed-in user and signs it. @returns {string} the new commit
 * @param {{repo: string, branch: string, head: string, path: string, text: string, headline: string, body: string, email: string | null}} c
 */
function commitPage({ repo, branch, head, path, text, headline, body, email }) {
  const answer = gh(['graphql', '--method', 'POST'], {
    query: COMMIT,
    variables: {
      input: {
        branch: { repositoryNameWithOwner: repo, branchName: branch },
        expectedHeadOid: head,
        message: { headline, body },
        fileChanges: {
          additions: [{ path, contents: Buffer.from(text, 'utf8').toString('base64') }],
        },
      },
    },
  });
  const made = answer?.data?.createCommitOnBranch?.commit;
  if (!made?.oid) throw new Failed(`${branch} was not committed to`);
  if (made.signature?.isValid !== true)
    throw new Failed(`GitHub did not sign ${made.oid} on ${branch}; undo it from the log`);
  if (email && made.author?.email !== email)
    throw new Failed(`${made.oid} is not signed off by its own author; undo it from the log`);
  return String(made.oid);
}

function main(/** @type {string[]} */ args) {
  const o = flags(args, {
    '--repo': 'value',
    '--file': 'value',
    '--path': 'value',
    '--branch': 'value',
    '--as': 'value',
    '--sign-off': 'flag',
    '--trailer': 'list',
    '--undo-log': 'value',
    '--dry-run': 'flag',
  });
  const dry = o['dry-run'] === true;
  const log = o['undo-log'] ?? null;
  if (!o.file) throw new Failed('--file is needed: the status file repo-map status wrote');
  if (!SAFE_PATH.test(o.path ?? '')) throw new Failed('--path needs a path in the repository');
  if (!SAFE_BRANCH.test(o.branch ?? '')) throw new Failed('--branch needs a branch name');
  const trailers = o.trailer ?? [];
  if (!trailers.every((/** @type {string} */ t) => TRAILER.test(t)))
    throw new Failed('--trailer needs "Key: value"');
  if (trailers.some((/** @type {string} */ t) => /^signed-off-by:/iu.test(t)))
    throw new Failed("a sign-off is only ever the signed-in account's own: use --sign-off");
  if (!dry && !log) throw new Failed('--undo-log FILE is needed to write; or use --dry-run');
  if (!dry && !o.as) throw new Failed('--as LOGIN is needed to write; or use --dry-run');
  const text = readFileSync(o.file, 'utf8');
  const [read, readAt] = READ_LINE.exec(text) ?? [];
  if (!read || !readAt)
    throw new Failed(
      'the status file does not say when GitHub was read; run repo-map status again',
    );
  const { repo, path, branch } = o;

  const user = gh(['user']);
  const login = String(user.login);
  if (o.as && login !== o.as) throw new Failed(`gh is signed in as ${login}, not ${o.as}`);
  const email = o['sign-off'] ? `${user.id}+${login}@users.noreply.github.com` : null;
  if (email) trailers.push(`Signed-off-by: ${user.name || login} <${email}>`);
  const main = String(gh([`repos/${repo}`]).default_branch);
  if (branch === main) throw new Failed('the standing branch cannot be the default branch');
  const base = String(gh([`repos/${repo}/git/ref/heads/${main}`]).object.sha);
  const onMain = textAt(repo, path, main);
  if (onMain === text) {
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

  if (open && open.user?.login !== login)
    throw new Failed(
      `pull request ${open.number} was opened by ${open.user?.login}, not ${login}; nothing was written`,
    );

  const head = headOf(repo, branch);
  if (head) refuseOthersBranch({ repo, branch, base, head, path, login, email });
  const standing = head ? textAt(repo, path, head) : null;
  for (const copy of [onMain, standing])
    if ((READ_LINE.exec(copy ?? '')?.[1] ?? '') > readAt)
      throw new Failed('the status file is older than the copy already there; nothing was written');
  const holds = standing === text;
  const title = TITLE;
  const body = bodyFor(branch, read);

  /** @type {{action: string, undo: Record<string, unknown>, extra?: Record<string, unknown>, run: () => void}[]} */
  const steps = [];
  if (!holds)
    steps.push({
      action: head ? 'update-branch' : 'create-branch',
      undo: head ? { reset_branch: branch, to: head } : { delete_branch: branch },
      extra: { branch, onto: head ?? base },
      run: () => {
        if (!head)
          gh([`repos/${repo}/git/refs`, '--method', 'POST'], {
            ref: `refs/heads/${branch}`,
            sha: base,
          });
        const sha = commitPage({
          repo,
          branch,
          head: head ?? base,
          path,
          text,
          email,
          headline: title,
          body: [read, ...(trailers.length ? ['', ...trailers] : [])].join('\n'),
        });
        if (headOf(repo, branch) !== sha)
          throw new Failed(`${branch} does not show the new commit after the write`);
        console.log(`${head ? 'COMMITTED' : 'CREATED'} ${branch} ${sha}`);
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
  else if (!ownWords(open, branch))
    console.log(`LEFT the words of pull request ${open.number}: a person changed them`);
  else if (open.body.replaceAll('\r\n', '\n') !== body)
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
