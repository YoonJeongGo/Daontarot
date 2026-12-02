#!/usr/bin/env bash
# Run security verification SQL against SUPABASE_DB_URL.
# Exits non-zero (and prints the failed assertion) if any check fails.
set -euo pipefail

if [[ -z "${SUPABASE_DB_URL:-}" ]]; then
  echo "ERROR: SUPABASE_DB_URL is not set" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# When running in CI, capture the schema-diff output to a file we can upload
# as a workflow artifact, and emit a pointer to it in the failure logs so
# the link is obvious from the run summary.
ARTIFACT_DIR="${SCHEMA_DIFF_ARTIFACT_DIR:-${RUNNER_TEMP:-/tmp}/schema-diff}"
mkdir -p "$ARTIFACT_DIR"
SCHEMA_DIFF_FILE="$ARTIFACT_DIR/schema-diff.log"
GUIDANCE_FILE="$ARTIFACT_DIR/migration-guidance.md"
: > "$SCHEMA_DIFF_FILE"

# Always expose the artifact dir to subsequent workflow steps.
if [ -n "${GITHUB_ENV:-}" ]; then
  echo "SCHEMA_DIFF_ARTIFACT_DIR=$ARTIFACT_DIR" >> "$GITHUB_ENV"
fi

# Schema freshness first: fail fast if migrations are out of date so the
# RLS assertions below aren't evaluated against a stale schema.
set +e
psql "$SUPABASE_DB_URL" \
  --set ON_ERROR_STOP=1 \
  --no-psqlrc \
  --quiet \
  -f "$SCRIPT_DIR/verify-schema.sql" 2>&1 | tee "$SCHEMA_DIFF_FILE"
schema_status=${PIPESTATUS[0]}
set -e

if [ "$schema_status" -ne 0 ]; then
  # Extract the diff / "Migrations to apply" guidance into a standalone
  # markdown file for the artifact bundle.
  {
    echo "# Schema freshness check failed"
    echo
    echo "Repo: ${GITHUB_REPOSITORY:-local}"
    echo "Commit: ${GITHUB_SHA:-local}"
    echo "Run: ${GITHUB_SERVER_URL:-}/${GITHUB_REPOSITORY:-}/actions/runs/${GITHUB_RUN_ID:-local}"
    echo
    echo "## How to fix"
    echo
    echo "1. Inspect the diff and \"Migrations to apply\" list below."
    echo "2. Apply the listed migration file(s) to the target database, e.g.:"
    echo
    echo "   \`\`\`bash"
    echo "   supabase db push"
    echo "   \`\`\`"
    echo
    echo "3. Re-run the workflow."
    echo
    echo "## Diff output"
    echo
    echo '```'
    cat "$SCHEMA_DIFF_FILE"
    echo '```'
  } > "$GUIDANCE_FILE"

  echo
  echo "::error::Schema freshness check failed. See uploaded CI artifact 'schema-diff' for the full diff and migration guidance."
  if [ -n "${GITHUB_SERVER_URL:-}" ] && [ -n "${GITHUB_REPOSITORY:-}" ] && [ -n "${GITHUB_RUN_ID:-}" ]; then
    echo "Artifact will be available on this run: ${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}#artifacts"
  fi
  echo "Local artifact paths:"
  echo "  - $SCHEMA_DIFF_FILE"
  echo "  - $GUIDANCE_FILE"
  # Surface artifact dir to the workflow for the upload step.
  if [ -n "${GITHUB_ENV:-}" ]; then
    echo "SCHEMA_DIFF_ARTIFACT_DIR=$ARTIFACT_DIR" >> "$GITHUB_ENV"
  fi
  exit "$schema_status"
fi

echo "✅ Schema freshness verification passed"

psql "$SUPABASE_DB_URL" \
  --set ON_ERROR_STOP=1 \
  --no-psqlrc \
  --quiet \
  -f "$SCRIPT_DIR/verify-security.sql"

echo "✅ Security verification passed"