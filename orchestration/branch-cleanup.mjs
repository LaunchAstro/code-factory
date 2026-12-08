#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Merged head branches don't pile up (LaunchAstro/code-factory#14). The merge
// script calls both steps; nothing here changes its result or exit code.
//
//   ensureDeleteOnMerge  switches on GitHub's "Automatically delete head
//                        branches" for the repository, or warns if it can't.
//   deleteMergedHead     after a direct merge, deletes the head branch GitHub
//                        left behind, printing its name and SHA first, with a
//                        git push lease so a newer push is never deleted.
//
// Run alone, it is the setup check: node orchestration/branch-cleanup.mjs --repo OWNER/REPO
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isMainModule } from "./main-module.mjs";

/** @param {string[]} args @returns {{ok: true, data: any} | {ok: false, missing: boolean}} */
function api(args) {
  try {
    const out = execFileSync("gh", ["api", ...args], {
      encoding: "utf8",
      timeout: 10000,
      maxBuffer: 8 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ok: true, data: out.trim() ? JSON.parse(out) : null };
  } catch (error) {
    const stderr = String(/** @type {any} */ (error)?.stderr ?? "");
    return { ok: false, missing: /\(HTTP 404\)/u.test(stderr) };
  }
}

/** Each path segment encoded, so `feat/x` stays a path and `#` or `?` can't escape it. */
const path = (/** @type {string} */ ref) =>
  ref.split("/").map(encodeURIComponent).join("/");

/** @param {string} repo */
export function ensureDeleteOnMerge(repo) {
  const read = api([`repos/${repo}`]);
  if (read.ok && read.data?.delete_branch_on_merge === true) {
    console.log("SETTING delete_branch_on_merge on");
    return;
  }
  // Off, or not shown to this account: try to switch it on either way.
  const set = api([
    `repos/${repo}`,
    "--method",
    "PATCH",
    "-F",
    "delete_branch_on_merge=true",
  ]);
  console.log(
    set.ok && set.data?.delete_branch_on_merge === true
      ? "SETTING delete_branch_on_merge turned-on"
      : "WARN setting=delete_branch_on_merge reason=cannot-enable",
  );
}

/** @param {string} repo @param {number} pr */
export function deleteMergedHead(repo, pr) {
  const say = (/** @type {string} */ line) => console.log(`BRANCH #${pr} ${line}`);
  const kept = (/** @type {string} */ reason) => say(`kept reason=${reason}`);
  const pull = api([`repos/${repo}/pulls/${pr}`]);
  const p = pull.ok ? pull.data : null;
  if (
    typeof p?.head?.ref !== "string" ||
    !p.head.ref ||
    !/^[a-f0-9]{40}$/u.test(p.head.sha) ||
    typeof p.base?.ref !== "string" ||
    typeof p.base?.repo?.default_branch !== "string" ||
    typeof p.merged !== "boolean"
  )
    return kept("unreadable");
  if (!p.merged) return kept("not-merged");
  const ref = p.head.ref,
    name = encodeURIComponent(ref);
  // A deleted fork shows as a null head repository: never ours to delete.
  if (
    typeof p.head.repo?.full_name !== "string" ||
    p.head.repo.full_name.toLowerCase() !== repo.toLowerCase()
  )
    return kept("fork");
  if (ref === p.base.repo.default_branch)
    return kept("default");
  const branch = api([`repos/${repo}/branches/${path(ref)}`]);
  if (!branch.ok) return branch.missing ? say(`gone branch=${name}`) : kept("unreadable");
  if (branch.data?.protected !== false) return kept("protected");
  // Someone pushed after the merge: that work isn't in main, so keep it.
  if (branch.data?.commit?.sha !== p.head.sha) return kept("moved");
  // In use: the head of any open PR, in this repository or another in its
  // network (associatedPullRequests spans both), or the base of one here.
  const [owner, nameOnly] = repo.split("/");
  const query = `query { repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(nameOnly)}) {
    ref(qualifiedName:${JSON.stringify(`refs/heads/${ref}`)}) { associatedPullRequests(states:OPEN) { totalCount } } } }`;
  const heads = api(["graphql", "-f", `query=${query}`]);
  const headCount = heads.ok
    ? heads.data?.data?.repository?.ref?.associatedPullRequests?.totalCount
    : undefined;
  if (!Number.isSafeInteger(headCount)) return kept("unreadable");
  if (headCount) return kept("in-use");
  const bases = api([`repos/${repo}/pulls?state=open&base=${name}&per_page=100`]);
  if (!bases.ok || !Array.isArray(bases.data)) return kept("unreadable");
  if (bases.data.length) return kept("in-use");
  // The log line comes first, so the branch can be restored from it.
  say(`deleting branch=${name} sha=${p.head.sha}`);
  // GitHub's REST delete takes no expected SHA, so a push landing after the
  // read above would be lost. A git push with a lease deletes the ref only if
  // it still points at the merged head, atomically on GitHub's side.
  if (leaseDelete(repo, ref, p.head.sha)) return say(`deleted branch=${name}`);
  // Moved since (kept by the lease), or GitHub's own delete won the race.
  const after = api([`repos/${repo}/branches/${path(ref)}`]);
  if (!after.ok && after.missing) return say(`gone branch=${name}`);
  if (after.ok && after.data?.commit?.sha !== p.head.sha) return kept("moved");
  say(`failed branch=${name}`);
}

/** @param {string} repo @param {string} ref @param {string} sha @returns {boolean} */
function leaseDelete(repo, ref, sha) {
  /** @type {string|null} */
  let scratch = null;
  try {
    scratch = mkdtempSync(join(tmpdir(), "cf-branch-cleanup-"));
    const git = (/** @type {string[]} */ args) =>
      execFileSync("git", args, {
        cwd: scratch,
        timeout: 30000,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      });
    git(["init", "-q", "--bare"]);
    git([
      "-c",
      "credential.helper=",
      "-c",
      "credential.helper=!gh auth git-credential",
      "push",
      "--porcelain",
      `--force-with-lease=refs/heads/${ref}:${sha}`,
      `https://github.com/${repo}.git`,
      `:refs/heads/${ref}`,
    ]);
    return true;
  } catch {
    return false;
  } finally {
    // A temp folder that won't go is left for the copy sweep, never thrown.
    try {
      if (scratch) rmSync(scratch, { recursive: true, force: true });
    } catch {}
  }
}

if (isMainModule(import.meta.url)) {
  const [flag, repo, ...rest] = process.argv.slice(2);
  if (
    flag !== "--repo" ||
    rest.length ||
    !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(repo ?? "")
  ) {
    console.log("usage: --repo OWNER/REPO");
    process.exitCode = 2;
  } else ensureDeleteOnMerge(repo);
}
