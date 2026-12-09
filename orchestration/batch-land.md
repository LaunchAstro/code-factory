# Batch landing and the carried approval

`batch-land.mjs` lands up to 3 ready pull requests from one batch on a
repository with no merge queue, and binds each merge to the tree the batch's
full run tested
(private ticket #286). It
is also the only tool that carries Sol's approval across an identical rebase
(private ticket #272;
[METHOD](../docs/METHOD.md#building-on-main), item 6). Merges still go through
[`enqueue.mjs`](enqueue.md), with every gate it has.

**Not adopted yet.** A project takes it up only after a throwaway run on a
scratch repository proves it. Until then, private repositories land batches of
one, and GitHub's "require branches to be up to date" setting stays as it is:
turning it off still waits for the `LAND-SHADOW` evidence the variant pages
name.

Run both commands from a clone whose `origin` is the repository. Every value
it fetches from `origin` must equal what GitHub's API answers, so a clone
pointed elsewhere is refused.

## Check: one batch, every prefix run

```sh
node orchestration/batch-land.mjs check --repo OWNER/REPO --pr 17 --pr 18 --pr 19 -- <full-run command...>
```

The pull requests are taken in the order given (the landing order), 1 to 3 of
them. It refuses (`REFUSED gate=... reason=...`) a repository with a merge
queue (the queue tests the combined head itself), and a pull request that is
closed, a draft, from a fork, or based on anything but the default branch.

It fetches the default branch and each `pull/<n>/head`, and refuses when a
fetched head is not the head GitHub reports. On main `M` it merges each head
with `git merge --no-ff` (no hooks, no signing), refusing on a conflict with
the pull request and files (`gate=conflict`). Then it runs the full-run
command once on every prefix, side by side, each in its own worktree: `M+A`,
`M+A+B`, `M+A+B+C` ([production.md](../docs/variants/production.md),
change 3). A prefix is green only when its command exits 0 and leaves HEAD
on that commit with no tracked file or index change.

It writes the record `<git dir>/code-factory-batch/<id>.json` (mode 600):
the repository, its default branch, main's sha and tree, and each member's
pull request, head, prefix tree and whether that prefix ran green. Logs are
`<id>.<prefix>.log` beside it. Nothing is posted to GitHub.

- `BATCH-GREEN <id> head=... tree=... prs=#17,#18,#19 logs=...`, exit 0.
- `BATCH-RED <id> reason=prefix-<k>-failed|prefix-<k>-tree-changed ...`,
  exit 1. Members before prefix `k` can still land.

## Land: each merge onto the batch's tree so far

```sh
node orchestration/batch-land.mjs land <id> --repo OWNER/REPO
```

It lands the members in order, one merge at a time, until the batch is landed
or something refuses. For each member:

1. **The repository.** `--repo` is the record's; the default branch is the
   record's; there is still no merge queue; the repository allows a merge
   commit or a squash (a member must land as one commit on main).
2. **Main is the batch's tree so far.** Main's tree is the record's base tree
   for the first member, else the previous member's prefix tree; otherwise
   `gate=main reason=moved`: something landed outside the batch, and nothing
   more lands from it. Members merged out of order refuse (`gate=order`).
3. **The prefix ran green** (`gate=prefix reason=red #n` otherwise), and the
   pull request is still open and based on the default branch.
4. **The head.** The pull request's head is the recorded head, or an
   identical carry of it (below). Either way, `git merge-tree` of the head
   onto main must be clean and give the member's tested tree
   (`gate=tree reason=not-tested`).
5. **The merge.** It writes the attempt into the record, then runs the kit's
   `enqueue.mjs --repo --pr --head <head> --base <main>`. `--base` makes the
   merge script wait (`gate=base reason=moved`) when main is no longer the
   sha the batch assumed.
6. **Reconcile.** Whatever the merge script answered, it reads GitHub: the
   pull request merged means its merge commit must be on main, with the
   assumed main as its first parent and the member's tree (`LANDED #n`);
   not merged with main unchanged clears the attempt and refuses with the
   merge script's line (`gate=enqueue`). Anything else, or a read that
   fails, is `BATCH-ALARM <id> #n ...` (exit 3): main may hold a tree the
   batch did not test. The alarm stays in the record, and every later `land`
   of it refuses `gate=record reason=alarm`: run the full set on main before
   anything else lands. A `land` that finds an attempt a stopped run left
   reconciles it first, and never sends a second merge for it.

The last member prints `BATCH-LANDED <id> tree=...`. A lock beside the record
refuses a second `land` of the same batch at once (`gate=lock`).

**What it can't see.** `--base` is read just before the merge, and GitHub's
merge binds the head's sha, not main's. A merge that lands between that read
and GitHub's is not refused; step 6 finds it and alarms. Batches started from
other clones or machines are other mergers like any other.

## The carry

When the pull request's head `H` is not the head `A` the batch recorded, the
member lands only as an identical carry of `A`, and only then does the tool
post a `Sol verdict` success on `H`. Nobody posts one by hand. All of these
must hold, or it refuses `gate=carry` and posts nothing:

- **Not sensitive.** No label read as sensitive or high risk, and no
  `**Risk:** high` line in the rendered description (`reason=sensitive`). Those
  pieces take Sol's narrow check, as before.
- **Sol approved `A` itself.** `A`'s `Sol verdict` statuses read as
  `enqueue.mjs` reads them: the newest is a success and none, on any page in
  any case, is a failure or error (`sol-refused`, `sol-not-approved`). And
  Sol's newest verdict comment for `A`, read through the
  [trust gate](trust-gate/README.md) and judged by GitHub's render as
  [director-read.mjs](enqueue.md#a-director-read-pass) judges it, says
  `Verdict: approve` (`sol-comment-missing`, `sol-comment-refused`). A status
  alone, a carried one included, is never a source, and neither is a
  director-read pass. A second rebase carries from `A` again, never from an
  earlier carry.
- **Identical.** `git range-diff <base(A)>..A <base(H)>..H` pairs every
  non-merge commit, in order, as identical (`i: x = i: y` for each `i`), with
  the same count on both sides and at least one; each side has one merge base
  with main. Anything else refuses (`range-diff`), test lists and counts
  included: those take Sol's narrow check. Merges inside `H` are outside
  range-diff; step 4's tree check holds them, so a hand-edited resolution
  never carries.
- **Fresh.** Before the comment and again after it, just before the status:
  the pull request's head is still `H`, main hasn't moved, `A`'s statuses and
  Sol's comment are unchanged (`sol-changed`), and `H` has no Sol refusal
  (`head-refused`).

It posts a comment `Carried Sol approval <H7>` ending in a record (`Head`,
`Tree`, `Approved head`, `Sol comment`, `Range-diff`, `Batch`, `Main`), then the
status with that comment as its target and `carried from <A7>, record sha256
<digest of the comment>` as its description, and prints `CARRIED #n head=...
from=... range-diff=n/n`. If `H` already carries a success, nothing is posted,
after the same checks. The digest is an audit reference: anyone with write
access can still set a status, as [enqueue.md](enqueue.md) says.

## Exits

0 done; 1 refused (`REFUSED gate=... reason=...`, or `BATCH-RED`); 2 a failed
read (`gate=read-...`, `gate=git`); 3 `BATCH-ALARM`.

## Cases

`node --test orchestration/tests/batch-land-cases.mjs`, with real git in
scratch repositories, a fake `gh`, trust gate and merge script, and replayed
markdown renders (`tests/fixtures/batch-land-renders.json`;
`RECORD_MARKDOWN=1 REAL_GH=$(which gh)` records a missing one). The
`--base` cases are `tests/enqueue-base-cases.mjs` and the last two in
`tests/enqueue-director-read-cases.mjs`.
