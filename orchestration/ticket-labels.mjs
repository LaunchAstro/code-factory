#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Puts a ticket's section, type and bug rating on it as labels, from the
// ticket's own text and its repository's section map (ticket-labels.md, #35).
// Nothing is guessed: what the text doesn't state is printed as MISSING.
//
//   create --repo R --title T --body-file F [--label L]...   write a ticket, labelled
//   label  --repo R --issue N [--issue N]...                 label tickets already written
//   pr     --repo R --pr N                                   label what a pull request closes or advances
//   sweep  --repo R [--write]                                list (and label) open tickets missing a label
//
// label, pr and sweep take --undo-log FILE (or TICKET_LABELS_UNDO_LOG): each
// label is appended there, before it is written, with the label that undoes it.
import { appendFileSync, readFileSync } from 'node:fs';
import { DEFAULT_MAP, validMap } from './repo-map/map.mjs';
import { facts, links } from './ticket-labels/facts.mjs';
import { Failed, flags, gh, labelsOf, number, pages } from './ticket-labels/github.mjs';

// GitHub asks for a second between writes.
const GAP = Number(process.env.TICKET_WRITE_GAP_MS ?? 1100);
const pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, GAP);

/** @type {Map<string, {map: any, noMap?: string}>} */
const maps = new Map();
/** The repository's section map at its default branch; none is a stated reason, not an error. @param {string} repo */
function mapOf(repo) {
  const known = maps.get(repo);
  if (known) return known;
  let read;
  try {
    const map = gh([
      `repos/${repo}/contents/${DEFAULT_MAP}`,
      '-H',
      'Accept: application/vnd.github.raw+json',
    ]);
    read = { map: validMap(map, `${repo}'s ${DEFAULT_MAP}`) };
  } catch (error) {
    if (/** @type {any} */ (error).status !== 404) throw error;
    read = { map: null, noMap: `${repo} has no section map` };
  }
  maps.set(repo, read);
  return read;
}

/** The undo log the flag or the environment names, or null. @param {Record<string, any>} o */
const undoLog = (o) => o['undo-log'] || process.env.TICKET_LABELS_UNDO_LOG || null;

/**
 * Appends one line per label to the undo log before the write; a log that
 * cannot be written stops the run before anything is labelled.
 * @param {string} file @param {string} key @param {import('./ticket-labels/facts.mjs').Named[]} named
 */
function logWrites(file, key, named) {
  const time = new Date().toISOString();
  const text = named
    .map((n) =>
      JSON.stringify({
        time,
        ticket: key,
        label: n.label,
        rule: n.rule,
        line: n.line,
        undo: { remove: n.label },
      }),
    )
    .join('\n');
  try {
    appendFileSync(file, `${text}\n`);
  } catch (error) {
    throw new Failed(
      `cannot append to the undo log: ${/** @type {Error} */ (error).message}; nothing was labelled`,
    );
  }
}

const say = (/** @type {string} */ key, /** @type {{fact: string, why: string}[]} */ missing) => {
  for (const m of missing) console.log(`MISSING ${key} ${m.fact}: ${m.why}`);
};

/** Labels one issue as read, and reads the labels back. @param {string} repo @param {any} issue @param {{standIn?: string|null, write?: boolean, log?: string|null}} [o] */
function apply(repo, issue, { standIn = null, write = true, log = null } = {}) {
  const key = `${repo}#${issue.number}`;
  const { add, missing, named } = facts(
    { title: issue.title, body: issue.body, labels: labelsOf(issue) },
    { ...mapOf(repo), standIn },
  );
  if (add.length && write) {
    if (log) logWrites(log, key, named);
    const path = `repos/${repo}/issues/${issue.number}`;
    gh([`${path}/labels`, '--method', 'POST'], { labels: add });
    const now = labelsOf(gh([path]));
    if (!add.every((l) => now.includes(l))) {
      console.log(`FAILED ${key} labels not shown after the write: ${add.join(', ')}`);
      process.exitCode = 2;
      return { labelled: false, missing: missing.length > 0, complete: false };
    }
    pause();
  }
  if (add.length) console.log(`${write ? 'LABELLED' : 'WOULD-LABEL'} ${key} ${add.join(', ')}`);
  say(key, missing);
  const complete = !add.length && !missing.length;
  return { labelled: write && add.length > 0, missing: missing.length > 0, complete };
}

