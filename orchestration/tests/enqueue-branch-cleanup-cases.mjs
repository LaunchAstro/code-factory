// SPDX-License-Identifier: AGPL-3.0-only
// LaunchAstro/code-factory#14: the merge script switches on GitHub's
// "Automatically delete head branches" before it lands a pull request, and
// after a direct merge deletes the head branch GitHub left behind, logging
// the branch and its SHA first. Fork, protected, default and still-used
// branches are kept.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { described, fixture, head } from "./enqueue-fixture.mjs";

const branch = "feat/14-tidy";
const repoBody = (on) => ({
  allow_merge_commit: true,
  allow_squash_merge: true,
  allow_rebase_merge: true,
  delete_branch_on_merge: on,
});
const pullBody = (extra = {}) => ({
  number: 17,
  merged: true,
  head: {
    ref: branch,
    sha: head,
    repo: { full_name: "fixture/repo" },
  },
  base: {
    ref: "main",
    repo: { full_name: "fixture/repo", default_branch: "main" },
  },
  ...extra,
});

function setup(t, { queue = false, on = false } = {}) {
  const f = fixture(t, { BRANCH_CLEANUP: "1" });
  f.pr.isMergeQueueEnabled = queue;
  f.pr.body = `${described}\n**Risk:** medium, the reason for this rank.`;
  if (!queue) {
    // With no queue, Sol's commit status is the gate (enqueue-direct-cases).
    f.data.rules.body = [[]];
    f.data.runs.body = [{ total_count: 0, check_runs: [] }];
  }
  f.data.sol.body = [[{ id: 1, context: "Sol verdict", state: "success" }]];
  f.data.repo = { body: repoBody(on) };
  f.data.patch = { body: repoBody(true) };
  f.data.pull = { body: pullBody() };
  f.data.branch = {
    body: { name: branch, protected: false, commit: { sha: head } },
  };
  f.data.headUse = {
    body: {
      data: {
        repository: { ref: { associatedPullRequests: { totalCount: 0 } } },
      },
    },
  };
  f.data.basePulls = { body: [] };
  f.data.push = { exit: 0 };
  return f;
}

const calls = (f, pattern) =>
  f.recorded().filter((a) => pattern.test(a.join(" ")));
const patches = (f) => calls(f, /--method PATCH/u);
const deletes = (f) => f.git().filter((a) => a.includes("push"));
const missing = { exit: 1, stderr: "gh: Not Found (HTTP 404)\n" };

test("turns the setting on before merging, then logs and deletes the head branch", (t) => {
  const f = setup(t);
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split("\n"), [
    "SETTING delete_branch_on_merge turned-on",
    `MERGED #17 head=${head} method=merge risk=medium`,
    `BRANCH #17 deleting branch=feat%2F14-tidy sha=${head}`,
    "BRANCH #17 deleted branch=feat%2F14-tidy",
  ]);
  assert.deepEqual(patches(f)[0].slice(1), [
    "repos/fixture/repo",
    "--method",
    "PATCH",
    "-F",
    "delete_branch_on_merge=true",
  ]);
  const order = f.recorded().map((a) => a.join(" "));
  const patchAt = order.findIndex((a) => a.includes("--method PATCH"));
  const mergeAt = order.findIndex((a) => a.includes("/merge "));
  assert.ok(patchAt >= 0 && patchAt < mergeAt, "the setting goes on first");
  // A leased push: GitHub deletes the ref only if it is still the merged head.
  assert.deepEqual(deletes(f)[0].slice(-4), [
    "--porcelain",
    `--force-with-lease=refs/heads/feat/14-tidy:${head}`,
    "https://github.com/fixture/repo.git",
    ":refs/heads/feat/14-tidy",
  ]);
  assert.equal(calls(f, /--method DELETE/u).length, 0);
  assert.match(
    calls(f, /associatedPullRequests/u)[0].join(" "),
    /qualifiedName:"refs\/heads\/feat\/14-tidy"\) \{ associatedPullRequests\(states:OPEN\)/u,
  );
  assert.deepEqual(
    calls(f, /\/pulls\?/u).map((a) => a[1]),
    ["repos/fixture/repo/pulls?state=open&base=feat%2F14-tidy&per_page=100"],
  );
});

test("leaves a setting already on alone", (t) => {
  const f = setup(t, { on: true });
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^SETTING delete_branch_on_merge on$/mu);
  assert.equal(patches(f).length, 0);
});

