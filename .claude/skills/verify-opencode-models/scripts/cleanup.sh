#!/usr/bin/env bash
# Tears down what drive.mjs started: processes bound to a verification user-data dir
# and the scratch dirs. Never touches the user's own VS Code windows, never deletes
# .verify-artifacts/ (the evidence).
#   cleanup.sh            # every verification run
#   cleanup.sh <run-id>   # one run
set -uo pipefail
ROOT="${VERIFY_SCRATCH:-/tmp/vom}"
TARGET="$ROOT/${1:-}"

# Match only processes started with a --user-data-dir inside our scratch root.
pids=$(pgrep -f -- "--user-data-dir=$TARGET" || true)
if [ -n "$pids" ]; then
  echo "stopping: $(echo $pids | tr '\n' ' ')"
  kill $pids 2>/dev/null; sleep 2
  pids=$(pgrep -f -- "--user-data-dir=$TARGET" || true)
  [ -n "$pids" ] && kill -9 $pids 2>/dev/null
fi

if [ -n "${1:-}" ]; then rm -rf "$TARGET"; else rm -rf "$ROOT"; fi
echo "removed scratch: $TARGET"
REPO="$(cd "$(dirname "$0")/../../../.." && pwd)"
echo "evidence kept:  $REPO/.verify-artifacts/"