/** @param {string[]} args */
function create(args) {
  const o = flags(args, {
    '--repo': 'value',
    '--title': 'value',
    '--body-file': 'value',
    '--label': 'list',
  });
  if (!o.title?.trim() || !o['body-file']) throw new Failed('--title and --body-file are needed');
  const body = readFileSync(o['body-file'], 'utf8');
  const labels = o.label ?? [];
  const { add, missing } = facts({ title: o.title, body, labels }, mapOf(o.repo));
  const all = [...labels, ...add];
  let issue;
  try {
    issue = gh([`repos/${o.repo}/issues`, '--method', 'POST'], {
      title: o.title,
      body,
      labels: all,
    });
  } catch (error) {
    throw new Failed(
      `${/** @type {Error} */ (error).message}; check whether the ticket was written before trying again`,
    );
  }
  const key = `${o.repo}#${issue.number}`;
  console.log(`CREATED ${key} ${issue.html_url}`);
  const now = labelsOf(issue);
  if (!all.every((l) => now.includes(l))) {
    console.log(`FAILED ${key} labels not shown after the write: ${all.join(', ')}`);
    process.exitCode = 2;
  } else if (add.length) console.log(`LABELLED ${key} ${add.join(', ')}`);
  say(key, missing);
}

/** @param {string[]} args */
function label(args) {
  const o = flags(args, { '--repo': 'value', '--issue': 'list', '--undo-log': 'value' });
  if (!o.issue) throw new Failed('--issue is needed');
  for (const n of o.issue.map((/** @type {string} */ v) => number(v, '--issue'))) {
    const issue = gh([`repos/${o.repo}/issues/${n}`]);
    if (apply(o.repo, issue, { log: undoLog(o) }).complete) console.log(`COMPLETE ${o.repo}#${n}`);
  }
}

/** @param {string[]} args */
function pr(args) {
  const o = flags(args, { '--repo': 'value', '--pr': 'value', '--undo-log': 'value' });
  const pull = gh([`repos/${o.repo}/pulls/${number(o.pr, '--pr')}`]);
  const { tickets, section } = links(pull.body, o.repo);
  if (!tickets.length) console.log(`NONE ${o.repo}#${o.pr} closes and advances no ticket`);
  for (const t of tickets) {
    const issue = gh([`repos/${t.repo}/issues/${t.n}`]);
    // The pull request's section is one of its own repository's.
    const standIn = t.repo.toLowerCase() === o.repo.toLowerCase() ? section : null;
    if (apply(t.repo, issue, { standIn, log: undoLog(o) }).complete)
      console.log(`COMPLETE ${t.repo}#${t.n}`);
  }
}

/** @param {string[]} args */
function sweep(args) {
  const o = flags(args, { '--repo': 'value', '--write': 'flag', '--undo-log': 'value' });
  const open = pages(`repos/${o.repo}/issues?state=open&per_page=100`).filter(
    (i) => !i.pull_request,
  );
  const count = { complete: 0, labelled: 0, missing: 0 };
  for (const issue of open.toSorted((a, b) => a.number - b.number)) {
    const r = apply(o.repo, issue, { write: o.write === true, log: undoLog(o) });
    count.complete += Number(r.complete);
    count.labelled += Number(r.labelled);
    count.missing += Number(r.missing);
  }
  console.log(
    `SWEEP ${o.repo} open=${open.length} complete=${count.complete} labelled=${count.labelled} missing=${count.missing}`,
  );
}

const COMMANDS = { create, label, pr, sweep };
try {
  const [command = '', ...args] = process.argv.slice(2);
  if (!Object.hasOwn(COMMANDS, command))
    throw new Failed(`unknown command ${JSON.stringify(command)}; use create, label, pr or sweep`);
  COMMANDS[/** @type {keyof typeof COMMANDS} */ (command)](args);
} catch (error) {
  console.error(`ticket-labels: ${/** @type {Error} */ (error).message}`);
  process.exitCode = 2;
}
