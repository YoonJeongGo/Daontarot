#!/usr/bin/env bash
# Retry the verification command while preserving failures through tee.
# Arguments override the command so local regression tests can use fake checks
# without invoking verify-security.sh, psql, or any database connection.
set -euo pipefail

MAX_ATTEMPTS="${MAX_ATTEMPTS:-3}"
RETRY_DELAY_SECONDS="${RETRY_DELAY_SECONDS:-10}"
VERIFY_OUTPUT_LOG="${VERIFY_OUTPUT_LOG:-/tmp/verify-output.log}"
if [[ ! "$MAX_ATTEMPTS" =~ ^[1-9][0-9]*$ ]] ||
   [[ ! "$RETRY_DELAY_SECONDS" =~ ^[0-9]+([.][0-9]+)?$ ]]; then
  echo "ERROR: MAX_ATTEMPTS must be a positive integer and RETRY_DELAY_SECONDS nonnegative." >&2
  exit 2
fi

if [ "$#" -gt 0 ]; then
  command=("$@")
else
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  command=(bash "$SCRIPT_DIR/verify-security.sh")
fi

record_result() {
  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    echo "attempts=${attempt}" >> "$GITHUB_OUTPUT"
    echo "status=$1" >> "$GITHUB_OUTPUT"
  fi
}

attempt=1
: > "$VERIFY_OUTPUT_LOG"
while : ; do
  echo "::group::Schema + security verification attempt ${attempt}/${MAX_ATTEMPTS}"
  if "${command[@]}" 2>&1 | tee -a "$VERIFY_OUTPUT_LOG"; then
    echo "::endgroup::"
    echo "Security verification succeeded on attempt ${attempt}."
    if [ "$attempt" -gt 1 ]; then
      record_result recovered
    else
      record_result succeeded
    fi
    exit 0
  else
    # Capture the pipeline status inside else. After fi, a false if with no
    # else returns zero and would incorrectly turn exhausted retries green.
    status=$?
  fi
  echo "::endgroup::"
  echo "Attempt ${attempt} failed (exit ${status})."
  if [ "$attempt" -ge "$MAX_ATTEMPTS" ]; then
    echo "Exhausted ${MAX_ATTEMPTS} attempts."
    record_result failed
    exit "$status"
  fi
  attempt=$((attempt + 1))
  echo "Retrying in ${RETRY_DELAY_SECONDS}s..."
  sleep "$RETRY_DELAY_SECONDS"
done
