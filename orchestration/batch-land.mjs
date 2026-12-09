#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Batch landing (#286) with the approval carry (#272), for a repository with
// no merge queue. `check` merges up to 3 ready pull requests onto main, in
// order, and runs the full set on every prefix of that (main+A, +B, +C) side
// by side; `land` merges them through enqueue.mjs, each only onto the main the
// batch assumed and only when its prefix ran green, reconciles every merge it
// submitted from GitHub, and alarms when main ends on a tree the batch did not
// test. A member whose head moved after the run lands only as an identical
// carry of the head Sol itself approved: every commit identical by git
// range-diff, in order, and the head merged onto main is the tested tree. Then,
// and only then, it posts the carried `Sol verdict`. Usage: batch-land.md.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { visible } from "./description.mjs";
import { SENSITIVE, digest, verdict } from "./director-read.mjs";

class Refused extends Error {
  /** @param {string} gate @param {string} reason @param {number} [code] */
  constructor(gate, reason, code = 1) {
    super(reason);
    this.gate = gate;
    this.code = code;
  }
}
const SHA = /^[a-f0-9]{40}$/u;
const ID = /^\d{8}T\d{6}Z-[a-f0-9]{4}$/u;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;
const RECORD = "Carried Sol approval record (orchestration/batch-land.mjs)";
const usage = () => new Refused("input", "usage");
const kit = (/** @type {string} */ name) =>
  fileURLToPath(new URL(name, import.meta.url));

/** @param {string} gate @param {string[]} args @param {string} [input] @returns {any} */
function gh(gate, args, input) {
  try {
    return JSON.parse(
      execFileSync("gh", ["api", ...args], {
        encoding: "utf8",
        timeout: 15000,
        maxBuffer: 8 * 1024 * 1024,
        input,
        stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      }),
    );
  } catch {
    throw new Refused(gate, "failed-or-incomplete-response", 2);
  }
}

