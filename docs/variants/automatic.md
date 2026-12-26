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
2. **Checks follow the change**. A lane runs
   its own tests, types, lint and the secrets sweep, locally. Before a merge
   come the fast gate and the tests connected to the change, on the exact
   combined version. The whole suite runs before every launch and once a
   night, not at each merge
   ([what the nightly run covers today](#not-there-yet)). The rule, its widest
   list and its one exception:
   [Checks follow the change](../METHOD.md#checks-follow-the-change).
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
6. **Nothing goes live before the whole suite has run on that exact version
   and its result has been read.** Deploys then go out in daylight, without
   the owner's go each time and with no set slots. At night only when the
   owner is driving and asks for one now.
   A beta site may publish at any hour if it never carries
   database, sign-in, access or client-facing changes.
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

A script plans a batch, lists its tests, judges the results against `main` and
merges. The build machine's own runner runs the tests, and an agent is asked
only about a new red. The script holds the rules and the agent judges. Neither
builds, reviews or deploys. The script is not part of this repository; this is
what it does as of 26 December 2026.

1. **Plan.** The orchestrator names the ready pull requests, each at its exact
   head, in a group of [about 20](../METHOD.md#the-merge-pipeline). The script's
   own limit is still five; a bigger group runs with that one number raised. The
   script joins them on `main`. It refuses one that is held, moved, unsigned or in conflict,
   and a database migration whose number is out of order.
2. **List.** The script works out the connected tests on the joined version. An
   ordinary change is followed two steps from what it touches; a sign-in, money
   or client data change is followed all the way. If the connections can't be
   worked out, the list is the whole suite, with the reason written down.
3. **Test.** The script writes the jobs and the machine's runner runs them,
   inside the machine's limits, with types, lint and the repository's other
   checks on the joined version. What has already passed on exactly this
   version is not run again.
4. **Judge the reds.** A red that `main` shows too, case by case and word for
   word, needs nobody. Any other red waits for a one-line ruling from the
   agent, and the script checks the ruling's proof:
   - **Known:** the same cases fail on `main` with the same text.
   - **Load:** the test ran out of time and is green alone on this version,
     three times in a row, or five for a sensitive piece. A wrong value needs
     more proof than that, and an error outside every test is never load.
   - **Real:** the pull request comes out. What is left is a new batch with its
     own list.

   A test skipped here but not on `main` also needs a ruling, with the reason.
5. **Merge.** The orchestrator's start line names the batch and the exact list.
   Once every listed check has ended and no red is left without a ruling, the
   script merges by itself, and only the version that was tested. Before the
   batch and again before each pull request, it refuses if a check is missing,
   if a head or `main` has moved, if the fast gate or DCO is not green, or while
   a launch is under way.
6. **Record.** The script logs by name every test it did not run. For each batch
   it gives four numbers: hours taken, fixes merged, wrong things that got
   through, and tokens spent.

The agent may stop a batch or take a pull request out. It can never skip a
check or merge past the script. Only the director can let one batch merge
without one listed test. The script refuses that if the batch changes anything
the test depends on, and names the test in the record.

A stop is a line in the event log. The script reads it before each merge, so
nothing more goes in; tests already running are left to end. If a merge stops
half way, `main` holds a version no test has run on. The script says so, and
the tests connected to what went in run on it before anything else merges.

### Not there yet

As of 26 December 2026:

- **The nightly run is not the whole suite.** It covers the longest database
  suites and a scan of the repository's history, only while the build machine
  is free, and it puts off what it can't start in time. Until it covers
  everything, a test left out of a merge is sure to run only in the whole suite
  before the next launch.
- **The script starts nothing by itself.** The orchestrator starts each step,
  the runner and the agent for a red.
- **Still done by people or their agents:** starting lanes, asking for reviews,
  turning test results into tickets and taking a bad merge back.

## Promotion inside Automatic

A piece moves up by itself, for that piece only; the rest of the build stays
Automatic.

| The piece touches | It runs as |
| --- | --- |
| Sign-in or money | [Hardened production](hardened-production.md): the full builder-Sol loop, the race attack, the director's read, and the owner's go before it deploys |
| Client data separation (business to business, client to client, person to person) | [Production](production.md), not hardened: the full builder-Sol loop until Sol approves the exact head, and production's strict rules |

The variant changes the review and the deploy, not when the whole suite runs.
A promoted piece's tests follow item 2 with the widest list: everything that
stands on the change, however far.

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
