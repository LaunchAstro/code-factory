// SPDX-License-Identifier: AGPL-3.0-only
// batch-land.mjs (#286, #272): one full run tests up to 3 ready pull requests
// merged together, each merge is bound to the tree that run tested, and an
// identical rebase carries Sol's approval only after a checked range-diff.
// Real git in scratch repositories; fake gh, trust gate and merge script.
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { REPO, batchId, setup, solComment } from "./batch-land-fixture.mjs";

const PASS = ["--", process.execPath, "-e", "process.exit(0)"];
const FAIL = ["--", process.execPath, "-e", "process.exit(1)"];

// Three approved members touching one file each, so they merge clean together.
function three(t) {
  const f = setup(t);
  const heads = [11, 12, 13].map((n, i) => {
    const sha = f.commit(f.base, `${"abc"[i]}.txt`, `${n} changed\n`);
    f.pr(n, sha);
    f.approve(n, sha);
    return sha;
  });
  return { f, heads };
}
const check = (f, prs, cmd = PASS) =>
  f.run(
    "check",
    "--repo",
    REPO,
    ...prs.flatMap((n) => ["--pr", String(n)]),
    ...cmd,
  );
function green(f, prs) {
  const r = check(f, prs);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return batchId(r.stdout);
}
const land = (f, id) => f.run("land", id, "--repo", REPO);
function refused(r, gate, reason) {
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(
    r.stdout,
    new RegExp(`^REFUSED gate=${gate} reason=${reason}`, "mu"),
  );
}

