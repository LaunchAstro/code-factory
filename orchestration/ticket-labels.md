# Ticket labels and the build note

Every ticket says where it lives and what it is from the moment it is
written, so nobody has to sweep and sort the tracker later. The
[Work Map](https://github.com/LaunchAstro/work-map) reads the same labels.

| Fact    | Label                                       | Named by                                                       |
| ------- | ------------------------------------------- | -------------------------------------------------------------- |
| Section | `area: <id>`, or `area: outside`            | the ticket's `Section:` line                                   |
| Type    | `type: feature`, `type: bug`, `type: other` | the ticket's `Type:` line, or a label or title that settles it |
| Rating  | `severity:major`, `severity:minor`          | a bug's `Severity:` line                                       |

## The rules

- **Sections** are the ids in the repository's own
  [section map](repo-map.md) (`docs/map/sections.json` on its default
  branch). With no `Section:` line, the `MISSING` line lists the sections of
  the files the ticket names, as a hint for whoever adds it. Files never place
  a ticket: checked against 248 placed Ops Astro tickets, they named the wrong
  section 4 times in 10.
- **Nothing is guessed.** Two sections, an unknown id or no line at all prints
  `MISSING <ticket> <fact>: <why>` and adds no label for that fact. Code
  blocks, comments and links in the text are not read.
- **A label already on the ticket stands.** Nothing is ever removed.
- **Type without a line:** a `bug` or `severity:` label makes a bug; a spec,
  idea, map, chore, research or documentation ticket is `other`. A decision
  ticket (`wayfinder:grilling`, `wayfinder:research`, `wayfinder:prototype`)
  needs no type.
- **A security ticket** (label `security` or `sensitive`) gets its section and
  type only. Put that label on when you create it. Its rating is neither
  written nor reported missing.
- **Every write is read back.** A label GitHub doesn't show afterwards prints
  `FAILED` and exits 2.

## Commands

Run them from the Code Factory clone; each reads and writes GitHub through
`gh`.

```sh
node orchestration/ticket-labels.mjs create --repo OWNER/REPO --title "..." --body-file ticket.md --label ready-for-agent
node orchestration/ticket-labels.mjs label  --repo OWNER/REPO --issue 12 --issue 13
node orchestration/ticket-labels.mjs pr     --repo OWNER/REPO --pr 17
node orchestration/ticket-labels.mjs sweep  --repo OWNER/REPO [--write]
```

- `create` writes the ticket with its labels in one call. Use it in place of
  `gh issue create`. On `MISSING`, add the line to the ticket and run `label`.
  If it fails, check whether the ticket was written before running it again.
- `label` does the same for tickets already written.
- `pr` labels each ticket the pull request closes (`Closes #n`) or moves on
  (`Advances #n`). A ticket that names no section takes the pull request's
  `Section:` line, as the Work Map places a ticket by the pull request that
  closed it; a ticket in another repository does not.
- `sweep` lists every open ticket that is missing a label, and with `--write`
  labels those whose own text names the fact. Run it after a Work Map Sync.
  It needs no checkout: copy `ticket-labels.mjs`, `ticket-labels/` and
  `repo-map/map.mjs` in the same layout, with Node and a signed-in `gh`. It
  exits 2 with a one-line reason on a failed read or write; tickets that are
  only missing a fact exit 0. Running it again carries on where it stopped.
  It ends `SWEEP <repo> open=.. complete=.. labelled=.. missing=..`.

## The undo log

`label`, `pr` and `sweep --write` take `--undo-log FILE`, or read the file
from `TICKET_LABELS_UNDO_LOG`; the flag wins. Each label is appended to the
file, one JSON line each, before it is written, so a write that fails or is
cut short is still on record:

```text
{"time":"2026-12-24T03:00:00.000Z","ticket":"OWNER/REPO#12","label":"area: chat","rule":"section","line":"Section: chat","undo":{"remove":"area: chat"}}
```

- `rule` is `section`, `type` or `severity`. `line` is what named the label:
  the ticket's own line, `label <name>` or `title: <title>` for a type the
  labels or title settle, or `pull request Section: <id>` when `pr` stands
  its section in.
- A security ticket's rating is never written, so it is never logged.
- A log that cannot be appended to stops the run (exit 2) before any label
  is written.
- To undo a line, remove its label:
  `gh api -X DELETE "repos/OWNER/REPO/issues/12/labels/<label, URL-encoded>"`.
- With neither the flag nor the variable, nothing is logged and the tool
  behaves as before. `sweep` without `--write` writes and logs nothing.

## The build note

```sh
node orchestration/build-note.mjs --repo OWNER/REPO --pr 17
```

After a merge, each ticket the pull request closes or advances gets one
comment: the pull request, the merged commit, its "What changed" part, its
"How it was tested" part and the test files it touched. [enqueue.mjs](enqueue.md)
runs it after `MERGED`, so batch landing and stack landing, which merge
through it, do too. `BUILD_NOTE=0` turns that off. The note never changes the
merge's result.

- A ticket that already has the note for that merge commit gets no second one
  (`NOTE present`), so it is safe to run again after `NOTE failed`.
- A merge queue merges later: run it by hand once GitHub shows the merge.
- When the pull request or any of its tickets is a security one, every note
  names only the pull request and the commit.
- A pull request in a private repository leaves no note on a ticket in
  another repository.
- `@` is broken up in quoted text, so a note notifies nobody.

## Cases

`node --test orchestration/tests/ticket-labels-cases.mjs`,
`ticket-labels-undo-cases.mjs`, `build-note-cases.mjs` and
`enqueue-note-cases.mjs`, with a fake `gh`.
