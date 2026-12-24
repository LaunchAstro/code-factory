// SPDX-License-Identifier: AGPL-3.0-only
// What a ticket's own text and labels say about it: its section, its type and,
// for a bug, its rating (see ../ticket-labels.md). A fact the text doesn't
// state is reported missing, never guessed. The labels are the ones the Work
// Map reads.
import { compile } from '../repo-map/map.mjs';

export const PRIVATE = ['security', 'sensitive'];
const AREA = 'area: ';
const TYPES = ['feature', 'bug', 'other'];
const RATINGS = ['major', 'minor'];
// The Work Map's own rules: these labels or titles already settle the type.
const BUG_LABEL = /^(?:bug|severity:.*)$/u;
const OTHER_LABEL = /^(?:chore|maintenance|research|docs|documentation|spec|idea|wayfinder:map)$/u;
const OTHER_TITLE = /^(?:Spec|Specification|Idea):/iu;
// A question to settle, not work: the Work Map counts it nowhere, so it has no type.
const QUESTION_LABEL = /^wayfinder:(?:grilling|research|prototype)$/u;

/** @param {readonly string[]} labels */
export const isPrivate = (labels) => labels.some((l) => PRIVATE.includes(l));

/** The text a reader sees as prose: no comments and no code blocks. @param {string|null|undefined} body */
export const prose = (body) =>
  (body ?? '')
    .replaceAll('\r', '')
    .replaceAll(/<!--[\s\S]*?(?:-->|$)/gu, '')
    .replaceAll(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[`~]*[ \t]*$|$(?![\s\S]))/gmu, '');

/**
 * Each distinct value of a `Name: value` line, bold or backticked or not, with
 * the first line that states it, trimmed. @param {string} text @param {string} name
 * @returns {{value: string, line: string}[]}
 */
function statements(text, name) {
  const line = new RegExp(`^\\s*(?:[-*] +)?(?:\\*\\*)?${name}:(.*)$`, 'gmu');
  /** @type {Map<string, string>} */
  const found = new Map();
  for (const m of text.matchAll(line)) {
    const value = (m[1] ?? '').replaceAll(/[*`\s]/gu, '').replace(/\.$/u, '');
    if (!found.has(value)) found.set(value, m[0].trim());
  }
  return [...found].map(([value, at]) => ({ value, line: at }));
}

/** The values of a `Name: value` line. @param {string} text @param {string} name */
const declared = (text, name) => statements(text, name).map((s) => s.value);