test("check: one full run of three members merged in order writes a green record and posts nothing", (t) => {
  const { f, heads } = three(t);
  const r = check(f, [11, 12, 13]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const id = batchId(r.stdout);
  assert.match(
    r.stdout,
    new RegExp(
      `^BATCH-GREEN ${id} head=[0-9a-f]{40} tree=[0-9a-f]{40} prs=#11,#12,#13`,
      "mu",
    ),
  );
  const file = join(
    f.git(f.clone, "rev-parse", "--path-format=absolute", "--git-common-dir"),
    "code-factory-batch",
    `${id}.json`,
  );
  const record = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(record.green, true);
  assert.deepEqual(
    record.members.map((m) => m.green),
    [true, true, true],
  );
  assert.equal(record.base.sha, f.base);
  assert.deepEqual(
    record.members.map((m) => [m.pr, m.head]),
    [
      [11, heads[0]],
      [12, heads[1]],
      [13, heads[2]],
    ],
  );
  assert.equal(record.members.at(-1).tree, record.tree);
  assert.equal(f.posts().length, 0);
  assert.equal(f.enqueues().length, 0);
});

test("check: a member that conflicts with an earlier one is refused, naming it and the file", (t) => {
  const f = setup(t);
  f.pr(11, f.commit(f.base, "shared.txt", "one\n"));
  f.pr(12, f.commit(f.base, "shared.txt", "two\n"));
  const r = check(f, [11, 12]);
  refused(r, "conflict", "%2312%20shared.txt");
});

test("check: a red full run is BATCH-RED, and so is a run that changes a tracked file", (t) => {
  const { f } = three(t);
  const red = check(f, [11], FAIL);
  assert.equal(red.status, 1, red.stdout + red.stderr);
  assert.match(red.stdout, /^BATCH-RED \S+ reason=prefix-1-failed/mu);
  const rewrote = check(
    f,
    [11],
    [
      "--",
      process.execPath,
      "-e",
      "require('fs').writeFileSync('a.txt','rewritten')",
    ],
  );
  assert.equal(rewrote.status, 1);
  assert.match(rewrote.stdout, /^BATCH-RED \S+ reason=prefix-1-tree-changed/mu);
  // Neither record lands.
  refused(land(f, batchId(red.stdout)), "prefix", "red%20%2311");
});

test("check: refuses a merge-queue repository, a draft, a fork, another base, a closed PR, a duplicate and four members", (t) => {
  const { f } = three(t);
  f.set((d) => (d.queue = true));
  refused(check(f, [11]), "queue", "has-merge-queue");
  f.set((d) => (d.queue = false));
  for (const [extra, reason] of [
    [{ draft: true }, "draft"],
    [{ fork: true }, "fork"],
    [{ base: "release" }, "not-default-base"],
    [{ state: "closed" }, "closed"],
  ]) {
    f.set((d) => Object.assign(d.prs[11], extra));
    refused(check(f, [11]), "pr", reason);
    f.set((d) => (d.prs[11] = {}));
  }
  refused(check(f, [11, 11]), "input", "duplicate");
  f.pr(14, f.commit(f.base, "d.txt", "d\n"));
  refused(check(f, [11, 12, 13, 14]), "input", "usage");
});

test("check: a fetched head that is not the head GitHub reports is refused", (t) => {
  const { f } = three(t);
  // GitHub's answer moves on after the fetch: the second read differs.
  const other = f.commit(
    f.base,
    "a.txt",
    "other\n",
    "other",
    "refs/scratch/other",
  );
  f.set((d) => Object.assign(d.prs[11], { moveAfter: 1, moveTo: other }));
  refused(check(f, [11]), "head", "moved");
});

test("land: three members merge in order, each through the merge script at the batch's main", (t) => {
  const { f, heads } = three(t);
  const id = green(f, [11, 12, 13]);
  const r = land(f, id);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const enq = f.enqueues();
  assert.equal(enq.length, 3);
  enq.forEach((c, i) => {
    assert.equal(c.args[c.args.indexOf("--pr") + 1], String(11 + i));
    assert.equal(c.args[c.args.indexOf("--head") + 1], heads[i]);
  });
  // The first merge is bound to the batch's base; each later one to the merge before it.
  assert.equal(enq[0].args[enq[0].args.indexOf("--base") + 1], f.base);
  const record = JSON.parse(
    readFileSync(
      join(
        f.git(
          f.clone,
          "rev-parse",
          "--path-format=absolute",
          "--git-common-dir",
        ),
        "code-factory-batch",
        `${id}.json`,
      ),
      "utf8",
    ),
  );
  assert.equal(f.tree("refs/heads/main"), record.tree);
  assert.match(
    r.stdout,
    new RegExp(`^BATCH-LANDED ${id} tree=${record.tree}$`, "mu"),
  );
  // Landing again is a no-op that checks main is still the batch's tree.
  const again = land(f, id);
  assert.equal(again.status, 0, again.stdout);
  assert.equal(f.enqueues().length, 0);
});

test("land: main moved outside the batch refuses before any merge", (t) => {
  const { f } = three(t);
  const id = green(f, [11, 12]);
  f.pushMain("c.txt", "outside\n");
  refused(land(f, id), "main", "moved");
  assert.equal(f.enqueues().length, 0);
});

test("land: a merge that lands main on a tree the batch did not test is an alarm, and nothing more lands", (t) => {
  const { f } = three(t);
  const id = green(f, [11, 12]);
  f.set((d) => (d.sneak = true));
  const r = land(f, id);
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stdout, /^BATCH-ALARM \S+ #11 /mu);
  assert.equal(f.enqueues().length, 1);
  // The alarm stays on the record: every later call refuses until a person looks.
  refused(land(f, id), "record", "alarm");
});

test("land: a merge script that waits stops the batch with its line", (t) => {
  const { f } = three(t);
  const id = green(f, [11]);
  f.set((d) => (d.enqueueRefuses = true));
  const r = land(f, id);
  refused(r, "enqueue", "gate%3Dsol");
  assert.match(r.stdout, /^WAIT gate=sol reason=missing$/mu);
});

test("land: a member merged out of order, an unknown or malformed record, and a held lock refuse", (t) => {
  const { f } = three(t);
  const id = green(f, [11, 12]);
  f.set((d) => (d.prs[12].merged = true));
  refused(land(f, id), "order", "merged-out-of-order");
  f.set((d) => (d.prs[12].merged = false));
  refused(land(f, "20261209T000000Z-ffff"), "record", "missing");
  refused(land(f, "../../x"), "input", "usage");
  const dir = join(
    f.git(f.clone, "rev-parse", "--path-format=absolute", "--git-common-dir"),
    "code-factory-batch",
  );
  mkdirSync(join(dir, `${id}.lock`));
  refused(land(f, id), "lock", "held");
  // A record edited by hand to another member is refused as malformed, not landed.
  const bad = `${id.slice(0, -4)}eeee`;
  writeFileSync(
    join(dir, `${bad}.json`),
    JSON.stringify({ green: true, repo: REPO, members: [] }),
  );
  refused(land(f, bad), "record", "malformed");
});

// The carry (#272). Member 11 was approved on an older main; main gained an
// unrelated commit before the batch ran, and the lane then rebased or merged
// main, so the head on the PR is not the head Sol approved.
function staged(t, make) {
  const f = setup(t);
  const a = f.pr(11, f.commit(f.base, "a.txt", "11 changed\n", "change a.txt"));
  f.approve(11, a);
  const m = f.pushMain("c.txt", "main moved\n");
  const id = green(f, [11]);
  const h = make(f, { a, m });
  f.pr(11, h);
  return { f, a, m, h, id };
}
const rebased = (f, { m }) =>
  f.commit(m, "a.txt", "11 changed\n", "change a.txt");
const mergedMain = (f, { a, m }, edit = null) => {
  f.git(f.work, "checkout", "-q", "--detach", a);
  f.git(f.work, "merge", "-q", "--no-ff", "--no-commit", m);
  if (edit) {
    writeFileSync(join(f.work, "b.txt"), edit);
    f.git(f.work, "add", "b.txt");
  }
  f.git(f.work, "commit", "-q", "--no-edit");
  return f.git(f.work, "rev-parse", "HEAD");
};

test("carry: an identical rebase onto main carries Sol's approval, recorded, then merges", (t) => {
  const { f, a, m, h, id } = staged(t, rebased);
  const r = land(f, id);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(
    r.stdout,
    new RegExp(`^CARRIED #11 head=${h} from=${a} range-diff=1/1$`, "mu"),
  );
  const [comment, status] = f.posts();
  assert.match(comment.args[1], /issues\/11\/comments$/u);
  const body = comment.input.body;
  for (const line of [
    `Head: ${h}`,
    `Approved head: ${a}`,
    "Range-diff: 1/1 identical",
    `Batch: ${id}`,
    `Main: ${m}`,
  ])
    assert.ok(body.split("\n").includes(line), line);
  assert.equal(status.args[1], `repos/${REPO}/statuses/${h}`);
  const desc = status.args.find((x) => x.startsWith("description="));
  assert.match(
    desc,
    new RegExp(
      `^description=carried from ${a.slice(0, 7)}, record sha256 [0-9a-f]{64}$`,
      "u",
    ),
  );
  assert.ok(
    status.args.includes("context=Sol verdict") &&
      status.args.includes("state=success"),
  );
  const [enq] = f.enqueues();
  assert.equal(enq.args[enq.args.indexOf("--head") + 1], h);
  assert.match(r.stdout, /^BATCH-LANDED /mu);
});

test("carry: a merge of main into the approved head carries", (t) => {
  const { f, a, h, id } = staged(t, (f, x) => mergedMain(f, x));
  const r = land(f, id);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(
    r.stdout,
    new RegExp(`^CARRIED #11 head=${h} from=${a} range-diff=1/1$`, "mu"),
  );
});

for (const [name, make] of [
  [
    "a changed patch",
    (f, { m }) =>
      f.commit(m, "a.txt", "11 changed, and more\n", "change a.txt"),
  ],
  [
    "an extra commit",
    (f, x) => f.commit(rebased(f, x), "b.txt", "extra\n", "extra"),
  ],
  [
    "a dropped patch",
    (f, { m }) => {
      f.git(f.work, "checkout", "-q", "--detach", m);
      f.git(f.work, "commit", "-q", "--allow-empty", "-m", "change a.txt");
      return f.git(f.work, "rev-parse", "HEAD");
    },
  ],
  [
    "a changed message",
    (f, { m }) =>
      f.commit(m, "a.txt", "11 changed\n", "change a.txt, reworded"),
  ],
])
  test(`carry: ${name} is not identical and posts nothing`, (t) => {
    const { f, id } = staged(t, make);
    refused(land(f, id), "carry", "range-diff");
    assert.equal(f.posts().length, 0);
    assert.equal(f.enqueues().length, 0);
  });

test("carry: a merge of main with a hand-edited resolution is not on the tested tree", (t) => {
  const { f, id } = staged(t, (f, x) => mergedMain(f, x, "slipped in\n"));
  refused(land(f, id), "tree", "not-tested");
  assert.equal(f.posts().length, 0);
});

// Forged approvals: none of these is Sol's own approval of the head carried from.
for (const [name, forge, reason] of [
  [
    "a refusal beside the approval",
    (f, a) => f.approve(11, a, { comment: false, state: "failure" }),
    "sol-refused",
  ],
  [
    "a status with no Sol comment",
    (f) => f.set((d) => (d.comments[11] = [])),
    "sol-comment-missing",
  ],
  [
    "a Sol footer inside a code block",
    (f, a) =>
      f.set(
        (d) =>
          (d.comments[11][0].body = solComment(a, "approve", { fenced: true })),
      ),
    "sol-comment-missing",
  ],
  [
    "a Sol comment for another head",
    (f, a) =>
      f.set(
        (d) =>
          (d.comments[11][0].body = d.comments[11][0].body.replace(
            a,
            "f".repeat(40),
          )),
      ),
    "sol-comment-missing",
  ],
  [
    "a carried status as the only approval",
    (f, a) =>
      f.set((d) => {
        d.comments[11] = [];
        d.statuses[a] = [
          {
            id: 7,
            context: "Sol verdict",
            state: "success",
            description: `carried from ${"1".repeat(7)}, record sha256 ${"0".repeat(64)}`,
          },
        ];
      }),
    "sol-comment-missing",
  ],
])
  test(`forged: ${name} carries nothing`, (t) => {
    const { f, a, id } = staged(t, rebased);
    forge(f, a);
    refused(land(f, id), "carry", reason);
    assert.equal(f.posts().length, 0);
    assert.equal(f.enqueues().length, 0);
  });

test("forged: a hand-posted success on a non-identical head carries nothing", (t) => {
  const { f, a, h, id } = staged(t, (f, { m }) =>
    f.commit(m, "a.txt", "11 changed, and more\n", "change a.txt"),
  );
  f.set(
    (d) =>
      (d.statuses[h] = [
        {
          id: 5,
          context: "Sol verdict",
          state: "success",
          description: `carried from ${a.slice(0, 7)}, record sha256 ${"0".repeat(64)}`,
        },
      ]),
  );
  refused(land(f, id), "carry", "range-diff");
  assert.equal(f.posts().length, 0);
  assert.equal(f.enqueues().length, 0);
});

test("forged: a head Sol refused is never carried to", (t) => {
  const { f, h, id } = staged(t, rebased);
  f.set(
    (d) =>
      (d.statuses[h] = [{ id: 6, context: "sol VERDICT", state: "failure" }]),
  );
  refused(land(f, id), "carry", "head-refused");
  assert.equal(f.posts().length, 0);
});

test("stale: the PR head moving while the carry is checked posts nothing", (t) => {
  const { f, id } = staged(t, rebased);
  const later = f.commit(
    f.base,
    "a.txt",
    "later\n",
    "later",
    "refs/scratch/later",
  );
  f.set((d) =>
    Object.assign(d.prs[11], { moveAfter: 1, moveTo: later, reads: 0 }),
  );
  refused(land(f, id), "head", "moved");
  assert.equal(f.posts().length, 0);
});

test("stale: main moving while the carry is checked posts nothing", (t) => {
  const { f, id } = staged(t, rebased);
  f.set((d) => Object.assign(d, { moveMainAfter: 1, mainReads: 0 }));
  refused(land(f, id), "main", "moved");
  assert.equal(f.posts().length, 0);
});

test("record files live under the clone's git dir, readable by the owner only", (t) => {
  const { f } = three(t);
  const id = green(f, [11]);
  const file = join(
    f.git(f.clone, "rev-parse", "--path-format=absolute", "--git-common-dir"),
    "code-factory-batch",
    `${id}.json`,
  );
  assert.ok(existsSync(file));
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

// Sol's design check (D286-1..8): each prefix tested, sensitive pieces never
// carried, uncertain merges reconciled, the method, the source evidence, the
// identity of commits, base branch and repository.
const onlyWith = (file, text) => [
  "--",
  process.execPath,
  "-e",
  `process.exit(require('fs').readFileSync(${JSON.stringify(file)},'utf8').includes(${JSON.stringify(text)}) ? 1 : 0)`,
];

test("every prefix is run; a red prefix lands nothing from it on", (t) => {
  const { f } = three(t);
  // M+A passes; M+A+B fails (b.txt carries #12's change).
  const r = check(f, [11, 12], onlyWith("b.txt", "12 changed"));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const id = batchId(r.stdout);
  assert.match(r.stdout, /^BATCH-RED \S+ reason=prefix-2-failed /mu);
  assert.deepEqual(
    f.record(id).members.map((m) => m.green),
    [true, false],
  );
  const l = land(f, id);
  refused(l, "prefix", "red%20%2312");
  assert.equal(
    f.enqueues().length,
    1,
    "member 11's prefix was green, so it landed",
  );
  assert.match(l.stdout, /^LANDED #11 /mu);
});

test("a red first prefix lands nothing even when the whole batch is green", (t) => {
  const { f } = three(t);
  // M+A fails; M+A+B passes.
  const cmd = [
    "--",
    process.execPath,
    "-e",
    "const r=(f)=>require('fs').readFileSync(f,'utf8');process.exit(r('a.txt').includes('11')&&!r('b.txt').includes('12')?1:0)",
  ];
  const r = check(f, [11, 12], cmd);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /^BATCH-RED \S+ reason=prefix-1-failed /mu);
  refused(land(f, batchId(r.stdout)), "prefix", "red%20%2311");
  assert.equal(f.enqueues().length, 0);
});

for (const [name, extra] of [
  ["a sensitive label", { labels: ["Sensitive"] }],
  ["a high-risk label", { labels: ["high-risk"] }],
  [
    "a Risk: high line",
    { body: "**Why:** a reason.\n**Risk:** high, it touches sign-in." },
  ],
])
  test(`${name} is never carried`, (t) => {
    const { f, id } = staged(t, rebased);
    f.set((d) => Object.assign(d.prs[11], extra));
    refused(land(f, id), "carry", "sensitive");
    assert.equal(f.posts().length, 0);
  });

test("a merge whose answer was lost is reconciled from GitHub and the batch carries on", (t) => {
  const { f } = three(t);
  const id = green(f, [11, 12]);
  f.set((d) => (d.lostResponse = true));
  const r = land(f, id);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^LANDED #11 /mu);
  assert.match(r.stdout, /^BATCH-LANDED /mu);
  assert.equal(f.enqueues().length, 2, "never a second merge for one attempt");
});

test("a lost answer on a merge that landed on a moved main is an alarm that sticks", (t) => {
  const { f } = three(t);
  const id = green(f, [11, 12]);
  f.set((d) => Object.assign(d, { lostResponse: true, sneak: true }));
  const r = land(f, id);
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stdout, /^BATCH-ALARM \S+ #11 /mu);
  refused(land(f, id), "record", "alarm");
  assert.equal(f.enqueues().length, 0);
});

test("an attempt a stopped land left behind is reconciled before anything else", (t) => {
  const { f, heads } = three(t);
  const id = green(f, [11]);
  const main = f.main();
  f.record(id, (r) => ({ ...r, attempt: { pr: 11, head: heads[0], main } }));
  assert.equal(
    f.enqueue("--repo", REPO, "--pr", "11", "--head", heads[0], "--base", main)
      .status,
    0,
  );
  const r = land(f, id);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^LANDED #11 /mu);
  assert.match(r.stdout, /^BATCH-LANDED /mu);
  assert.equal(f.enqueues().length, 0);
  assert.equal(f.record(id).attempt, undefined);
});

test("an attempt whose merge never happened is cleared and the member lands", (t) => {
  const { f, heads } = three(t);
  const id = green(f, [11]);
  f.record(id, (r) => ({
    ...r,
    attempt: { pr: 11, head: heads[0], main: f.main() },
  }));
  const r = land(f, id);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(f.enqueues().length, 1);
});

test("a repository that allows neither merge commits nor squash is refused before any merge", (t) => {
  const { f } = three(t);
  const id = green(f, [11]);
  f.set(
    (d) => (d.repo = { allow_merge_commit: false, allow_squash_merge: false }),
  );
  refused(land(f, id), "method", "rebase-only");
  assert.equal(f.enqueues().length, 0);
});

test("a newer pending Sol run on the approved head carries nothing", (t) => {
  const { f, a, id } = staged(t, rebased);
  f.set((d) =>
    d.statuses[a].push({ id: 999, context: "Sol verdict", state: "pending" }),
  );
  refused(land(f, id), "carry", "sol-not-approved");
});

test("a newer Sol refusal comment over an older approval carries nothing", (t) => {
  const { f, a, id } = staged(t, rebased);
  f.set((d) =>
    d.comments[11].push({
      id: "IC_new",
      url: `https://github.com/${REPO}/pull/11#issuecomment-799`,
      login: "fixture-user",
      body: solComment(a, "changes requested"),
    }),
  );
  refused(land(f, id), "carry", "sol-comment-refused");
  assert.equal(f.posts().length, 0);
});

test("a Sol refusal of the new head landing while the comment posts stops the status", (t) => {
  const { f, h, id } = staged(t, rebased);
  f.set(
    (d) =>
      (d.onComment = {
        sha: h,
        status: { id: 998, context: "Sol verdict", state: "failure" },
      }),
  );
  refused(land(f, id), "carry", "head-refused");
  assert.equal(f.posts().length, 1, "the comment, never the status");
  assert.equal(f.enqueues().length, 0);
});

test("the source comment edited while the carry posts stops the status", (t) => {
  const { f, id } = staged(t, rebased);
  f.set((d) => (d.onComment = { edit: "\n" }));
  refused(land(f, id), "carry", "sol-changed");
  assert.equal(f.posts().length, 1);
});

test("the same commits in another order are not identical", (t) => {
  const f = setup(t);
  const one = f.commit(f.base, "a.txt", "11 changed\n", "one");
  const a = f.pr(11, f.commit(one, "b.txt", "11 too\n", "two"));
  f.approve(11, a);
  const m = f.pushMain("c.txt", "main moved\n");
  const id = green(f, [11]);
  const swapped = f.commit(
    f.commit(m, "b.txt", "11 too\n", "two"),
    "a.txt",
    "11 changed\n",
    "one",
  );
  f.pr(11, swapped);
  refused(land(f, id), "carry", "range-diff");
  assert.equal(f.posts().length, 0);
});

test("a PR retargeted, a merge queue switched on and another --repo are refused", (t) => {
  const { f } = three(t);
  const id = green(f, [11]);
  refused(f.run("land", id, "--repo", "other/repo"), "record", "other-repo");
  f.set((d) => (d.queue = true));
  refused(land(f, id), "queue", "has-merge-queue");
  f.set((d) => (d.queue = false));
  f.set((d) => (d.prs[11].base = "release"));
  refused(land(f, id), "pr", "not-default-base");
  assert.equal(f.enqueues().length, 0);
});

test("an approve line above a refusing footer is not an approval", (t) => {
  const { f, a, id } = staged(t, rebased);
  f.set((d) =>
    d.comments[11].push({
      id: "IC_mixed",
      url: `https://github.com/${REPO}/pull/11#issuecomment-798`,
      login: "fixture-user",
      body: `Verdict: approve\n\n${solComment(a, "changes requested")}`,
    }),
  );
  refused(land(f, id), "carry", "sol-comment-refused");
  assert.equal(f.posts().length, 0);
});

test("an alarm found while reconciling a stopped run's attempt stops the batch", (t) => {
  const { f, heads } = three(t);
  const id = green(f, [11, 12]);
  const main = f.main();
  f.record(id, (r) => ({ ...r, attempt: { pr: 11, head: heads[0], main } }));
  // The stopped run's merge landed on main with a file from outside the batch.
  f.set((d) => (d.sneak = true));
  assert.equal(
    f.enqueue("--repo", REPO, "--pr", "11", "--head", heads[0], "--base", main)
      .status,
    0,
  );
  // Main is then put back to prefix 1's tree, with no full run.
  f.git(f.work, "fetch", "-q", "origin", "main");
  f.git(f.work, "checkout", "-q", "--detach", "FETCH_HEAD");
  f.git(f.work, "rm", "-q", "sneak.txt");
  f.git(f.work, "commit", "-q", "-m", "put back");
  f.git(f.work, "push", "-q", "origin", "HEAD:refs/heads/main");
  const r = land(f, id);
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stdout, /^BATCH-ALARM \S+ #11 /mu);
  assert.doesNotMatch(r.stdout, /BATCH-LANDED|LANDING #12/u);
  assert.equal(f.enqueues().length, 0);
});

test("a PR labelled sensitive while the carry's comment posts gets no status", (t) => {
  const { f, id } = staged(t, rebased);
  f.set((d) => (d.onComment = { label: "Sensitive" }));
  refused(land(f, id), "carry", "sensitive");
  assert.equal(f.posts().length, 1, "the comment, never the status");
  assert.equal(f.enqueues().length, 0);
});
