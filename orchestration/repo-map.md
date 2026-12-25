# repo-map

A project's section map lives in the project, so an agent with only a
checkout can tell which part of the product a file belongs to. The Work Map
reads the same file, so there is one source.

## The map file

`docs/map/sections.json` by default (`--map` to change it):

```json
{
  "schema": "repo-map/1",
  "repositories": ["your-org/product", "your-org/tools"],
  "shared": ["package.json", "**/package.json", "docs/**"],
  "tests": ["tests/**", "**/*.test.*"],
  "sections": [
    {
      "id": "engine",
      "title": "Core engine",
      "does": "Records, commands and history.",
      "paths": ["packages/core-records/**", "packages/core-commands/**"]
    }
  ]
}
```

- `repositories`, optional, lists the public repositories whose tickets the
  status file may name: this project's own first, then any other its tickets
  wait on. List public ones only. A ticket anywhere else is counted, never
  named.
- `shared` paths belong to no section and are always allowed: lockfiles,
  manifests, root documents.
- Globs: `**` spans folders, `*` stays inside one, `?` is one character, and
  a leading `**/` may match nothing.
- The matching glob with the most literal characters owns a path. On a tie
  the earlier rule wins: shared first, then the sections in file order. This
  is the Work Map's rule, so the two place every path the same way.
- Every section needs an id, a title and a one-paragraph `does`. Keep them
  public-safe: no private links, no client data, no security detail.

## Commands

    node orchestration/repo-map.mjs which <path>...
    node orchestration/repo-map.mjs check --base origin/main

`which` prints each path's section, `shared` or `unowned`. Use it before
creating a file to pick a path the map already covers.

`check` fails (exit 1) when a file added since the merge base with `--base`
belongs to no section, and names each one. A file renamed to a new path
counts as added. Files already unowned are counted on every run but never
fail it, so the existing gap can be closed separately. A map that does not
parse or validate, or a missing `--base`, exits 2.

Fix a failure in the same pull request: add a glob for the new path to the
section that owns it, or to `shared` when no single section does.

## Connections

    node orchestration/repo-map.mjs connections --write
    node orchestration/repo-map.mjs connections --check

`--write` generates `docs/map/connections.md` (`--out` to change it) from the
tracked tree; `--check` regenerates it in memory and fails (exit 1) when the
committed file differs, printing each added (`+`) and removed (`-`) line.

- **Packages** are the workspace folders: `pnpm-workspace.yaml`'s
  `packages` globs, else the root manifest's `workspaces`, else every folder
  holding a `package.json`. A package depends on another through its
  manifest's dependencies or through an import in its source.
- **Sections** depend on each other through imports. Each static specifier
  (`import ... from`, `export ... from`, a side-effect `import`, a literal
  `import()` or `require()`) is resolved to a tracked file, trying the
  TypeScript spellings of a `.js` path and `index` files. A workspace
  package name resolves through its manifest's `exports`, `module`, `main` or
  `src/index`; when nothing resolves, the edge goes to the section most of
  that package's files belong to.
- Test files make no edge: they import across the whole tree. The map's
  optional `tests` globs say which files are tests (default `tests/**`,
  `**/*.test.*`, `**/*.spec.*`).
- The output is sorted and carries no time, so two runs on one tree write
  the same bytes.

## Status

    node orchestration/repo-map.mjs status --snapshot <data>/snapshot.json --cache <data>/work-cache.json

Writes `docs/map/status.md` (`--out` to change it) from a Work Map Sync's
data folder: one row per section in map order with its state, its done and
total ticket counts, its open major and minor bugs by number, and a count of
its open bugs with no rating. Under the table, "Blocked tickets" lists each
section's open tickets that wait on another open ticket, and what they wait on.

- A section is `built` when every ticket placed in it is done, `not started`
  when none is, `partial` in between, and `unknown` when the snapshot has no
  row for it. This is ticket progress, not proof of a deployment.
- An open major or minor bug is an open ticket in the section's bug list
  that the Work Map classifies as major or minor. Any other open bug in the
  list (classed `bug` or `unknown`) is unrated and only counted. A ticket
  carrying one of the private labels (`--private-labels`, default
  `security,sensitive`, read from the cache) is neither listed nor counted,
  so the public file never signals a security issue's severity.
- Blockers are GitHub's own blocked-by links, read from the cache. A closed
  blocker is left out; the blocking ticket's own state in the cache wins over
  the state on the link. A blocked ticket with a private label, or whose
  labels or links the Sync could not read in full, is listed by number alone.
  Without `--cache`, or with no `repositories` in the map, this part says it
  was not read.
- Only section ids, titles from the map, counts and ticket numbers are
  written: never a ticket title, note or link.
- A snapshot whose ticket progress is not complete is refused (exit 1) and
  the file is left as it was.
- The file opens with the date and time (UTC) the Sync read GitHub, from
  the snapshot's issue census, and the snapshot's own time; it says the
  read time is unknown when the snapshot has none. It changes only when a
  Sync does, and lands through an ordinary pull request.

## Publishing the status file

    node orchestration/status-pr.mjs --repo OWNER/NAME --file docs/map/status.md \
      --path docs/map/status.md --branch map/status --as LOGIN --undo-log status-writes.jsonl

Puts a status file `status` just wrote up for review. When it differs from
the copy on the repository's default branch, it is committed to the standing
branch (`--branch`), made from the default branch the first time, and the one
pull request from that branch is opened, or its title and body updated.
When the page is the same as the default branch's copy, nothing is written.

- The default branch is never written, and `--branch` may not name it. No
  branch is ever forced.
- GitHub makes the commit as the signed-in user and signs it, so it passes a
  rule that asks for signed commits. If GitHub returns it unsigned, the run
  stops. `--trailer "Key: value"`, once for each, ends the commit message with
  the trailers a repository's own commit rules ask for.
- `--as LOGIN` is needed to write, and refuses to run when `gh` is signed in as
  anyone else. The commit's author is that account, so a repository can tell
  the job's commits by it.
- `--sign-off` ends the commit with that account's own `Signed-off-by` line.
  If GitHub gives the commit another author address, the run stops. No other
  sign-off can be given.
- A standing branch is refused unless every commit it has beyond the default
  branch is one of this tool's, by that account and verified by GitHub, and the
  page is the only file they change. So is an open pull request someone else
  opened. Nothing is written in either case.
- When a person has changed the pull request's title or text, both are left as
  they are, and the page is still committed.
- A page read from GitHub earlier than the copy already there is refused.
- The page names the time of its Sync, so each complete Sync changes it and
  adds a commit, and the repository's pull request checks run again.
- More than one open pull request from the standing branch is refused, and
  nothing is written.
- Each write (the branch made or committed to, the pull request opened or updated)
  is appended to `--undo-log` before it is made, one JSON line each:
  `time`, `repo`, `action`, the branch or pull request, and `undo`, what
  puts it back (`delete_branch`, `reset_branch` with its old commit,
  `close_pull_request_from`, or `restore_pull_request` with the old title
  and body). Without `--undo-log` it refuses to write.
- `--dry-run` reads, prints `WOULD <action>` for each write, and writes
  nothing.
- A file without the exact "GitHub was read on" line that `status` writes is
  refused.
- It goes through `gh` as the signed-in user. It is a tool only: nothing in
  Code Factory runs it on a schedule.

## In a project

Copy this file, `repo-map.mjs` and the `repo-map/` folder into the project with the Code Factory
commit they came from, run `check` in the gate every pull request takes, and
run `connections --check` there too, and link the map and the connections
file from the project's entry point for agents.
