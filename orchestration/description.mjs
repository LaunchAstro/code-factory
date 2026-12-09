// SPDX-License-Identifier: AGPL-3.0-only
// A pull request's description as GitHub renders it, shared by enqueue.mjs
// and director-read.mjs so both read the same lines (#448, Sol S452-4).
import { execFileSync } from "node:child_process";

// GitHub's own render of a body, as HTML: one `gh api markdown` call.
/** @param {string} body @returns {string} */
export function html(body) {
  try {
    return execFileSync("gh", ["api", "markdown", "--input", "-"], {
      input: JSON.stringify({ text: body, mode: "gfm" }),
      encoding: "utf8",
      timeout: 10000,
      maxBuffer: 8 * 1024 * 1024,
      stdio: ["pipe", "pipe", "pipe"],
    });
  } catch {
    throw new Error("render failed");
  }
}

// The description as GitHub shows it, one visible line per entry (#169). GitHub's own
// renderer decides what is code (fenced or indented), a comment or a list continuation;
// code blocks are dropped, inline code is kept but can never start a line.
/** @param {string} body @returns {string[]} */
export const rendered = (body) => (body.trim() ? lines(html(body)) : []);

// A render's text, one visible line per entry, as rendered() describes.
/** @param {string} page @returns {string[]} */
export function lines(page) {
  /** @type {Record<string, string>} */
  const named = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&", nbsp: " " };
  return page
    .replace(/<pre[\s\S]*?<\/pre>/giu, "\n")
    .replace(/<del>[\s\S]*?<\/del>/giu, "")
    .replace(
      /<code[^>]*>([\s\S]*?)<\/code>/giu,
      (_, code) => "`" + code.replace(/\*/gu, "\u2217") + "`",
    )
    .replace(/<strong>([\s\S]*?)<\/strong>/giu, "**$1**")
    .replace(
      /<br\s*\/?>|<\/?(p|li|ul|ol|h[1-6]|blockquote|div|table|tr|td|th)(\s[^>]*)?>/giu,
      "\n",
    )
    .replace(/<[^>]+>/gu, "")
    .replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/giu, (m, e) =>
      e[0] === "#"
        ? String.fromCodePoint(
            e[1] === "x" || e[1] === "X"
              ? parseInt(e.slice(2), 16)
              : Number(e.slice(1)),
          )
        : (named[e.toLowerCase()] ?? m),
    )
    .split("\n");
}

// The lines the merge script reads: trimmed, with a list marker dropped.
/** @param {string} body @returns {string[]} */
export const visible = (body) =>
  rendered(body).map((l) => l.trim().replace(/^[-*] +/u, ""));
