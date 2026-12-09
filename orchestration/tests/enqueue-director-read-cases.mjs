// SPDX-License-Identifier: AGPL-3.0-only
// A director-read pass (#448): with no merge queue, a head Sol refused at its
// last round merges on a recorded director read of that exact head, posted by
// orchestration/director-read.mjs, and on nothing less.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { described, fixture, head } from "./enqueue-fixture.mjs";

const tree = "e".repeat(40),
  older = "b".repeat(40),
  login = "Nathan-Mulligan";
const sol = (id, state) => ({ id, context: "Sol verdict", state });
const url = (id, pr = 17) =>
  `https://github.com/fixture/repo/pull/${pr}#issuecomment-${id}`;
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

// The record as director-read.mjs writes it: the read, then its record block.
const answer =
  "S17-1: a coverage gap only; the landing-tree full is green at the same tree.";
function body({ at = head, at7 = at, solId = 1, solState = "failure", text = answer } = {}) {
  return [
    `Director read ${at7.slice(0, 7)}: pass`,
    "",
    text,
    "",
    "Director read record (orchestration/director-read.mjs)",
    `Head: ${at}`,
    `Tree: ${tree}`,
    `Sol status: ${solId} ${solState}`,
    `Sol comment: ${url(800)}`,
    "Open findings: S17-1",
    `Read file: ~/reads/17.md sha256 ${sha256(text)}`,
    "Director: PST-Director-10 w3YE:p1",
  ].join("\n");
}
const read = (text, extra = {}) => ({
  id: 2,
  context: "Director read",
  state: "success",
  target_url: url(901),
  description: `record sha256 ${sha256(text)}`,
  creator: { login },
  ...extra,
});

function direct(t, { level = "medium", text = body(), status = {} } = {}) {
  const f = fixture(t);
  f.pr.isMergeQueueEnabled = false;
  f.pr.body = `${described}\n**Risk:** ${level}, the reason for this rank.`;
  f.data.rules.body = [[]];
  f.data.runs.body = [{ total_count: 0, check_runs: [] }];
  const statuses = [sol(1, "failure"), read(text, status)];
  f.data.sol.body = [statuses];
  f.data.statuses.body = [{ sha: head, total_count: 2, statuses }];
  f.data.comment = {
    body: {
      id: 901,
      html_url: url(901),
      issue_url: "https://api.github.com/repos/fixture/repo/issues/17",
      user: { login },
      body: text,
    },
  };
  f.data.commit = { body: { sha: head, tree: { sha: tree } } };
  return f;
}
const merges = (f) => f.recorded().filter((a) => /\/merge$/u.test(a[1] ?? ""));
function waits(f, pattern) {
  const result = f.run();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, pattern);
  assert.equal(merges(f).length, 0);
}

test("a director-read pass on the exact head merges past Sol's refusal", (t) => {
  const f = direct(t);
  const result = f.run();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(
    result.stdout.trim(),
    `MERGED #17 head=${head} method=merge risk=medium`,
  );
  assert.equal(merges(f).length, 1);
  // The record was read from GitHub, not taken from the status alone.
  assert.ok(
    f.recorded().some((a) => a[1] === "repos/fixture/repo/issues/comments/901"),
  );
  assert.ok(
    f.recorded().some((a) => a[1] === `repos/fixture/repo/git/commits/${head}`),
  );
});

test("a pass recorded for an older head doesn't merge this one", (t) => {
  waits(direct(t, { text: body({ at: older }) }), /^WAIT gate=director-read reason=other-head$/mu);
});

test("a pass left on an older head is not on this one, so Sol's refusal stands", (t) => {
  const f = direct(t);
  const statuses = [sol(1, "failure")];
  f.data.sol.body = [statuses];
  f.data.statuses.body = [{ sha: head, total_count: 1, statuses }];
  waits(f, /^WAIT gate=Sol%20verdict reason=failure$/mu);
});

test("a hand-set status with no record doesn't merge", (t) => {
  waits(
    direct(t, { status: { target_url: null, description: "looks fine" } }),
    /^WAIT gate=director-read reason=no-record$/mu,
  );
});

test("a status pointing at a comment on another pull request doesn't merge", (t) => {
  waits(
    direct(t, { status: { target_url: url(901, 18) } }),
    /^WAIT gate=director-read reason=no-record$/mu,
  );
});

test("a record edited after its status was set doesn't merge", (t) => {
  const f = direct(t);
  f.data.comment.body.body = body().replace("Open findings: S17-1", "Open findings: none");
  waits(f, /^WAIT gate=director-read reason=record-mismatch$/mu);
});

test("a record whose tree is not the head's doesn't merge", (t) => {
  const f = direct(t);
  f.data.commit.body.tree.sha = "f".repeat(40);
  waits(f, /^WAIT gate=director-read reason=record-mismatch$/mu);
});

test("a record posted by someone other than the status's author doesn't merge", (t) => {
  const f = direct(t);
  f.data.comment.body.user.login = "someone-else";
  waits(f, /^WAIT gate=director-read reason=record-mismatch$/mu);
});