test("warns and still merges when the account cannot turn the setting on", (t) => {
  const f = setup(t);
  f.data.patch = { exit: 1, stderr: "gh: Must have admin rights (HTTP 403)\n" };
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(
    result.stdout,
    /^WARN setting=delete_branch_on_merge reason=cannot-enable$/mu,
  );
  assert.match(result.stdout, /^MERGED #17 /mu);
  assert.match(result.stdout, /^BRANCH #17 deleted /mu);
});

test("a branch GitHub already deleted is reported gone, not deleted again", (t) => {
  const f = setup(t, { on: true });
  f.data.branch = missing;
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^BRANCH #17 gone branch=feat%2F14-tidy$/mu);
  assert.equal(deletes(f).length, 0);
});

for (const [name, change, reason] of [
  [
    "a fork's branch",
    (f) => {
      f.data.pull.body.head.repo = { full_name: "someone/repo" };
    },
    "fork",
  ],
  [
    "a branch whose fork was deleted",
    (f) => {
      f.data.pull.body.head.repo = null;
    },
    "fork",
  ],
  [
    "the default branch",
    (f) => {
      f.data.pull.body.base.repo.default_branch = branch;
    },
    "default",
  ],
  [
    "a protected branch",
    (f) => {
      f.data.branch.body.protected = true;
    },
    "protected",
  ],
  [
    "a branch moved since the merge",
    (f) => {
      f.data.branch.body.commit.sha = "b".repeat(40);
    },
    "moved",
  ],
  [
    "a branch another open PR uses as its base",
    (f) => {
      f.data.basePulls.body = [{ number: 18 }];
    },
    "in-use",
  ],
  [
    "a branch an open PR in any repository uses as its head",
    (f) => {
      f.data.headUse.body.data.repository.ref.associatedPullRequests.totalCount = 1;
    },
    "in-use",
  ],
  [
    "a branch whose other PRs can't be read",
    (f) => {
      f.data.basePulls = { exit: 1, stderr: "gh: Server Error (HTTP 502)\n" };
    },
    "unreadable",
  ],
  [
    "a pull request that can't be read",
    (f) => {
      f.data.pull = { exit: 1, stderr: "gh: Server Error (HTTP 502)\n" };
    },
    "unreadable",
  ],
  [
    "a pull request GitHub doesn't show as merged",
    (f) => {
      f.data.pull.body.merged = false;
    },
    "not-merged",
  ],
]) {
  test(`keeps ${name}`, (t) => {
    const f = setup(t, { on: true });
    change(f);
    const result = f.run();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^MERGED #17 /mu);
    assert.match(
      result.stdout,
      new RegExp(`^BRANCH #17 kept reason=${reason}$`, "mu"),
    );
    assert.equal(deletes(f).length, 0);
  });
}

test("a failed delete of a branch still there is reported, and the merge still succeeds", (t) => {
  const f = setup(t, { on: true });
  f.data.push = { exit: 1, stderr: "remote: error\n" };
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^BRANCH #17 deleting branch=/mu);
  assert.match(result.stdout, /^BRANCH #17 failed branch=feat%2F14-tidy$/mu);
});

test("a delete that loses the race to GitHub's own is reported gone", (t) => {
  const f = setup(t, { on: true });
  f.data.push = { exit: 1, stderr: "! [rejected] (stale info)\n" };
  f.data.branchAfter = missing;
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^BRANCH #17 gone branch=feat%2F14-tidy$/mu);
});

test("a push after the branch read is kept by the lease and reported moved", (t) => {
  const f = setup(t, { on: true });
  f.data.push = { exit: 1, stderr: "! [rejected] (stale info)\n" };
  f.data.branchAfter = {
    body: { name: branch, protected: false, commit: { sha: "b".repeat(40) } },
  };
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^BRANCH #17 deleting branch=feat%2F14-tidy sha=a{40}$/mu);
  assert.match(result.stdout, /^BRANCH #17 kept reason=moved$/mu);
});

test("a ref whose open PRs can't be counted is kept", (t) => {
  const f = setup(t, { on: true });
  f.data.headUse = { body: { data: { repository: { ref: null } } } };
  const result = f.run();
  assert.match(result.stdout, /^BRANCH #17 kept reason=unreadable$/mu);
  assert.equal(deletes(f).length, 0);
});

test("a temp folder that can't be made fails the delete, never the merge", (t) => {
  const f = setup(t, { on: true });
  f.env.TMPDIR = "/nonexistent/cf-branch-cleanup";
  const result = f.run();
  assert.equal(result.status, 0, result.stdout);
  assert.match(result.stdout, /^MERGED #17 /mu);
  assert.match(result.stdout, /^BRANCH #17 failed branch=feat%2F14-tidy$/mu);
  assert.doesNotMatch(result.stdout, /WAIT/u);
  assert.equal(deletes(f).length, 0);
});

test("a queued pull request gets the setting check and no delete", (t) => {
  const f = setup(t, { queue: true });
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split("\n"), [
    "SETTING delete_branch_on_merge turned-on",
    `ENQUEUED #17 head=${head}`,
  ]);
  assert.equal(calls(f, /repo\/branches\/|\/pulls\/17$/u).length, 0);
});

test("a pass that waits changes no setting and deletes nothing", (t) => {
  const f = setup(t);
  f.data.sol.body = [[]];
  const result = f.run();
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^WAIT gate=sol reason=missing$/mu);
  assert.equal(patches(f).length, 0);
  assert.equal(deletes(f).length, 0);
});

test("the setup check runs on its own", (t) => {
  const f = setup(t);
  f.run(); // writes the fake responses
  const result = spawnSync(
    process.execPath,
    [
      fileURLToPath(new URL("../branch-cleanup.mjs", import.meta.url)),
      "--repo",
      "fixture/repo",
    ],
    { env: f.env, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    result.stdout.trim(),
    "SETTING delete_branch_on_merge turned-on",
  );
  const bad = spawnSync(
    process.execPath,
    [fileURLToPath(new URL("../branch-cleanup.mjs", import.meta.url))],
    { env: f.env, encoding: "utf8" },
  );
  assert.equal(bad.status, 2);
  assert.match(bad.stdout, /usage: --repo OWNER\/REPO/u);
});
