#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-only
# opus-review.sh PR HEAD --repo OWNER/REPO --clone PATH --reviewer-account LOGIN
set -uo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
source "$HERE/codex-shim.sh"
run_reviewer 1900 python3 -B "$HERE/opus_review.py" "$@"
