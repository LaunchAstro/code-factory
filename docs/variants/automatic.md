# Automatic

The Automatic Code Factory. Until 24 December 2026 this variant was called
Express; a brief or READY line that says `express` means this page.

For getting a live app moving with less ceremony: it ships to the live app,
with light checks. It sits between [production](production.md) and
[prototype](prototype.md), and is the default: a build runs as Automatic
unless the owner names another variant
([picking a variant](../METHOD.md#build-variants)).

Automatic is [production.md](production.md) with the changes on this page.
Where this page and production disagree, this page wins for an Automatic
build. Anything it doesn't mention runs as production. Unlike production, it
may run on an app that clients or the public reach: production's "Leaving
production" step does not apply, and the promotion rule below carries the
risky pieces instead.

## What changes

1. **One Sol round.** Sol reviews each piece once, at the effort
   [SOL-EFFORT.md](../SOL-EFFORT.md) sets. The lane fixes the serious
   findings (blocking or major in [the catalogue](../METHOD.md#the-catalogue)'s
   terms: anything in [the five classes](../METHOD.md#what-review-always-covers)
   or a real correctness defect) and merges. Minor and far-off findings go
   to the catalogue, never a round. After that round, Sol re-checks only
   the fixes (the fix check), never the whole change again: a narrow check
   of the fix's own diff, as single mode's medium rank does, which also
   gives the merge script its `Sol verdict` on the exact head; nobody posts
   one by hand. A fix that doesn't close its finding takes
   [the ladder at the cap](../METHOD.md#review-rounds). The full
   builder-Sol loop runs only on a promoted piece (below). Both modes, every
   rank.
2. **A lane tests only what it changed.** Its own tests, types, lint and the
   secrets sweep, locally. The full suite runs once per piece, at merge: the
   merge queue's run on the combined head, or, on a repository with no
   queue, the pre-check of the head merged onto the latest `main`. No other
   full run, locally or before the queue.
3. **Four or five working lanes at a time**, in all, not
   [10 per seat](../METHOD.md#seats-lanes-and-stops), and fewer while the
   build machine reads over its load line
   ([the merge pipeline](../METHOD.md#the-merge-pipeline)). Ten lanes can
   push one build machine well past its load limit.
4. **Small changes skip the route.** A screen tweak or a new field goes
   owner's words, then a ticket, then the build. A wayfinder map, a spec and
   plan review only for a big new area
   ([the route](../METHOD.md#before-the-build-plan-deep)).
5. **One short event line per step**
   ([orchestration/events.md](../../orchestration/events.md)), and no long
   hand-off records. The pull request's three description lines and
   `close-out` stay.
6. **Deploys go out in daylight**, without the owner's go each time and with
   no set slots. At night only when the owner is driving and asks for one
   now. A beta site may publish at any hour if it never
   carries database, sign-in, access or client-facing changes.
   A sign-in or money piece still waits for the owner's go. A client data
   separation piece deploys as in production: by the switch-on step its
   ticket names
   ([Done means switched on](../METHOD.md#done-means-switched-on)).
7. **Keep the 1,000-line cap per code file** where the project's
   structural check enforces one. A file squeezed to just under the cap is
   split, not trimmed, when a lane next touches it.

**While the Codex reviewer is away** (since 23 December 2026). The review rule
above stands. Until it is back, pull requests built by Claude merge without
that review. Each keeps `[to be reviewed by Codex]` in its title and the
`needs-codex-review` label, and the review is still owed. This includes sign-in, money and client data
pieces. Every other check on them stands, the security read included. Where a
skill or page asks for Sol's approval of the exact head, a comment on the pull
request naming this waiver stands in for it until then.

Context runs by METHOD's rule for every variant: lanes compact, they don't
hand off; directors and orchestrators hand off at 80 percent
([Seats, lanes and stops](../METHOD.md#seats-lanes-and-stops)).

## The autopilot

Testing and merging in batches can run by script. The scripts are not part of
this repository; this is what they do.

1. **Plan.** Up to five ready pull requests per batch.
2. **Test.** The quick checks first, then one full run of the combined tree.
   A batch stops if no part of the run covers some test file, unless a
   reviewed list excuses that file.
3. **Sort the reds.** Each failing test runs again alone, then on `main`. One
   that passes alone was load. One that also fails on `main` is `main`'s own
   and is listed. A new one is pinned to its pull request, which drops out,
   and the rest run once more. Red again, or no clear answer, holds the batch.
4. **Merge.** After a yes to the merge plan, the script merges each pull
   request, only if its head and the tree are the tested ones.
5. **Go on.** It takes the next batch. A hold turns it off, so somebody can
   look.

Someone starts it with one command and stops it with another; a stop lets the
running batch finish. It builds, reviews and deploys nothing. Starting lanes,
asking for reviews, turning test results into tickets and taking a bad merge
back are still done by people (24 December 2026).

## Promotion inside Automatic

A piece moves up by itself, for that piece only; the rest of the build stays
Automatic.

| The piece touches | It runs as |
| --- | --- |
| Sign-in or money | [Hardened production](hardened-production.md): the full builder-Sol loop, the race attack, the director's read, and the owner's go before it deploys |
| Client data separation (business to business, client to client, person to person) | [Production](production.md), not hardened: the full builder-Sol loop until Sol approves the exact head, and production's strict rules |

The tag is set at ticketing, beside the ordinary or sensitive tag
([Before the build](../METHOD.md#before-the-build-plan-deep)); unsure means
promoted. A lane that finds the piece reaches one of these mid-build
promotes it there and says so on its next line. The piece's READY line
carries the variant it runs as (`variant=hardened` or `variant=production`).

## What does not loosen

- [The five checks the owner sees](../METHOD.md#build-variants): only what
  reaches the owner, the description lines, the secrets and client-material
  sweeps on every push, nothing spent, deleted or undone without the
  owner's yes, and done means switched on.
- Production's full care for files
  ([what stays strict](production.md#what-stays-strict), rule 4), and its
  live proof of photo or data work (rule 2).
- Sol's effort by risk, and the catalogue.
