// SPDX-License-Identifier: AGPL-3.0-only
// After MERGED the script runs build-note.mjs (#35), and whatever that
// answers, the merge's result stands.
import assert from "node:assert/strict";
import test from "node:test";
import { described, fixture, head } from "./enqueue-fixture.mjs";

function direct(t, env = {}) {
  const f = fixture(t, { BUILD_NOTE: "1", ...env });
  f.pr.isMergeQueueEnabled = false;
  f.pr.body = `${described}\n**Risk:** medium, the reason for this rank.`;
  f.data.rules.body = [[]];
  f.data.runs.body = [{ total_count: 0, check_runs: [] }];
  f.data.sol.body = [[{ id: 1, context: "Sol verdict", state: "success" }]];
  f.data.pull = {
    body: { merged: true, merge_commit_sha: "c".repeat(40), body: "Closes: none" },
  };
  return f;
}
const merged = `MERGED #17 head=${head} method=merge risk=medium`;

test("a merge runs the build note for the merged pull request", (t) => {
  const result = direct(t).run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split("\n"), [
    merged,
    "NOTE none fixture/repo#17 closes and advances no ticket",
  ]);
});

test("a build note that fails is printed and the merge still exits 0", (t) => {
  const f = direct(t);
  f.data.pull = { exit: 1 };
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^MERGED #17 .*\nNOTE failed reason=/u);
});

test("BUILD_NOTE=0 turns it off, and nothing is noted without a merge", (t) => {
  assert.equal(direct(t, { BUILD_NOTE: "0" }).run().stdout.trim(), merged);
  assert.doesNotMatch(fixture(t, { BUILD_NOTE: "1" }).run().stdout, /NOTE/u);
  const waiting = direct(t);
  waiting.data.sol.body = [[]];
  assert.doesNotMatch(waiting.run().stdout, /NOTE/u);
});