test("a later Sol run on the head voids the read", (t) => {
  const f = direct(t);
  const statuses = [sol(1, "failure"), read(body()), sol(3, "failure")];
  f.data.sol.body = [statuses];
  f.data.statuses.body = [
    { sha: head, total_count: 2, statuses: [statuses[1], statuses[2]] },
  ];
  waits(f, /^WAIT gate=director-read reason=sol-changed$/mu);
});

test("a sealed record with no read, answers or director doesn't merge (S452-1)", (t) => {
  const text = [
    "Director read record (orchestration/director-read.mjs)",
    `Head: ${head}`,
    `Tree: ${tree}`,
    "Sol status: 1 failure",
  ].join("\n");
  waits(direct(t, { text }), /^WAIT gate=director-read reason=incomplete-record$/mu);
});

test("a record whose read doesn't answer an open finding doesn't merge", (t) => {
  const text = body({ text: "Coverage only; nothing else is open." });
  waits(direct(t, { text }), /^WAIT gate=director-read reason=incomplete-record$/mu);
});

test("a record whose read text isn't the one its sha256 names doesn't merge", (t) => {
  const text = body().replace(answer, `${answer} Edited.`);
  waits(direct(t, { text }), /^WAIT gate=director-read reason=incomplete-record$/mu);
});

test("a Sol run that starts while the record is checked voids the read (S452-2)", (t) => {
  const f = direct(t);
  f.data.solAfter = {
    body: [[sol(1, "failure"), read(body()), sol(3, "pending")]],
  };
  waits(f, /^WAIT gate=director-read reason=sol-changed$/mu);
});

test("a status landing during the last reads before the merge voids the read (S452-2)", (t) => {
  for (const [during, status] of [
    ["rules", sol(3, "pending")],
    ["rules", read(body(), { id: 3 })],
    ["repo", sol(3, "pending")],
  ]) {
    const f = direct(t);
    f.data.lands = { during, status };
    waits(f, /^WAIT gate=director-read reason=sol-changed$/mu);
  }
});

test("a sensitive label needs Sol's own approval, not a director read", (t) => {
  for (const name of ["sensitive", "High-Risk", "risk: high"]) {
    const f = direct(t);
    f.pr.labels = { nodes: [{ name }], totalCount: 1 };
    waits(f, /^WAIT gate=director-read reason=sensitive$/mu);
  }
});

test("a high-risk description needs Sol's own approval, not a director read", (t) => {
  waits(direct(t, { level: "high" }), /^WAIT gate=director-read reason=sensitive$/mu);
});

test("a sensitive piece Sol approved still merges as before", (t) => {
  const f = direct(t, { level: "high" });
  const statuses = [sol(1, "success")];
  f.data.sol.body = [statuses];
  f.data.statuses.body = [{ sha: head, total_count: 1, statuses }];
  const result = f.run();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^MERGED #17 .* risk=high$/mu);
});

test("no Sol run at all doesn't merge on a director read", (t) => {
  const f = direct(t);
  const statuses = [read(body())];
  f.data.sol.body = [statuses];
  f.data.statuses.body = [{ sha: head, total_count: 1, statuses }];
  waits(f, /^WAIT gate=sol reason=missing$/mu);
});

test("a Sol run still going doesn't merge on a director read", (t) => {
  const f = direct(t);
  const statuses = [sol(1, "pending"), read(body())];
  f.data.sol.body = [statuses];
  f.data.statuses.body = [{ sha: head, total_count: 2, statuses }];
  waits(f, /^WAIT gate=director-read reason=sol-unfinished$/mu);
});

test("Sol's approval needs no record read", (t) => {
  const f = direct(t);
  const statuses = [sol(1, "success"), read(body())];
  f.data.sol.body = [statuses];
  f.data.statuses.body = [{ sha: head, total_count: 2, statuses }];
  assert.equal(f.run().status, 0);
  assert.equal(
    f.recorded().filter((a) => /\/comments\/|\/git\/commits\//u.test(a[1] ?? "")).length,
    0,
  );
});

test("an unreadable record waits with code 2", (t) => {
  const f = direct(t);
  f.data.comment = { exit: 1, raw: "" };
  const result = f.run();
  assert.equal(result.status, 2, result.stdout);
  assert.match(result.stdout, /^WAIT gate=read-director-read reason=failed-or-incomplete-response$/mu);
  assert.equal(merges(f).length, 0);
});

test("with --base (#286), the base read comes before the pass's last status re-read, which stays last", (t) => {
  const f = direct(t);
  const result = f.run(["--base", "d".repeat(40)]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const calls = f.recorded().map((a) => a[1] ?? "");
  const base = calls.indexOf("repos/fixture/repo/git/ref/heads/main");
  const merge = calls.indexOf("repos/fixture/repo/pulls/17/merge");
  assert.ok(base > 0 && base < merge, "the base is read before the merge");
  assert.equal(calls.slice(base + 1, merge).length, 1, "one read between them");
  assert.match(calls[merge - 1], /\/statuses\?/u, "and it is the status re-read");
});

test("with --base, a base that moved waits before the pass is re-read", (t) => {
  const f = direct(t);
  const result = f.run(["--base", "e".repeat(40)]);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(result.stdout.trim(), "WAIT gate=base reason=moved");
  assert.equal(merges(f).length, 0);
});
