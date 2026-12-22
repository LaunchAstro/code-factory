# repo-map

A project's section map lives in the project, so an agent with only a
checkout can tell which part of the product a file belongs to. The Work Map
reads the same file, so there is one source.

## The map file

`docs/map/sections.json` by default (`--map` to change it):

```json
{
  "schema": "repo-map/1",
  "shared": ["package.json", "**/package.json", "docs/**"],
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

## In a project

Copy this file and `repo-map.mjs` into the project with the Code Factory
commit they came from, run `check` in the gate every pull request takes, and
link the map from the project's entry point for agents.
