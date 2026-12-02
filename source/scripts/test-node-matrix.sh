#!/usr/bin/env bash
# Run the clock-drift + concurrency a11y metric tests against multiple Node.js
# runtimes to prove timing and atomic file-writing behaviour is consistent.
#
# Usage: scripts/test-node-matrix.sh [/path/to/node ...]
# Defaults to $A11Y_NODE_BINS (space separated) or the `node` on PATH.
set -uo pipefail

FILES=(
  src/test/a11y-quarantine-metrics-clock-drift.test.ts
  src/test/a11y-quarantine-metrics-concurrency.test.ts
  src/test/a11y-quarantine-metrics-kill.test.ts
  src/test/a11y-quarantine-metrics-filesystem.test.ts
  src/test/a11y-quarantine-metrics-enospc.test.ts
  src/test/a11y-quarantine-metrics-corrupt-tmp.test.ts
  src/test/a11y-quarantine-metrics-startup-sweep.test.ts
)

BINS=("$@")
if [ ${#BINS[@]} -eq 0 ]; then
  # shellcheck disable=SC2206
  BINS=(${A11Y_NODE_BINS:-node})
fi

status=0
for bin in "${BINS[@]}"; do
  ver="$("$bin" -v 2>/dev/null || echo "missing")"
  echo "=== node matrix: $bin ($ver) ==="
  if [ "$ver" = "missing" ]; then
    echo "  failed: binary not runnable"
    status=1
    continue
  fi
  A11Y_TEST_NODE_BIN="$bin" "$bin" node_modules/vitest/vitest.mjs run "${FILES[@]}" || status=1
done
exit $status
