#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// The build note (ticket-labels.md, #35): after a merge, one comment on each
// ticket the pull request closes or advances, naming the pull request, the
// merged commit, what changed and the tests that prove it. Run again it adds
// nothing. A note about a security ticket names the pull request and commit
// only.
//
//   node orchestration/build-note.mjs --repo OWNER/NAME --pr N
import { isPrivate, links, prose } from './ticket-labels/facts.mjs';
import { Failed, flags, gh, labelsOf, number, pages } from './ticket-labels/github.mjs';

const GAP = Number(process.env.TICKET_WRITE_GAP_MS ?? 1100);
const TEST = /(?:^|\/)(?:tests?|__tests__)\/(?!.*\bfixtures\/)|\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const LIMIT = 1500;

/** One part of a description, under a `## Name` heading or a `Name:` line. @param {string} text @param {string} name */
function part(text, name) {
  const lines = text.split('\n');
  const start = new RegExp(`^(?:#{1,6} +)?(?:\\*\\*)?${name}:?(?:\\*\\*)?:?(.*)$`, 'iu');
  const at = lines.findIndex((l) => start.test(l));
  if (at < 0) return '';
  const rest = lines.slice(at + 1);
  // The part ends at the next heading, bold `**Name:**` line, or short `Name:` line.
  const end = rest.findIndex((l) => /^#{1,6} |^\*\*[^*]+:\*\*|^[A-Z][\w ]{1,40}:\s*$/u.test(l));
  return [start.exec(lines[at] ?? '')?.[1] ?? '', ...(end < 0 ? rest : rest.slice(0, end))]
    .join('\n')
    .trim();
}

/** Text that notifies no one and fits a comment. @param {string} text */
const quiet = (text) => {
  const plain = text.replaceAll('@', '@\u200B');
  return plain.length > LIMIT ? `${plain.slice(0, LIMIT).trimEnd()} (cut short)` : plain;
};

function main() {
  const o = flags(process.argv.slice(2), { '--repo': 'value', '--pr': 'value' });
  const n = number(o.pr, '--pr');
  const pull = gh([`repos/${o.repo}/pulls/${n}`]);
  if (pull.merged !== true || !/^[a-f0-9]{40}$/u.test(pull.merge_commit_sha ?? ''))
    throw new Failed(`${o.repo}#${n} is not merged`);
  const { tickets } = links(pull.body, o.repo);
  if (!tickets.length) {
    console.log(`NOTE none ${o.repo}#${n} closes and advances no ticket`);
    return;
  }
  const read = tickets.map((t) => ({ ...t, issue: gh([`repos/${t.repo}/issues/${t.n}`]) }));

  // One security ticket makes the whole description suspect, so no note quotes it.
  const secret = isPrivate(labelsOf(pull)) || read.some((t) => isPrivate(labelsOf(t.issue)));
  const text = prose(pull.body);
  const tests = secret
    ? []
    : pages(`repos/${o.repo}/pulls/${n}/files?per_page=100`)
        .filter((f) => f.status !== 'removed' && TEST.test(f.filename))
        .map((f) => `- \`${f.filename}\``);
  const proof = [part(text, 'How it was tested'), tests.join('\n')].filter(Boolean).join('\n\n');
  const detail = secret
    ? []
    : [
        '**What changed:**',
        quiet(part(text, 'What changed') || pull.title),
        '**Tests that prove it:**',
        quiet(proof || 'none named in the pull request'),
      ];

  const away = read.some((t) => t.repo.toLowerCase() !== o.repo.toLowerCase());
  const hidden = away && gh([`repos/${o.repo}`]).private !== false;
  const marker = `<!-- build-note ${o.repo}#${n} ${pull.merge_commit_sha} -->`;
  for (const t of read) {
    const key = `${t.repo}#${t.n}`;
    if (hidden && t.repo.toLowerCase() !== o.repo.toLowerCase()) {
      console.log(`NOTE skipped ${key} reason=private-repository`);
      continue;
    }
    const path = `repos/${t.repo}/issues/${t.n}/comments`;
    if (pages(`${path}?per_page=100`).some((c) => String(c.body).includes(marker))) {
      console.log(`NOTE present ${key}`);
      continue;
    }
    const verb = t.closes ? 'Built' : 'Advanced';
    const body = [
      `${verb} in ${o.repo}#${n}, merged as ${o.repo}@${pull.merge_commit_sha}.`,
      ...detail,
      marker,
    ].join('\n\n');
    gh([path, '--method', 'POST'], { body });
    console.log(`NOTE added ${key}`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, GAP);
  }
}

try {
  main();
} catch (error) {
  console.log(`NOTE failed reason=${encodeURIComponent(/** @type {Error} */ (error).message)}`);
  process.exitCode = 2;
}
