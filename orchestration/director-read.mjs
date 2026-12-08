#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// The director-read pass (#448). At the cap, a head Sol refused gets one
// director read, not a third round (METHOD, Review rounds). This command is
// the only writer of that pass: run from a director's herdr pane, it posts the
// read as a PR comment ending in a record block, then a "Director read" commit
// status on the exact head whose description carries the comment's sha256.
// enqueue.mjs reads the record back through the same helpers below, so the
// writer and the reader share one format.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { html, lines, visible } from "./description.mjs";
import { isMainModule } from "./main-module.mjs";

export const READ = "Director read";
export const RECORD = "Director read record (orchestration/director-read.mjs)";
// A piece labelled sensitive or high risk keeps the existing rule: Sol, the
// second model, approves its exact head. A director read never stands in.
export const SENSITIVE = /^(?:sensitive|high[- _]?risk|risk[ :/_-]+high)$/iu;
export const digest = (/** @type {string} */ text) =>
  createHash("sha256").update(text).digest("hex");
/** @param {string} text */
export const sealed = (text) => `record sha256 ${digest(text)}`;
export const SEAL = /^record sha256 ([a-f0-9]{64})$/u;

// The record block: one "Key: value" line each, after the last RECORD line.
/** @param {string} body @returns {Record<string, string>|null} */
export function parse(body) {
  const lines = body.split("\n");
  const at = lines.lastIndexOf(RECORD);
  if (at < 0) return null;
  /** @type {Record<string, string>} */
  const record = {};
  for (const line of lines.slice(at + 1)) {
    const [, key, value] = line.match(/^([A-Z][a-z ]+): (.+)$/u) ?? [];
    if (!key || !value || key in record) return null;
    record[key] = value;
  }
  return record;
}

/** @param {string} repo @param {number} pr */
export const commentUrl = (repo, pr) =>
  new RegExp(
    `^https://github\\.com/${repo.replace(/\./gu, "\\.")}/pull/${pr}#issuecomment-([1-9][0-9]*)$`,
    "iu",
  );

// An open finding is answered by its own line: the id, a colon and a reason.
/** @param {string} text @param {string} id */
export const answered = (text, id) =>
  /^S\d+-\d+$/u.test(id) &&
  text
    .split("\n")
    .some((l) =>
      new RegExp(`^\\s*(?:[-*] +)?\\**${id}\\**\\s*[:\u2014]\\**\\s*\\S.*\\p{L}{2}`, "u").test(l),
    );

const KEYS = ["Head", "Tree", "Sol status", "Sol comment", "Open findings", "Read file", "Director"];

// The comment whole, as this command writes it (Sol S452-1): the pass line,
// the read, then a record naming every key once, whose read file sha256 is
// the read's and whose open findings the read answers. The merge script takes
// nothing less; this command checks its own comment the same way first.
/** @param {string} body @param {{repo: string, pr: number}} target @returns {Record<string, string>|null} */
export function complete(body, target) {
  const lines = body.split("\n");
  const at = lines.lastIndexOf(RECORD);
  const record = parse(body);
  if (!record || KEYS.some((k) => !(k in record)) || Object.keys(record).length !== KEYS.length)
    return null;
  const text = lines.slice(2, at - 1).join("\n");
  const [, sha] = record["Read file"].match(/^\S.* sha256 ([a-f0-9]{64})$/u) ?? [];
  const open = record["Open findings"] === "none" ? [] : record["Open findings"].split(", ");
  if (
    !/^[a-f0-9]{40}$/u.test(record.Head) ||
    !/^[a-f0-9]{40}$/u.test(record.Tree) ||
    lines[0] !== `${READ} ${record.Head.slice(0, 7)}: pass` ||
    lines[1] !== "" ||
    lines[at - 1] !== "" ||
    !text.trim() ||
    sha !== digest(text) ||
    !/^[1-9][0-9]* (?:failure|error)$/u.test(record["Sol status"]) ||
    !commentUrl(target.repo, target.pr).test(record["Sol comment"]) ||
    !/^\S.* [A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+$/u.test(record.Director) ||
    !open.every((id) => answered(text, id))
  )
    return null;
  return record;
}

class Refused extends Error {
  /** @param {string} gate @param {string} reason @param {number} [code] */
  constructor(gate, reason, code = 1) {
    super(reason);
    this.gate = gate;
    this.code = code;
  }
}

/** @param {string[]} args */
function options(args) {
  /** @type {Record<string, string>} */
  const values = {};
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i],
      value = args[i + 1];
    if (
      !flag ||
      !["--repo", "--pr", "--head", "--read"].includes(flag) ||
      !value ||
      flag in values
    )
      throw new Refused("input", "usage", 2);
    values[flag] = value;
  }
  const repo = values["--repo"] ?? "",
    pr = values["--pr"] ?? "",
    head = values["--head"] ?? "",
    read = values["--read"] ?? "";
  if (
    !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(repo) ||
    !/^[1-9][0-9]{0,8}$/u.test(pr) ||
    !/^[a-f0-9]{40}$/u.test(head) ||
    !read
  )
    throw new Refused("input", "usage", 2);
  return { repo, pr: Number(pr), head, read: resolve(read) };
}