// git in the clone the command runs from. The batch's own merges never land
// on main, so they take a fixed name, no signature and no hooks.
/** @param {string[]} args @param {{cwd?: string, ok?: number[]}} [o] */
function git(args, o = {}) {
  const r = spawnSync(
    "git",
    [
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "color.ui=never",
      "-c",
      "user.name=batch-land",
      "-c",
      "user.email=batch-land@invalid",
      ...args,
    ],
    {
      cwd: o.cwd,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  if (r.status === null || !(o.ok ?? [0]).includes(r.status))
    throw new Refused("git", `failed ${args[0]}`, 2);
  return { out: r.stdout.trim(), status: r.status };
}
const rev = (/** @type {string} */ spec) =>
  git(["rev-parse", "--verify", "-q", spec]).out;
const tree = (/** @type {string} */ sha) => rev(`${sha}^{tree}`);

/** @param {string} repo @param {number} n */
function pull(repo, n) {
  const p = gh("read-pr", [`repos/${repo}/pulls/${n}`]);
  if (
    !SHA.test(p?.head?.sha) ||
    typeof p.state !== "string" ||
    typeof p.base?.ref !== "string" ||
    typeof p.merged !== "boolean"
  )
    throw new Refused("read-pr", "failed-or-incomplete-response", 2);
  return p;
}

// The repository as GitHub has it now: its default branch, the merge methods
// a member can land by as one commit on main, and no merge queue.
/** @param {string} repo */
function repository(repo) {
  const r = gh("read-repo", [`repos/${repo}`]);
  if (typeof r?.default_branch !== "string" || !r.default_branch)
    throw new Refused("read-repo", "failed-or-incomplete-response", 2);
  const [owner, name] = repo.split("/");
  const q = gh("read-queue", [
    "graphql",
    "-f",
    `query=query { repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}) { mergeQueue(branch:${JSON.stringify(r.default_branch)}) { id } } }`,
  ]);
  if (!q?.data?.repository)
    throw new Refused("read-queue", "failed-or-incomplete-response", 2);
  // A merge queue tests the combined head itself; this tool is for repositories without one.
  if (q.data.repository.mergeQueue)
    throw new Refused("queue", "has-merge-queue");
  return {
    branch: r.default_branch,
    oneCommit: r.allow_merge_commit === true || r.allow_squash_merge === true,
  };
}

/** @param {string} repo @param {any} p @param {string} branch */
function eligible(repo, p, branch) {
  if (p.state !== "open" || p.merged) throw new Refused("pr", "closed");
  if (p.draft) throw new Refused("pr", "draft");
  if (String(p.head?.repo?.full_name).toLowerCase() !== repo.toLowerCase())
    throw new Refused("pr", "fork");
  if (
    p.base.ref !== branch ||
    String(p.base.repo?.full_name).toLowerCase() !== repo.toLowerCase()
  )
    throw new Refused("pr", "not-default-base");
}

// Main as GitHub has it, which the fetched copy must equal: a clone whose
// origin is another repository is refused here rather than trusted.
/** @param {string} repo @param {string} branch @param {string} id */
function fetchMain(repo, branch, id) {
  const local = `refs/code-factory-batch/${id}/main`;
  git(["fetch", "-q", "--no-tags", "origin", `+refs/heads/${branch}:${local}`]);
  if (readMain(repo, branch) !== rev(local)) throw new Refused("main", "moved");
  return rev(local);
}
/** @param {string} repo @param {string} branch */
function readMain(repo, branch) {
  const sha = gh("read-main", [`repos/${repo}/git/ref/heads/${branch}`])?.object
    ?.sha;
  if (!SHA.test(sha))
    throw new Refused("read-main", "failed-or-incomplete-response", 2);
  return sha;
}
/** @param {number} n @param {string} id */
function fetchHead(n, id) {
  const local = `refs/code-factory-batch/${id}/pr-${n}`;
  git(["fetch", "-q", "--no-tags", "origin", `+refs/pull/${n}/head:${local}`]);
  return rev(local);
}

const store = () => {
  const dir = join(
    git(["rev-parse", "--path-format=absolute", "--git-common-dir"]).out,
    "code-factory-batch",
  );
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
};
/** @param {string} dir @param {any} record */
function save(dir, record) {
  writeFileSync(
    join(dir, `${record.id}.json.tmp`),
    `${JSON.stringify(record, null, 1)}\n`,
    { mode: 0o600 },
  );
  renameSync(
    join(dir, `${record.id}.json.tmp`),
    join(dir, `${record.id}.json`),
  );
}
/** @param {string} id */
function dropRefs(id) {
  for (const r of git([
    "for-each-ref",
    "--format=%(refname)",
    `refs/code-factory-batch/${id}/`,
  ])
    .out.split("\n")
    .filter(Boolean))
    git(["update-ref", "-d", r]);
}

// The full-run command in one worktree; green only if it exits 0 and leaves
// HEAD on that commit with no tracked file or index change.
/** @param {string} work @param {string[]} command @param {string} log @returns {Promise<string|null>} the reason it is not green */
function runIn(work, command, log) {
  const fd = openSync(log, "w", 0o600);
  return new Promise((done) => {
    const child = spawn(/** @type {string} */ (command[0]), command.slice(1), {
      cwd: work,
      stdio: ["ignore", fd, fd],
    });
    child.on("error", () => done("failed"));
    child.on("close", (code) => {
      closeSync(fd);
      if (code !== 0) return done("failed");
      const at = git(["rev-parse", "HEAD"], { cwd: work }).out;
      const clean = !git(["status", "--porcelain", "--untracked-files=no"], {
        cwd: work,
      }).out;
      done(
        clean &&
          at ===
            git([
              "rev-parse",
              `refs/code-factory-batch/${work.split("/").at(-1)}`,
            ]).out
          ? null
          : "tree-changed",
      );
    });
  });
}

/** @param {string[]} args */
async function check(args) {
  const at = args.indexOf("--");
  const command = at < 0 ? [] : args.slice(at + 1);
  /** @type {number[]} */
  const prs = [];
  let repo = "";
  const flags = at < 0 ? args : args.slice(0, at);
  for (let i = 0; i < flags.length; i += 2) {
    const [flag, value = ""] = [flags[i], flags[i + 1]];
    if (flag === "--repo" && !repo && REPO.test(value)) repo = value;
    else if (flag === "--pr" && /^[1-9][0-9]{0,8}$/u.test(value))
      prs.push(Number(value));
    else throw usage();
  }
  if (!repo || !command.length || prs.length < 1 || prs.length > 3)
    throw usage();
  if (new Set(prs).size !== prs.length) throw new Refused("input", "duplicate");
  const { branch } = repository(repo);
  const heads = prs.map((n) => {
    const p = pull(repo, n);
    eligible(repo, p, branch);
    return /** @type {string} */ (p.head.sha);
  });

  const id = `${new Date().toISOString().replace(/[-:]/gu, "").replace(/\.\d+/u, "")}-${randomBytes(2).toString("hex")}`;
  const dir = store();
  /** @type {string[]} */
  const works = [];
  try {
    const base = fetchMain(repo, branch, id);
    prs.forEach((n, i) => {
      // GitHub's answer, read again after the fetch, must be the fetched head.
      if (fetchHead(n, id) !== heads[i] || pull(repo, n).head.sha !== heads[i])
        throw new Refused("head", "moved");
    });
    const build = join(dir, `${id}.build`);
    works.push(build);
    git(["worktree", "add", "-q", "--detach", build, base]);
    /** @type {{pr: number, head: string, tree: string, green?: boolean}[]} */
    const members = [];
    for (const [i, n] of prs.entries()) {
      const head = /** @type {string} */ (heads[i]);
      const m = git(
        [
          "merge",
          "-q",
          "--no-ff",
          "--no-edit",
          "-m",
          `Batch ${id}: merge #${n}`,
          head,
        ],
        { cwd: build, ok: [0, 1] },
      );
      if (m.status !== 0) {
        const files = git(["diff", "--name-only", "--diff-filter=U"], {
          cwd: build,
        })
          .out.split("\n")
          .filter(Boolean);
        throw files.length
          ? new Refused("conflict", `#${n} ${files.join(",")}`)
          : new Refused("merge", `failed #${n}`);
      }
      const prefix = `refs/code-factory-batch/${id}.${i + 1}`;
      git(["update-ref", prefix, "HEAD"], { cwd: build });
      members.push({ pr: n, head, tree: tree(prefix) });
    }
    // Every prefix, side by side, each in its own worktree (production.md, change 3).
    const reasons = await Promise.all(
      members.map((_, i) => {
        const work = join(dir, `${id}.${i + 1}`);
        works.push(work);
        git([
          "worktree",
          "add",
          "-q",
          "--detach",
          work,
          `refs/code-factory-batch/${id}.${i + 1}`,
        ]);
        return runIn(work, command, join(dir, `${id}.${i + 1}.log`));
      }),
    );
    members.forEach((m, i) => (m.green = !reasons[i]));
    const top = /** @type {any} */ (members.at(-1));
    const record = {
      id,
      repo,
      branch,
      base: { sha: base, tree: tree(base) },
      members,
      tree: top.tree,
      green: reasons.every((r) => !r),
      command,
    };
    save(dir, record);
    const red = reasons.findIndex(Boolean);
    const tail = `prs=${prs.map((n) => `#${n}`).join(",")} logs=${join(dir, `${id}.N.log`)}`;
    if (red >= 0) {
      console.log(
        `BATCH-RED ${id} reason=prefix-${red + 1}-${reasons[red]} ${tail}`,
      );
      process.exitCode = 1;
    } else
      console.log(
        `BATCH-GREEN ${id} head=${rev(`refs/code-factory-batch/${id}.${members.length}`)} tree=${record.tree} ${tail}`,
      );
  } finally {
    for (const w of works)
      git(["worktree", "remove", "--force", w], { ok: [0, 128] });
    for (let i = 1; i <= 3; i++)
      git(["update-ref", "-d", `refs/code-factory-batch/${id}.${i}`], {
        ok: [0, 1],
      });
    dropRefs(id);
  }
}

/** @param {any} r @param {string} repo */
function valid(r, repo) {
  const t = (/** @type {any} */ x) => SHA.test(x?.sha) && SHA.test(x?.tree);
  if (
    !r ||
    !ID.test(r.id) ||
    typeof r.green !== "boolean" ||
    typeof r.branch !== "string" ||
    !t(r.base) ||
    !SHA.test(r.tree) ||
    !Array.isArray(r.members) ||
    r.members.length < 1 ||
    r.members.length > 3 ||
    !r.members.every(
      (/** @type {any} */ m) =>
        Number.isSafeInteger(m?.pr) &&
        m.pr > 0 &&
        SHA.test(m.head) &&
        SHA.test(m.tree) &&
        typeof m.green === "boolean",
    ) ||
    r.members.at(-1).tree !== r.tree
  )
    throw new Refused("record", "malformed");
  if (String(r.repo).toLowerCase() !== repo.toLowerCase())
    throw new Refused("record", "other-repo");
  if (r.alarm) throw new Refused("record", "alarm");
}

// Sol's statuses on a head as enqueue.mjs reads them: every page, any case.
/** @param {string} repo @param {string} sha */
function solStatuses(repo, sha) {
  const pages = gh("read-sol", [
    `repos/${repo}/commits/${sha}/statuses?per_page=100`,
    "--method",
    "GET",
    "--paginate",
    "--slurp",
  ]);
  if (!Array.isArray(pages) || pages.some((p) => !Array.isArray(p)))
    throw new Refused("read-sol", "failed-or-incomplete-response", 2);
  const sol = pages
    .flat()
    .filter((s) => String(s?.context).toLowerCase() === "sol verdict");
  if (sol.some((s) => !Number.isSafeInteger(s.id)))
    throw new Refused("read-sol", "failed-or-incomplete-response", 2);
  const newest = sol.reduce((a, b) => (a && a.id > b.id ? a : b), null);
  return {
    ids: sol
      .map((s) => `${s.id} ${s.state}`)
      .sort()
      .join(","),
    refused: sol.some((s) => s.state === "failure" || s.state === "error"),
    approved: newest?.state === "success",
  };
}

// The newest trusted, rendered Sol verdict comment for head `a` (director-read
// .mjs's footer reader), or null.
/** @param {string} repo @param {number} n @param {string} a */
function solComment(repo, n, a) {
  let gate;
  try {
    gate = JSON.parse(
      execFileSync(kit("./trust-gate/trust-gate.sh"), [repo, String(n)], {
        encoding: "utf8",
        timeout: 60000,
        maxBuffer: 16 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
      }),
    );
  } catch {
    throw new Refused("read-sol-comment", "failed-or-refused", 2);
  }
  if (!Array.isArray(gate?.comments) || "refused" in gate)
    throw new Refused("read-sol-comment", "failed-or-refused", 2);
  for (const c of [...gate.comments].reverse()) {
    let shown;
    try {
      shown = typeof c?.body === "string" ? verdict(c.body, a) : null;
    } catch {
      throw new Refused("read-sol-comment", "failed-or-incomplete-response", 2);
    }
    if (shown)
      return {
        url: String(c.url),
        sha: digest(c.body),
        // The footer's own Verdict line, the second from last as GitHub shows it.
        approve: shown.filter(Boolean).at(-2) === "Verdict: approve",
      };
  }
  return null;
}

// Sol's own approval of head `a`: enqueue's status rule, and Sol's newest
// verdict comment for `a` says approve. A status alone (a carried one, or a
// hand-posted one) and a director-read pass are never a source.
/** @param {string} repo @param {number} n @param {string} a */
function solApproved(repo, n, a) {
  const s = solStatuses(repo, a);
  if (s.refused) throw new Refused("carry", "sol-refused");
  if (!s.approved) throw new Refused("carry", "sol-not-approved");
  const c = solComment(repo, n, a);
  if (!c) throw new Refused("carry", "sol-comment-missing");
  if (!c.approve) throw new Refused("carry", "sol-comment-refused");
  return { ids: s.ids, ...c };
}

// Every non-merge commit of the approved head's range identical, in the same
// order, in the new head's (METHOD, Building on main, item 6). Merges are
// outside range-diff; the combined-tree check holds them.
/** @param {string} a @param {string} h @param {string} main */
function identical(a, h, main) {
  const [from, to] = [a, h].map((x) => {
    const bases = git(["merge-base", "--all", x, main])
      .out.split("\n")
      .filter(Boolean);
    if (bases.length !== 1) throw new Refused("carry", "range-diff");
    return /** @type {string} */ (bases[0]);
  });
  const count = (/** @type {string} */ range) =>
    Number(git(["rev-list", "--count", "--no-merges", range]).out);
  const n = count(`${from}..${a}`);
  if (n < 1 || count(`${to}..${h}`) !== n)
    throw new Refused("carry", "range-diff");
  const rows = git([
    "range-diff",
    "--no-color",
    "--no-ext-diff",
    `${from}..${a}`,
    `${to}..${h}`,
  ]).out.split("\n");
  if (
    rows.length !== n ||
    !rows.every(
      (l, i) =>
        (l.match(/^\s*(\d+):\s+[0-9a-f]+ = \s*(\d+):\s+[0-9a-f]+ /u) ?? [])
          .slice(1, 3)
          .join() === `${i + 1},${i + 1}`,
    )
  )
    throw new Refused("carry", "range-diff");
  return n;
}

/** @param {any} p */
const sensitive = (p) => {
  let lines;
  try {
    lines = visible(String(p.body ?? ""));
  } catch {
    throw new Refused("read-description", "failed-or-incomplete-response", 2);
  }
  return (
    (Array.isArray(p.labels) ? p.labels : []).some((/** @type {any} */ l) =>
      SENSITIVE.test(String(l?.name)),
    ) || lines.some((l) => /^\*\*Risk:\*\* *high\b/iu.test(l))
  );
};

/** @param {string[]} args */
function land(args) {
  const [id = "", flag, repo = ""] = args;
  if (
    args.length !== 3 ||
    !ID.test(id) ||
    flag !== "--repo" ||
    !REPO.test(repo)
  )
    throw usage();
  const dir = store();
  let record;
  try {
    record = JSON.parse(readFileSync(join(dir, `${id}.json`), "utf8"));
  } catch (e) {
    throw new Refused(
      "record",
      /** @type {any} */ (e)?.code === "ENOENT" ? "missing" : "malformed",
    );
  }
  if (record?.id !== id) throw new Refused("record", "malformed");
  valid(record, repo);
  const lock = join(dir, `${id}.lock`);
  try {
    mkdirSync(lock);
  } catch {
    throw new Refused("lock", "held");
  }
  try {
    const now = repository(repo);
    if (now.branch !== record.branch)
      throw new Refused("main", "default-branch-changed");
    if (!now.oneCommit) throw new Refused("method", "rebase-only");
    // A stopped run's attempt first; its alarm stops the batch (Sol S464-1).
    if (record.attempt && reconcile(dir, record, repo, null)) return;
    while (!step(dir, record, repo));
  } finally {
    rmSync(lock, { recursive: true, force: true });
    dropRefs(id);
  }
}

// One member: refuse, merge or finish. True once the batch is landed or alarmed.
/** @param {string} dir @param {any} record @param {string} repo */
function step(dir, record, repo) {
  const { id, branch, members } = record;
  const prs = members.map((/** @type {any} */ m) => pull(repo, m.pr));
  const next = prs.findIndex((/** @type {any} */ p) => !p.merged);
  if (next >= 0 && prs.slice(next).some((/** @type {any} */ p) => p.merged))
    throw new Refused("order", "merged-out-of-order");
  const main = fetchMain(repo, branch, id);
  const want =
    next < 0
      ? record.tree
      : next === 0
        ? record.base.tree
        : members[next - 1].tree;
  if (tree(main) !== want) throw new Refused("main", "moved");
  if (next < 0) {
    console.log(`BATCH-LANDED ${id} tree=${want}`);
    return true;
  }
  const m = members[next],
    p = prs[next];
  if (!m.green) throw new Refused("prefix", `red #${m.pr}`);
  eligible(repo, p, branch);
  const h = p.head.sha;
  if (fetchHead(m.pr, id) !== h) throw new Refused("head", "moved");
  let source = null,
    n = 0;
  if (h !== m.head) {
    if (sensitive(p)) throw new Refused("carry", "sensitive");
    source = solApproved(repo, m.pr, m.head);
    n = identical(m.head, h, main);
  }
  // The head merged onto this main is the member's tested tree, or nothing lands.
  const merged = git(["merge-tree", "--write-tree", "--no-messages", main, h], {
    ok: [0, 1],
  });
  if (merged.status !== 0 || merged.out.split("\n")[0] !== m.tree)
    throw new Refused("tree", "not-tested");
  if (source) carry(record, repo, m, h, main, source, n);

  console.log(
    `LANDING #${m.pr} head=${h} base=${main} position=${next + 1}/${members.length}`,
  );
  record.attempt = { pr: m.pr, head: h, main };
  save(dir, record);
  const e = spawnSync(
    process.execPath,
    [
      kit("./enqueue.mjs"),
      "--repo",
      repo,
      "--pr",
      String(m.pr),
      "--head",
      h,
      "--base",
      main,
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], timeout: 300000 },
  );
  process.stdout.write(e.stdout ?? "");
  return reconcile(
    dir,
    record,
    repo,
    e.status === 0
      ? null
      : ((e.stdout ?? "").match(/^WAIT (.+)$/mu)?.[1] ?? "no-merge"),
  );
}

// Whatever enqueue.mjs answered, GitHub decides what happened to the attempt:
// merged as one commit on the assumed main with the member's tree, or not
// merged with main where it was. Anything else, or no answer, is an alarm that
// stays on the record. True when the batch must stop.
/** @param {string} dir @param {any} record @param {string} repo @param {string|null} wait */
function reconcile(dir, record, repo, wait) {
  const a = record.attempt;
  const m = record.members.find((/** @type {any} */ x) => x.pr === a?.pr);
  const alarm = (/** @type {string} */ why) => {
    record.alarm = why;
    save(dir, record);
    console.log(
      `BATCH-ALARM ${record.id} #${a?.pr} ${why}: main may hold a tree the batch did not test; run the full set on main before anything else lands`,
    );
    process.exitCode = 3;
    return true;
  };
  try {
    if (!m || !SHA.test(a.head) || !SHA.test(a.main))
      return alarm("attempt-malformed");
    const p = pull(repo, a.pr);
    const main = fetchMain(repo, record.branch, record.id);
    if (!p.merged) {
      if (main !== a.main) return alarm(`not-merged main=${main}`);
      delete record.attempt;
      save(dir, record);
      if (wait) throw new Refused("enqueue", wait);
      return false;
    }
    const c = String(p.merge_commit_sha);
    if (
      !SHA.test(c) ||
      git(["merge-base", "--is-ancestor", c, main], { ok: [0, 1] }).status !== 0
    )
      return alarm(`merge-commit-not-on-main ${c}`);
    if (rev(`${c}^1`) !== a.main || tree(c) !== m.tree || p.head.sha !== a.head)
      return alarm(`merged main=${c} tree=${tree(c)} want=${m.tree}`);
    delete record.attempt;
    save(dir, record);
    console.log(`LANDED #${a.pr} main=${c} tree=${m.tree}`);
    return false;
  } catch (e) {
    if (e instanceof Refused && e.gate === "enqueue") throw e;
    return alarm(
      `unreadable ${e instanceof Refused ? `${e.gate}/${e.message}` : "internal"}`,
    );
  }
}

// Posts the carried approval: a comment with its record, then, after reading
// the head, main, both heads' Sol statuses and the source comment once more,
// a `Sol verdict` success on the new head pointing at it.
/** @param {any} record @param {string} repo @param {any} m @param {string} h @param {string} main @param {any} source @param {number} n */
function carry(record, repo, m, h, main, source, n) {
  const fresh = () => {
    const now = pull(repo, m.pr);
    if (now.head.sha !== h) throw new Refused("head", "moved");
    // Labelled or ranked sensitive since the first read: no carry (Sol S464-2).
    if (sensitive(now)) throw new Refused("carry", "sensitive");
    if (readMain(repo, record.branch) !== main)
      throw new Refused("main", "moved");
    if (solStatuses(repo, m.head).ids !== source.ids)
      throw new Refused("carry", "sol-changed");
    const at = solStatuses(repo, h);
    if (at.refused) throw new Refused("carry", "head-refused");
    const c = solComment(repo, m.pr, m.head);
    if (c?.url !== source.url || c.sha !== source.sha)
      throw new Refused("carry", "sol-changed");
    return at;
  };
  if (fresh().approved) {
    console.log(
      `CARRIED #${m.pr} head=${h} from=${m.head} range-diff=${n}/${n} already-approved`,
    );
    return;
  }
  const body = [
    `Carried Sol approval ${h.slice(0, 7)}`,
    "",
    `Sol approved ${m.head.slice(0, 7)} (${source.url}). Every commit of this head is identical to it by git range-diff (${n}/${n}, in order), and it merges onto ${record.branch} ${main.slice(0, 7)} as the tree batch ${record.id} tested.`,
    "",
    RECORD,
    `Head: ${h}`,
    `Tree: ${m.tree}`,
    `Approved head: ${m.head}`,
    `Sol comment: ${source.url}`,
    `Range-diff: ${n}/${n} identical`,
    `Batch: ${record.id}`,
    `Main: ${main}`,
  ].join("\n");
  const comment = gh(
    "comment",
    [
      `repos/${repo}/issues/${m.pr}/comments`,
      "--method",
      "POST",
      "--input",
      "-",
    ],
    JSON.stringify({ body }),
  );
  if (
    !/^https:\/\/github\.com\//u.test(String(comment?.html_url)) ||
    comment.body !== body
  )
    throw new Refused("comment", "failed-or-incomplete-response", 2);
  fresh();
  gh("status", [
    `repos/${repo}/statuses/${h}`,
    "--method",
    "POST",
    "-f",
    "state=success",
    "-f",
    "context=Sol verdict",
    "-f",
    `target_url=${comment.html_url}`,
    "-f",
    `description=carried from ${m.head.slice(0, 7)}, record sha256 ${digest(body)}`,
  ]);
  console.log(`CARRIED #${m.pr} head=${h} from=${m.head} range-diff=${n}/${n}`);
}

try {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "check") await check(rest);
  else if (command === "land") land(rest);
  else throw usage();
} catch (error) {
  const r =
    error instanceof Refused
      ? error
      : new Refused("internal", "unexpected-error", 2);
  console.log(
    `REFUSED gate=${encodeURIComponent(r.gate)} reason=${encodeURIComponent(r.message)}`,
  );
  process.exitCode = r.code;
}