/** Each file path the text names, links left out. @param {string} text */
const paths = (text) =>
  [
    ...text
      .replaceAll(/\bhttps?:\/\/\S+/gu, ' ')
      .matchAll(/(?<![\w./@-])(?:[\w.@-]+\/)+[\w.@-]*\w/gu),
  ].map((m) => m[0].replace(/^\.\//u, ''));

/**
 * `named` says, for each label in `add`, which rule added it and the ticket's
 * own line (or label, or title) that named it.
 * @typedef {{rule: 'section'|'type'|'severity', label: string, line: string}} Named
 * @typedef {{add: string[], missing: {fact: string, why: string}[], named: Named[]}} Facts
 */

/** @param {string} text @param {any} map @returns {{id?: string, why?: string, line?: string}} */
function sectionOf(text, map) {
  const lines = statements(text, 'Section');
  if (lines.length > 1) return { why: 'more than one Section line' };
  const [first] = lines;
  if (first !== undefined)
    return first.value === 'outside' ||
      map.sections.some((/** @type {any} */ s) => s.id === first.value)
      ? { id: first.value, line: first.line }
      : { why: 'its Section line names no section of the map' };
  // A hint for whoever adds the line, never a label: on 248 placed Ops Astro
  // tickets the files in the text named the wrong section 4 times in 10.
  const owners = [...new Set(paths(text).map(compile(map)))]
    .filter((o) => o && o !== 'shared')
    .sort();
  return {
    why: `no Section line${owners.length ? `; it names files of ${owners.join(', ')}` : ''}`,
  };
}

/**
 * The type the ticket settles, and what settled it.
 * @param {string} text @param {string} title @param {readonly string[]} labels
 * @returns {{type: string, line: string}|null}
 */
function typeOf(text, title, labels) {
  const bug = labels.find((l) => BUG_LABEL.test(l));
  if (bug) return { type: 'bug', line: `label ${bug}` };
  const other = labels.find((l) => OTHER_LABEL.test(l));
  if (other) return { type: 'other', line: `label ${other}` };
  if (OTHER_TITLE.test(title)) return { type: 'other', line: `title: ${title}` };
  const [line, second] = statements(text, 'Type');
  return line !== undefined && second === undefined && TYPES.includes(line.value)
    ? { type: line.value, line: line.line }
    : null;
}

/**
 * The labels to add to a ticket, and the facts nothing states. A label already
 * there stands. `standIn` is the section of the pull request that closes the
 * ticket, used only when the ticket itself names none.
 * @param {{title: string, body?: string|null, labels: readonly string[]}} ticket
 * @param {{map: any, noMap?: string, standIn?: string|null}} context @returns {Facts}
 */
export function facts(ticket, { map, noMap, standIn = null }) {
  const { title, labels } = ticket;
  const text = `${title}\n${prose(ticket.body)}`;
  /** @type {Facts} */
  const found = { add: [], missing: [], named: [] };
  const add = (
    /** @type {Named['rule']} */ rule,
    /** @type {string} */ label,
    /** @type {string} */ line,
  ) => {
    found.add.push(label);
    found.named.push({ rule, label, line });
  };

  const known = (/** @type {string} */ id) =>
    id === 'outside' || !map || map.sections.some((/** @type {any} */ s) => s.id === id);
  const areas = labels.filter((l) => l.startsWith(AREA) && known(l.slice(AREA.length).trim()));
  if (areas.length > 1) found.missing.push({ fact: 'section', why: 'two section labels' });
  else if (areas.length === 0) {
    const named = map ? sectionOf(text, map) : { why: noMap ?? 'no section map' };
    const silent = map && !declared(text, 'Section').length;
    const id = named.id ?? (silent && standIn && known(standIn) ? standIn : null);
    if (id) add('section', `${AREA}${id}`, named.line ?? `pull request Section: ${id}`);
    else found.missing.push({ fact: 'section', why: named.why ?? '' });
  }

  const typed = labels.find((l) => /^type:/u.test(l));
  const settled = typed ? null : typeOf(text, title, labels);
  const type = typed ? typed.slice('type:'.length).trim() : (settled?.type ?? null);
  if (!typed && !labels.some((l) => QUESTION_LABEL.test(l))) {
    if (settled) add('type', `type: ${settled.type}`, settled.line);
    else found.missing.push({ fact: 'type', why: `no "Type: ${TYPES.join('|')}" line` });
  }

  // A security ticket's rating is never written, and never reported missing.
  if (type === 'bug' && !isPrivate(labels) && !labels.some((l) => /^severity:/u.test(l))) {
    const [line, second] = statements(text, 'Severity');
    if (line !== undefined && second === undefined && RATINGS.includes(line.value))
      add('severity', `severity:${line.value}`, line.line);
    else found.missing.push({ fact: 'severity', why: `no "Severity: ${RATINGS.join('|')}" line` });
  }
  return found;
}

/**
 * The tickets a pull request finishes or moves on, from its `Closes #n` and
 * `Advances #n` lines, as `owner/name#n`; and the section it declares.
 * @param {string|null|undefined} body @param {string} repo
 */
export function links(body, repo) {
  const text = prose(body);
  const ref =
    /(?:^|, *)(?:(?:closes|advances):? +)?(?:([\w.-]+\/[\w.-]+)?#|https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/)([1-9]\d*)(?=\.?\s*$|,)/giu;
  /** @type {Map<string, {repo: string, n: number, closes: boolean}>} */
  const tickets = new Map();
  for (const line of text.split('\n').map((l) => l.trim().replace(/^[-*] +/u, ''))) {
    const closes = /^closes\b/iu.test(line);
    if (!closes && !/^advances\b/iu.test(line)) continue;
    for (const m of line.matchAll(ref)) {
      const at = m[1] ?? m[2] ?? repo;
      const key = `${at}#${m[3]}`;
      tickets.set(key, { repo: at, n: Number(m[3]), closes: closes || !!tickets.get(key)?.closes });
    }
  }
  const sections = declared(text, 'Section');
  return { tickets: [...tickets.values()], section: sections.length === 1 ? sections[0] : null };
}
