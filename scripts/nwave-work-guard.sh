#!/usr/bin/env bash
# nwave-work-guard.sh — keep nWave workspace artifacts out of an employer repo.
#
# Run once inside each work repo (safe to re-run). Adds nWave's artifact paths
# to the repo's LOCAL ignore list at .git/info/exclude. That file is never
# committed and never leaves your machine, so the team never sees it and
# nWave's working files can't wander into `git add`, commits, or PRs.
#
# It does NOT untrack files that are already committed. If any artifact path
# is already tracked, this script warns you and leaves it alone: removing a
# tracked file from an employer repo is a team decision, not a script's.
set -euo pipefail

# --quiet: for automated runs (Claude Code SessionStart hook). Suppresses all
# informational output and exits 0 silently outside a git repo. Warnings about
# already-tracked artifact paths still print — those need a human.
QUIET=0
[ "${1:-}" = "--quiet" ] && QUIET=1
say() { [ "$QUIET" -eq 1 ] || echo "$@"; }

if ! TOPLEVEL="$(git rev-parse --show-toplevel 2>/dev/null)"; then
  [ "$QUIET" -eq 1 ] && exit 0
  echo "error: not inside a git repository" >&2
  exit 1
fi
cd "$TOPLEVEL"

EXCLUDE=".git/info/exclude"
mkdir -p "$(dirname "$EXCLUDE")"
touch "$EXCLUDE"

ARTIFACTS=("docs/feature/" "docs/evolution/" "HANDOFF.md" ".nwave/")

added=0
for p in "${ARTIFACTS[@]}"; do
  if ! grep -qxF "$p" "$EXCLUDE"; then
    echo "$p" >> "$EXCLUDE"
    say "excluded: $p"
    added=$((added + 1))
  fi
done
[ "$added" -eq 0 ] && say "already guarded: nothing to add"

# Warn about artifact paths the repo already tracks — exclude can't hide those.
tracked="$(git ls-files -- "${ARTIFACTS[@]}" 2>/dev/null || true)"
if [ -n "$tracked" ]; then
  echo ""
  echo "WARNING: these nWave artifact paths are ALREADY TRACKED by this repo."
  echo "The exclude list does not untrack them. Talk to the team before touching:"
  echo "$tracked" | sed 's/^/  /'
fi

say ""
say "done: nWave artifacts are local-only in $TOPLEVEL"
