#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""sol_links.py COPY: the link check on a Sol review copy (#413), for every repository.

Sol reads through links, so a link in its copy that points outside the copy lets it read files outside the PR (the
home folder, other repositories, the mirror's shared git dir). Every link anywhere in the copy, tracked or made by a
setup hook, is resolved: one that resolves outside the copy, doesn't resolve or loops is a problem. Each problem is
printed as its path inside the copy and the kind of problem, never its target, and the exit is 1. A copy with none
exits 0. The whole copy is walked, .git included: in a worktree it is a plain file naming the mirror's git dir, and
a hook that makes it a folder or a link has it checked like any other.

    python3 -I sol_links.py COPY
"""
import errno
import os
from pathlib import Path
import sys

OUTSIDE = 'a link that points outside the copy'
DANGLING = 'a link that does not resolve'
LOOP = 'a link that loops'


def problem(link, copy):
    """The problem with one link, or None when it resolves to a place inside `copy` (a resolved path)."""
    try:
        target = Path(link).resolve(strict=True)
    except RuntimeError:  # Python before 3.13 reports a loop this way
        return LOOP
    except OSError as e:
        return LOOP if e.errno == errno.ELOOP else DANGLING
    return None if target == copy or copy in target.parents else OUTSIDE


def link_problems(copy):
    """[(path inside the copy, problem)] for every link in the copy that is a problem, sorted by path. Folders are
    walked without following links, `.git` included (a worktree's `.git` is a plain file; a hook may make it a folder,
    Sol r1 S437); a link to a folder inside the copy needs no walk, as that folder is walked in its own right. A folder that can't be read is raised as an OSError, which stops the review."""
    copy = Path(copy).resolve(strict=True)
    if not copy.is_dir():
        raise NotADirectoryError(errno.ENOTDIR, 'the copy is not a folder')
    found = []

    def unreadable(e):
        raise e

    for top, dirs, files in os.walk(copy, onerror=unreadable):
        for name in dirs + files:
            full = Path(top, name)
            if full.is_symlink():
                p = problem(full, copy)
                if p:
                    found.append((full.relative_to(copy).as_posix(), p))
    return sorted(found)


def shown(path):
    """A path on one line: a newline or other control character in a name is escaped, so it can't forge a line."""
    return ''.join(c if c.isprintable() else c.encode('unicode_escape').decode('ascii') for c in path)


def main(argv):
    if len(argv) != 2:
        print('usage: sol_links.py COPY', file=sys.stderr)
        return 2
    try:
        found = link_problems(argv[1])
    except OSError:
        print('sol_links.py: the review copy, or a folder in it, can\'t be read, so its links can\'t be checked')
        return 1
    for path, p in found:
        print(f'{shown(path)} ({p})')
    return 1 if found else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