/** @param {string} gate @param {string[]} args @param {string} [input] */
function gh(gate, args, input) {
  try {
    return JSON.parse(
      execFileSync("gh", ["api", ...args], {
        encoding: "utf8",
        timeout: 15000,
        maxBuffer: 8 * 1024 * 1024,
        input,
        stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      }),
    );
  } catch {
    throw new Refused(gate, "failed-or-incomplete-response", 2);
  }
}

// The caller is a director: its herdr pane sits in a workspace named for a
// director (PST-Director-10) or HQ. A lane, an orchestrator or a plain shell
// is refused. The merge script never trusts this alone: it checks the record.
function director() {
  const workspace = process.env.HERDR_WORKSPACE_ID ?? "",
    pane = process.env.HERDR_PANE_ID ?? "";
  const refuse = new Refused("caller", "not-a-director-pane");
  if (process.env.HERDR_ENV !== "1" || !workspace || !pane.startsWith(`${workspace}:`))
    throw refuse;
  let list;
  try {
    list = JSON.parse(
      execFileSync("herdr", ["workspace", "list"], {
        encoding: "utf8",
        timeout: 10000,
        stdio: ["ignore", "pipe", "pipe"],
      }),
    ).result?.workspaces;
  } catch {
    throw refuse;
  }
  const label = Array.isArray(list)
    ? list.find((w) => w?.workspace_id === workspace)?.label
    : undefined;
  if (typeof label !== "string" || !/(?:^|-)(?:director|hq)(?:-|$)/iu.test(label))
    throw refuse;
  return `${label} ${pane}`;
}

// Sol's verdict on this head (SOL-PROMPT.md; Sol S452-3): the comment's last
// five non-blank lines are the footer exactly, and GitHub shows those same five
// lines, as plain text, at the end of the comment's own closing paragraph. No
// line scan decides what GitHub hides (a comment opened anywhere in a line),
// shows as code (fenced, indented, pre) or quotes (a blockquote, list or
// details block): its renderer does. A comment that passes the raw check costs
// one render. Returns the comment's lines as GitHub shows them, or null.
/** @param {string} body @param {string} head @returns {string[]|null} */
export function verdict(body, head) {
  const foot = body.split("\n").map((l) => l.trimEnd()).filter(Boolean).slice(-5);
  const want = [
    /^Reviewer: Sol \(Codex\)$/u,
    /^Model: \S/u,
    new RegExp(`^Head SHA: ${head}$`, "u"),
    /^Verdict: (?:approve|changes requested)$/u,
    /^Code review: \S/u,
  ];
  if (foot.length !== 5 || !foot.every((l, i) => want[i]?.test(l))) return null;
  let page;
  try {
    page = html(body).trimEnd();
  } catch {
    // Never fall back to an older verdict: a newer one may be the one in force.
    throw new Refused("read-sol-comment", "failed-or-incomplete-response", 2);
  }
  // GitHub's HTML is well formed, so a page ending in </p> ends in a top-level
  // paragraph; markup anywhere around or between the five lines breaks the match.
  const esc = (/** @type {string} */ l) =>
    l.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");
  const tail = `${foot.map(esc).join("<br>\n")}</p>`;
  if (!page.endsWith(`<p>${tail}`) && !page.endsWith(`<br>\n${tail}`)) return null;
  return lines(page).map((l) => l.trim());
}

// Sol's open findings and disputes on this head, from its verdict comment's
// lines as GitHub shows them: "Open findings: 2 (S17-1, S17-2)" or
// "Open findings: 0 (none)".
/** @param {string[]} shown @returns {string[]} */
function openIds(shown) {
  /** @type {Set<string>} */
  const ids = new Set();
  for (const kind of ["findings", "disputes"]) {
    const found = shown.filter((l) => l.startsWith(`Open ${kind}:`));
    const [, count, list] =
      found[0]?.match(/^Open \w+: (\d+) \((none|S\d+-\d+(?:, S\d+-\d+)*)\)$/u) ?? [];
    if (found.length !== 1 || count === undefined || list === undefined)
      throw new Refused("sol-comment", "malformed");
    const named = list === "none" ? [] : list.split(", ");
    if (named.length !== Number(count))
      throw new Refused("sol-comment", "malformed");
    for (const id of named) ids.add(id);
  }
  return [...ids];
}

/** @param {ReturnType<typeof options>} target */
// The description as the merge script reads it, rendered (Sol S452-4).
/** @param {string} body */
function description(body) {
  try {
    return visible(body);
  } catch {
    throw new Refused("read-description", "failed-or-incomplete-response", 2);
  }
}

