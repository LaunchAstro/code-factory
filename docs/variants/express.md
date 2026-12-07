# Express

For getting a live app moving with less ceremony: it ships to the live app,
with light checks. It sits between [production](production.md) and
[prototype](prototype.md), and is the default: a build runs as Express
unless the owner names another variant
([picking a variant](../METHOD.md#build-variants)).

Express is [production.md](production.md) with the changes on this page.
Where this page and production disagree, this page wins for an Express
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
6. **Deploys go out at any time**, without the owner's go each time and
   with no set slots. A sign-in or money piece still waits for the owner's
   go. A client data separation piece deploys as in production: by the
   switch-on step its ticket names
   ([Done means switched on](../METHOD.md#done-means-switched-on)).
7. **Keep the 1,000-line cap per code file** where the project's
   structural check enforces one. A file squeezed to just under the cap is
   split, not trimmed, when a lane next touches it.

Context runs by METHOD's rule for every variant: lanes compact, they don't
hand off; directors and orchestrators hand off at 80 percent
([Seats, lanes and stops](../METHOD.md#seats-lanes-and-stops)).

## Promotion inside Express

A piece moves up by itself, for that piece only; the rest of the build stays
Express.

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
