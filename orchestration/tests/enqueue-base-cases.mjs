// SPDX-License-Identifier: AGPL-3.0-only
// --base (#286): with no merge queue, the merge script's last read before the
// merge is the base branch, and it waits when the branch is not the sha the
// caller tested on. batch-land.mjs passes the main its batch assumed.
import assert from "node:assert/strict";
import test from "node:test";
import { described, fixture, head } from "./enqueue-fixture.mjs";

const main = "d".repeat(40);
function direct(t) {
  const f = fixture(t);
  f.pr.isMergeQueueEnabled = false;
  f.pr.body = `${described}\n**Risk:** medium, the reason for this rank.`;
  f.data.rules.body = [[]];
  f.data.runs.body = [{ total_count: 0, check_runs: [] }];
  f.data.sol.body = [[{ id: 1, context: "Sol verdict", state: "success" }]];
  return f;
}
const merges = (f) => f.recorded().filter((a) => /\/merge$/u.test(a[1] ?? ""));

test("merges when the base branch is still the given sha, read just before the merge", (t) => {
  const f = direct(t);
  const result = f.run(["--base", main]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const calls = f.recorded().map((a) => a[1]);
  const at = calls.indexOf("repos/fixture/repo/git/ref/heads/main");
  assert.ok(at > 0, "the base is read");
  assert.equal(
    calls.indexOf("repos/fixture/repo/pulls/17/merge"),
    at + 1,
    "and nothing between it and the merge",
  );
});

test("waits with gate=base reason=moved when the base branch moved", (t) => {
  const f = direct(t);
  const result = f.run(["--base", "e".repeat(40)]);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(result.stdout.trim(), "WAIT gate=base reason=moved");
  assert.equal(merges(f).length, 0);
});

test("a failed base read waits and never merges", (t) => {
  const f = direct(t);
  f.data.baseRef = { exit: 1 };
  const result = f.run(["--base", main]);
  assert.equal(result.status, 2);
  assert.match(
    result.stdout,
    /^WAIT gate=read-base reason=failed-or-incomplete-response$/mu,
  );
  assert.equal(merges(f).length, 0);
});

test("--base takes a full lowercase sha only, and is refused on a merge-queue repository", (t) => {
  const f = direct(t);
  const bad = f.run(["--base", "D".repeat(40)]);
  assert.equal(bad.status, 2);
  assert.match(bad.stdout, /^WAIT gate=input /mu);
  const q = fixture(t);
  const queued = q.run(["--base", main]);
  assert.equal(queued.status, 1, queued.stdout);
  assert.match(
    queued.stdout,
    /^WAIT gate=base reason=queue-has-no-base-binding$/mu,
  );
});