/** @param {ReturnType<typeof options>} target */
function record(target) {
  const who = director();
  const pr = gh("read-pr", [`repos/${target.repo}/pulls/${target.pr}`]);
  if (pr?.head?.sha !== target.head) throw new Refused("head", "moved-or-stale");
  if (pr.state !== "open" || pr.draft) throw new Refused("pr-state", "closed-or-draft");
  const labels = Array.isArray(pr.labels) ? pr.labels.map((l) => String(l?.name)) : [];
  if (
    labels.some((l) => SENSITIVE.test(l)) ||
    description(String(pr.body ?? "")).some((l) => /^\*\*Risk:\*\* *high\b/iu.test(l))
  )
    throw new Refused("sensitive", "needs-sol-approval");

  const pages = gh("read-sol", [
    `repos/${target.repo}/commits/${target.head}/statuses?per_page=100`,
    "--method",
    "GET",
    "--paginate",
    "--slurp",
  ]);
  if (!Array.isArray(pages) || pages.some((p) => !Array.isArray(p)))
    throw new Refused("read-sol", "failed-or-incomplete-response", 2);
  const sol = pages
    .flat()
    .filter((s) => String(s?.context).toLowerCase() === "sol verdict");
  if (!sol.length) throw new Refused("sol", "missing");
  const newest = sol.reduce((a, b) => (b.id > a.id ? b : a));
  if (newest.state === "success") throw new Refused("sol", "approved");
  if (!["failure", "error"].includes(newest.state))
    throw new Refused("sol", String(newest.state));

  // Sol's verdict comment for this head, read through the kit's trust gate.
  let gate;
  try {
    gate = JSON.parse(
      execFileSync(
        fileURLToPath(new URL("./trust-gate/trust-gate.sh", import.meta.url)),
        [target.repo, String(target.pr)],
        { encoding: "utf8", timeout: 60000, maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] },
      ),
    );
  } catch {
    throw new Refused("read-sol-comment", "failed-or-refused", 2);
  }
  if (!Array.isArray(gate?.comments) || "refused" in gate)
    throw new Refused("read-sol-comment", "failed-or-refused", 2);
  // The newest comment that is Sol's verdict on this head, rendering newest first.
  let found, seen;
  for (const c of [...gate.comments].reverse()) {
    seen = typeof c?.body === "string" ? verdict(c.body, target.head) : null;
    if (seen) {
      found = c;
      break;
    }
  }
  if (!found || !seen) throw new Refused("sol-comment", "missing");
  const open = openIds(seen);

  let text;
  try {
    text = readFileSync(target.read, "utf8");
  } catch {
    throw new Refused("read", "unreadable");
  }
  // The read as posted: its sha256 is the record's, so the merge script can check it.
  text = text.trim();
  if (!text) throw new Refused("read", "empty");
  for (const id of open)
    if (!answered(text, id)) throw new Refused("read", `unanswered ${id}`);

  const commit = gh("read-commit", [`repos/${target.repo}/git/commits/${target.head}`]);
  const tree = commit?.tree?.sha;
  if (!/^[a-f0-9]{40}$/u.test(String(tree)))
    throw new Refused("read-commit", "failed-or-incomplete-response", 2);

  const home = homedir();
  const shown = target.read.startsWith(`${home}/`) ? `~${target.read.slice(home.length)}` : target.read;
  const body = [
    `${READ} ${target.head.slice(0, 7)}: pass`,
    "",
    text,
    "",
    RECORD,
    `Head: ${target.head}`,
    `Tree: ${tree}`,
    `Sol status: ${newest.id} ${newest.state}`,
    `Sol comment: ${found.url}`,
    `Open findings: ${open.length ? open.join(", ") : "none"}`,
    `Read file: ${shown} sha256 ${digest(text)}`,
    `Director: ${who}`,
  ].join("\n");
  if (body.length > 60000) throw new Refused("read", "too-long");
  if (!complete(body, target)) throw new Refused("read", "incomplete-record");

  const comment = gh(
    "comment",
    [`repos/${target.repo}/issues/${target.pr}/comments`, "--method", "POST", "--input", "-"],
    JSON.stringify({ body }),
  );
  if (!/^https:\/\/github\.com\//u.test(String(comment?.html_url)) || comment.body !== body)
    throw new Refused("comment", "failed-or-incomplete-response", 2);
  gh("status", [
    `repos/${target.repo}/statuses/${target.head}`,
    "--method",
    "POST",
    "-f",
    "state=success",
    "-f",
    `context=${READ}`,
    "-f",
    `target_url=${comment.html_url}`,
    "-f",
    `description=${sealed(body)}`,
  ]);
  return comment.html_url;
}

if (isMainModule(import.meta.url)) {
  try {
    const target = options(process.argv.slice(2));
    const url = record(target);
    console.log(`DIRECTOR-READ #${target.pr} head=${target.head} comment=${url}`);
  } catch (error) {
    const refused =
      error instanceof Refused ? error : new Refused("internal", "unexpected-error", 2);
    console.log(
      `REFUSED gate=${encodeURIComponent(refused.gate)} reason=${encodeURIComponent(refused.message)}`,
    );
    process.exitCode = refused.code;
  }
}
