#!/usr/bin/env bash
set -euo pipefail
branch=routa-updates
refs=$(git ls-remote --heads origin "refs/heads/$branch")
if [[ -n "$refs" ]]; then
  git fetch --depth=1 origin "refs/heads/$branch"
  git worktree add --detach channels FETCH_HEAD
else
  git worktree add --detach --no-checkout channels HEAD
  git -C channels switch --orphan "$branch"
fi
