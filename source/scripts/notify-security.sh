#!/usr/bin/env bash
# Unified notification builder for the security-verify workflow.
#
# Emits two artifacts to $GITHUB_OUTPUT (when set) and to stdout:
#   - payload: a single JSON document used for Slack, generic webhook, and as
#     the canonical machine-readable representation of this notification.
#   - body:    a Markdown document used for the PR comment.
#
# All three statuses (succeeded, recovered, failed) share the same field set
# so downstream consumers can rely on a stable shape.
#
# Required env:
#   STATUS              one of: succeeded | recovered | failed
#   ATTEMPTS            integer, attempts taken by the verify step
#   MAX_ATTEMPTS        integer, configured retry budget
#   GITHUB_REPOSITORY   provided by GitHub Actions
#   GITHUB_SHA          provided by GitHub Actions
#   GITHUB_RUN_ID       provided by GitHub Actions
#   GITHUB_SERVER_URL   provided by GitHub Actions
#   GITHUB_WORKFLOW     provided by GitHub Actions
#   GITHUB_EVENT_NAME   provided by GitHub Actions
# Optional env:
#   LOG_FILE            path to a log file; last 50 lines are embedded into the
#                       Markdown body and the JSON `log_tail` field.
#   NOTIFY_BODY_MAX     max char length of `body_short` sent to Slack/webhook;
#                       defaults to 2800. The full `body` is always preserved.

set -euo pipefail

: "${STATUS:?STATUS is required}"
: "${ATTEMPTS:?ATTEMPTS is required}"
: "${MAX_ATTEMPTS:?MAX_ATTEMPTS is required}"
: "${NOTIFY_BODY_MAX:=2800}"
: "${GITHUB_REPOSITORY:?}"
: "${GITHUB_SHA:?}"
: "${GITHUB_RUN_ID:?}"
: "${GITHUB_SERVER_URL:?}"
: "${GITHUB_WORKFLOW:?}"
: "${GITHUB_EVENT_NAME:?}"

case "$STATUS" in
  succeeded) icon="✅"; headline="Security verification succeeded" ;;
  recovered) icon="♻️"; headline="Security verification recovered after retry" ;;
  failed)    icon="🚨"; headline="Security verification failed" ;;
  *) echo "Unknown STATUS: $STATUS" >&2; exit 2 ;;
esac

short_sha="${GITHUB_SHA::7}"
run_url="${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}"
log_tail=""
if [ -n "${LOG_FILE:-}" ] && [ -f "${LOG_FILE}" ]; then
  log_tail="$(tail -n 50 "${LOG_FILE}" || true)"
fi

body="$(cat <<MD
${icon} **${headline}** (attempt ${ATTEMPTS}/${MAX_ATTEMPTS})

- Workflow: \`${GITHUB_WORKFLOW}\`
- Event: \`${GITHUB_EVENT_NAME}\`
- Run: ${run_url}
- Commit: \`${GITHUB_SHA}\`
MD
)"

if [ -n "$log_tail" ]; then
  body="${body}

<details><summary>Output (last 50 lines)</summary>

\`\`\`
${log_tail}
\`\`\`

</details>"
fi

# Build a length-limited variant for chat sinks (Slack, generic webhook) which
# typically reject very large payloads. The full `body` is still kept in the
# payload for consumers that can handle it (e.g. PR comments).
body_len=${#body}
if [ "$body_len" -gt "$NOTIFY_BODY_MAX" ]; then
  # Reserve room for the truncation marker.
  marker_template="… (truncated %d/%d chars; see run for full output: %s)"
  # Render once to know its length, then re-render with the actual cut size.
  marker="$(printf "$marker_template" "$NOTIFY_BODY_MAX" "$body_len" "$run_url")"
  keep=$(( NOTIFY_BODY_MAX - ${#marker} - 1 ))
  if [ "$keep" -lt 1 ]; then keep=1; fi
  body_short="$(printf '%s\n\n%s' "${body:0:$keep}" "$marker")"
  body_truncated=true
else
  body_short="$body"
  body_truncated=false
fi

payload="$(jq -n \
  --arg status       "$STATUS" \
  --arg check        "security-verify" \
  --arg headline     "$headline" \
  --arg icon         "$icon" \
  --arg repo         "$GITHUB_REPOSITORY" \
  --arg sha          "$GITHUB_SHA" \
  --arg short_sha    "$short_sha" \
  --arg workflow     "$GITHUB_WORKFLOW" \
  --arg event        "$GITHUB_EVENT_NAME" \
  --arg run_url      "$run_url" \
  --arg attempts     "$ATTEMPTS" \
  --arg max_attempts "$MAX_ATTEMPTS" \
  --arg log_tail     "$log_tail" \
  --arg text         "${icon} ${headline} for ${GITHUB_REPOSITORY}@${short_sha} (attempt ${ATTEMPTS}/${MAX_ATTEMPTS}). Run: ${run_url}" \
  --arg body         "$body" \
  --arg body_short   "$body_short" \
  --argjson body_truncated "$body_truncated" \
  --arg body_len     "$body_len" \
  --arg body_max     "$NOTIFY_BODY_MAX" \
  '{
     status:       $status,
     check:        $check,
     headline:     $headline,
     icon:         $icon,
     repo:         $repo,
     sha:          $sha,
     short_sha:    $short_sha,
     workflow:     $workflow,
     event:        $event,
     run_url:      $run_url,
     attempts:     ($attempts|tonumber),
     max_attempts: ($max_attempts|tonumber),
     text:         $text,
     body:         $body,
     body_short:   $body_short,
     body_truncated: $body_truncated,
     body_length:  ($body_len|tonumber),
     body_max:     ($body_max|tonumber),
     log_tail:     $log_tail
   }')"

emit() {
  local key="$1" value="$2"
  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    {
      printf '%s<<NOTIFY_EOF\n' "$key"
      printf '%s\n' "$value"
      printf 'NOTIFY_EOF\n'
    } >> "$GITHUB_OUTPUT"
  fi
}

emit payload "$payload"
emit body    "$body"
emit body_short "$body_short"

printf '%s\n' "$payload"