#!/usr/bin/env node
/**
 * Selects which axe (`*.a11y.test.tsx`) suites to run based on files
 * changed since a base git ref. Used by the scheduled workflow so daily/
 * weekly runs only re-check routes that actually moved.
 *
 * Selection rules (union):
 *  1. Any changed `*.a11y.test.{ts,tsx}` file runs directly.
 *  2. For every changed source file under `src/`, if a sibling
 *     `<name>.a11y.test.tsx` exists, it runs. Example:
 *     `src/routes/login.tsx` → `src/routes/login.a11y.test.tsx`.
 *  3. Changed snapshot files under `__snapshots__/` pull in the test
 *     they belong to. If the owning test is itself an a11y suite, it
 *     runs directly. Otherwise the owning test name is fed through the
 *     same sibling-mapping as a regular source change so any related
 *     `*.a11y.test.tsx` (matching the base module or the stripped test
 *     variant, e.g. `foo.e2e-bar.test.tsx.snap` → `foo.a11y.test.tsx`)
 *     is picked up instead of being silently skipped.
 *
 * Base ref resolution order:
 *  - `A11Y_BASE_REF` env var (explicit override)
 *  - `--merge-base` flag / `A11Y_USE_MERGE_BASE=1`: resolves base to
 *    `git merge-base <ref> HEAD` where `<ref>` is
 *    `A11Y_MERGE_BASE_REF` || `A11Y_BASE_REF` || `origin/main`
 *    (falls back to `origin/master`, `main`, `master`). This shields the
 *    selection + cache from a stale/incorrect base input.
 *  - `GITHUB_EVENT_NAME=schedule`:
 *      weekly cron (`0 0 * * 1`) → `HEAD~ … 7 days ago`
 *      otherwise                → `HEAD @ 1 day ago`
 *  - fallback: `HEAD~1`
 *
 * Exits 0 with a "no changes" note if nothing matches, so scheduled runs
 * stay green when there is genuinely nothing to re-check. If changes were
 * detected but no sibling a11y suite could be resolved (e.g. a snapshot
 * whose owning test has no related a11y test), the full suite runs by
 * default so nothing is silently skipped. Pass `--fallback-full` to also
 * run the full suite when there are genuinely no changes at all.
 *
 * Priority short-cut: when many files change (e.g. a large refactor or
 * dependency bump), only changes in directories that commonly affect UI
 * (`src/components`, `src/routes`, `src/lib`, `src/hooks`) plus changed
 * a11y tests and snapshots are scanned. This avoids wasting CI time on
 * unrelated files (config, docs, scripts, etc.) while still falling back
 * to the full suite when a priority change has no clear a11y sibling.
 *
 * Env customization (all optional):
 *  - `A11Y_PRIORITY_DIRS`   comma/newline-separated directory allowlist
 *                           used when the many-changes short-cut kicks in.
 *                           Overrides the default UI dir list.
 *  - `A11Y_IGNORE_PATTERNS` comma/newline-separated glob-ish patterns
 *                           (`*` = any run of non-`/` chars, `**` = any
 *                           run incl. `/`). Matching files are dropped
 *                           from the changed-file list before any other
 *                           rule runs — useful for excluding docs,
 *                           generated files, etc.
 *  - `A11Y_MANY_CHANGES_THRESHOLD` integer; changes above this count
 *                           trigger the priority-dir short-cut.
 *  - `--dry-run` / `A11Y_METRICS_DRY_RUN=1`  print the webhook payload
 *                           (per-run or aggregated batch) to the workflow
 *                           logs instead of sending the HTTP request.
 *  - `A11Y_METRICS_WEBHOOK_LOG_RESPONSE=1`  log the webhook response
 *                           status code and body after sending (truncated
 *                           to `A11Y_METRICS_WEBHOOK_LOG_RESPONSE_MAX_BYTES`,
 *                           default 4 KB). Helps diagnose endpoint failures.
 *  - `--dump-batch` / `A11Y_METRICS_DUMP_BATCH=1`  during `--flush-metrics`,
 *                           print the raw batch NDJSON contents (one line per
 *                           batched run) to the logs before aggregating.
 *                           Limited to `A11Y_METRICS_DUMP_BATCH_MAX_LINES`
 *                           (default 200) lines and
 *                           `A11Y_METRICS_DUMP_BATCH_MAX_BYTES` (default 64 KB).
 *  - `A11Y_METRICS_BATCH_INVALID_LOG`  path for the invalid-line log written
 *                           during `--flush-metrics` schema validation
 *                           (default `<BATCH_FILE>.invalid.log`). Every line
 *                           that is not valid JSON or fails the payload
 *                           schema check is appended there with its line
 *                           number and reason, and excluded from the
 *                           aggregated webhook payload.
 *  - `A11Y_METRICS_BATCH_STRICT=1`  abort the flush (exit 1) when any batch
 *                           line fails validation instead of skipping it.
 *  - `A11Y_METRICS_BATCH_QUARANTINE_FILE`  path of the NDJSON quarantine file
 *                           holding the *raw* invalid lines (default
 *                           `<BATCH_FILE>.invalid.ndjson`). Each entry is a
 *                           JSON object `{ ts, batchFile, lineNo, reasons,
 *                           raw }` so failed lines can be inspected and
 *                           re-processed later. Set to `off` to disable.
 *  - `A11Y_METRICS_QUARANTINE_RETENTION_DAYS`  retention window (in days,
 *                           default 14, fractional allowed) for quarantine
 *                           NDJSON files. Files whose mtime is older than
 *                           the window are deleted automatically before a
 *                           `--flush-metrics` write, or on demand via
 *                           `--prune-quarantine`. Set to `0` to keep files
 *                           forever (no automatic deletion).
 *  - `--prune-quarantine`   run the quarantine retention cleanup and exit
 *                           without sending or selecting anything.
 *  - `A11Y_METRICS_HASH_INDEX_FILE`  path of the persistent dedupe hash index
 *                           (default `<quarantine>.hashindex.json`). It stores
 *                           `{ rawHash, entryKey, ts }` records so duplicates
 *                           are still detected after the quarantine NDJSON was
 *                           pruned/rotated. Set to `off` to disable it.
 *  - `A11Y_METRICS_HASH_INDEX_RETENTION_DAYS`  retention window (in days,
 *                           default 30, fractional allowed) for hash index
 *                           records. Records older than the window are dropped
 *                           automatically whenever the index is read/written,
 *                           or on demand via `--prune-hash-index`. Set to `0`
 *                           to keep records forever.
 *  - `--prune-hash-index`   run the hash-index retention cleanup and exit.
 *  - `A11Y_METRICS_HASH_INDEX_EXPIRY_POLICY` / `--hash-index-expiry-policy=`
 *    what to do with a line whose hash record expired: `requarantine`
 *    (default) quarantines it again, `revalidate` re-runs schema validation
 *    and appends now-valid lines back to the batch as `recovered`.
 *  - `--reprocess-quarantine` / `A11Y_METRICS_REPROCESS_QUARANTINE=1`
 *                           re-read the quarantine NDJSON, re-validate every
 *                           stored raw line, append the now-valid ones back to
 *                           the batch file (so the next `--flush-metrics`
 *                           aggregates them) and rewrite the quarantine with
 *                           only the still-invalid entries. Combined with
 *                           `--flush-metrics` it runs before aggregation; used
 *                           alone it is a terminal maintenance invocation.
 *                           `A11Y_METRICS_REPROCESS_QUARANTINE_FILE` overrides
 *                           the quarantine path to read.
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  readdirSync,
  statSync,
  unlinkSync,
  renameSync,
  rmSync,
} from "node:fs";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";

const args = new Set(process.argv.slice(2));
const fallbackFull = args.has("--fallback-full");
const noCache = args.has("--no-cache") || process.env.A11Y_NO_CACHE === "1";
const useMergeBase = args.has("--merge-base") || process.env.A11Y_USE_MERGE_BASE === "1";
const flushMetrics = args.has("--flush-metrics");
const dryRun = args.has("--dry-run") || process.env.A11Y_METRICS_DRY_RUN === "1";
const dumpBatch = args.has("--dump-batch") || process.env.A11Y_METRICS_DUMP_BATCH === "1";
const pruneQuarantineOnly = args.has("--prune-quarantine");
const pruneHashIndexOnly = args.has("--prune-hash-index");
const sweepTmpOnly = args.has("--sweep-tmp");
const reprocessQuarantine =
  args.has("--reprocess-quarantine") || process.env.A11Y_METRICS_REPROCESS_QUARANTINE === "1";
const CACHE_DIR = process.env.A11Y_CACHE_DIR ?? "node_modules/.cache/a11y-changed";

// Batching: when enabled, `postMetricsWebhook` appends each run's payload
// to an NDJSON file instead of POSTing per invocation. A final
// `--flush-metrics` invocation reads the file and sends ONE aggregated
// request. Enable by setting `A11Y_METRICS_BATCH_FILE` (explicit path) or
// `A11Y_METRICS_BATCH=1` (uses `<CACHE_DIR>/_metrics-batch.ndjson`).
const BATCH_FILE = (() => {
  const explicit = process.env.A11Y_METRICS_BATCH_FILE;
  if (explicit) return explicit;
  if (process.env.A11Y_METRICS_BATCH === "1") return path.join(CACHE_DIR, "_metrics-batch.ndjson");
  return "";
})();

// Cache eviction knobs. Entries older than `MAX_AGE_MS` are deleted; if
// the surviving set is still larger than `MAX_ENTRIES`, oldest-first
// entries are dropped until the count fits. Both are overridable via
// env vars so CI can tune retention without a code change. Set either
// to `0` to disable that particular limit.
const CACHE_MAX_AGE_DAYS = (() => {
  const raw = process.env.A11Y_CACHE_MAX_AGE_DAYS;
  const n = raw != null ? Number.parseFloat(raw) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : 14;
})();
const CACHE_MAX_ENTRIES = (() => {
  const raw = process.env.A11Y_CACHE_MAX_ENTRIES;
  const n = raw != null ? Number.parseInt(raw, 10) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : 50;
})();
const CACHE_MAX_AGE_MS = CACHE_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;

function pruneCache() {
  if (noCache || !existsSync(CACHE_DIR)) return;
  let entries;
  try {
    entries = readdirSync(CACHE_DIR)
      .filter((f) => f.endsWith(".json"))
      .map((f) => {
        const full = path.join(CACHE_DIR, f);
        try {
          return { full, mtime: statSync(full).mtimeMs };
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch (err) {
    console.log(`[a11y-changed] cache prune scan failed: ${err.message}`);
    return;
  }
  const now = Date.now();
  let removed = 0;
  if (CACHE_MAX_AGE_MS > 0) {
    entries = entries.filter((e) => {
      if (now - e.mtime > CACHE_MAX_AGE_MS) {
        try {
          unlinkSync(e.full);
          removed++;
        } catch {
          /* ignore */
        }
        return false;
      }
      return true;
    });
  }
  if (CACHE_MAX_ENTRIES > 0 && entries.length > CACHE_MAX_ENTRIES) {
    entries.sort((a, b) => a.mtime - b.mtime);
    const excess = entries.length - CACHE_MAX_ENTRIES;
    for (let i = 0; i < excess; i++) {
      try {
        unlinkSync(entries[i].full);
        removed++;
      } catch {
        /* ignore */
      }
    }
  }
  if (removed > 0) {
    console.log(`[a11y-changed] pruned ${removed} stale cache entr${removed === 1 ? "y" : "ies"}`);
  }
}

function parseList(raw) {
  if (!raw) return [];
  return raw
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

// When many files change, only scan these directories plus changed a11y
// tests and snapshot files. Tuned to keep the daily/weekly a11y runs fast
// without silently skipping actual UI changes. Overridable via
// `A11Y_PRIORITY_DIRS`.
const DEFAULT_PRIORITY_DIRS = ["src/components", "src/routes", "src/lib", "src/hooks"];
const PRIORITY_DIRS = (() => {
  const parsed = parseList(process.env.A11Y_PRIORITY_DIRS);
  return (parsed.length ? parsed : DEFAULT_PRIORITY_DIRS).map((d) => d.replace(/\/+$/, ""));
})();
const MANY_CHANGES_THRESHOLD = (() => {
  const raw = process.env.A11Y_MANY_CHANGES_THRESHOLD;
  const n = raw ? Number.parseInt(raw, 10) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : 20;
})();

// Glob-ish patterns applied before any selection. `*` matches any run of
// non-`/` chars; `**` matches across path separators. Everything else is
// treated literally.
const IGNORE_PATTERNS = parseList(process.env.A11Y_IGNORE_PATTERNS);
const IGNORE_REGEXES = IGNORE_PATTERNS.map((pattern) => {
  let re = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "*") {
      if (pattern[i + 1] === "*") {
        re += ".*";
        i++;
      } else {
        re += "[^/]*";
      }
    } else if (/[.+?^${}()|[\]\\]/.test(c)) {
      re += `\\${c}`;
    } else {
      re += c;
    }
  }
  return new RegExp(`^${re}$`);
});

function isIgnored(file) {
  return IGNORE_REGEXES.some((re) => re.test(file));
}

function git(...a) {
  return execFileSync("git", a, { encoding: "utf8" }).trim();
}

function resolveBase() {
  // Optional merge-base mode: pick the common ancestor of HEAD and a
  // long-lived integration branch (default `origin/main`, override via
  // `A11Y_MERGE_BASE_REF`). This makes the change-set stable even when
  // the caller passes a stale/incorrect explicit base — force-pushed
  // upstream, moved branch tip, wrong SHA copy-pasted, etc. — which
  // would otherwise inflate the diff and bust the cache.
  if (useMergeBase) {
    const ref = process.env.A11Y_MERGE_BASE_REF || process.env.A11Y_BASE_REF || "origin/main";
    const candidates = [ref];
    // Sensible fallbacks if the primary ref does not exist locally
    // (e.g. shallow clones without `origin/main`).
    if (ref === "origin/main") candidates.push("origin/master", "main", "master");
    for (const candidate of candidates) {
      try {
        const mb = git("merge-base", candidate, "HEAD");
        if (mb) {
          console.log(`[a11y-changed] merge-base(${candidate}, HEAD) = ${mb.slice(0, 7)}`);
          mergeBaseInfo = { requestedRef: ref, resolvedRef: candidate, sha: mb };
          return mb;
        }
      } catch {
        /* try next candidate */
      }
    }
    console.log("[a11y-changed] merge-base mode requested but no ref resolved → falling back");
  }
  if (process.env.A11Y_BASE_REF) return process.env.A11Y_BASE_REF;
  const cron = process.env.A11Y_CRON ?? "";
  if (process.env.GITHUB_EVENT_NAME === "schedule") {
    const weekly = cron.trim() === "0 0 * * 1";
    const since = weekly ? "7 days ago" : "1 day ago";
    try {
      const sha = git("rev-list", "-1", `--before=${since}`, "HEAD");
      if (sha) return sha;
    } catch {
      /* fall through */
    }
  }
  try {
    return git("rev-parse", "HEAD~1");
  } catch {
    return git("rev-parse", "HEAD");
  }
}

// ---------------------------------------------------------------------------
// Cache hit-rate metrics
//
// Tracks per-run outcome and rolls it into a persistent counter file at
// `<CACHE_DIR>/_metrics.json` so CI can graph hit-rate over time without
// scraping logs. Each run also emits:
//   - a `[a11y-changed] metrics …` log line
//   - a `cache_outcome=…` line to `$GITHUB_OUTPUT` (per-run outcome)
//   - a Markdown table appended to `$GITHUB_STEP_SUMMARY` (cumulative)
// Outcomes:
//   hit-skip | hit-full | hit-selected  → cache reused
//   miss-skip | miss-full | miss-selected → recomputed (cold or stale)
//   mismatch  → identity check rejected the cached entry
//   stale    → cached selection referenced files that no longer exist
//   disabled → cache turned off via --no-cache / A11Y_NO_CACHE / no git
// The `hit-*` outcomes count as cache hits; everything else is a miss for
// hit-rate purposes (mismatch/stale are broken out separately so a spike
// in false-invalidations is visible).
// ---------------------------------------------------------------------------
const METRICS_FILE = path.join(CACHE_DIR, "_metrics.json");
const HIT_OUTCOMES = new Set(["hit-skip", "hit-full", "hit-selected"]);
let metricsRecorded = false;

function loadMetrics() {
  try {
    return JSON.parse(readFileSync(METRICS_FILE, "utf8"));
  } catch {
    return {
      totalRuns: 0,
      hits: 0,
      misses: 0,
      outcomes: {},
      firstRunAt: null,
      lastRunAt: null,
      v: 1,
    };
  }
}

function recordOutcome(outcome) {
  if (metricsRecorded) return;
  metricsRecorded = true;
  const stats = loadMetrics();
  stats.totalRuns = (stats.totalRuns || 0) + 1;
  stats.outcomes[outcome] = (stats.outcomes[outcome] || 0) + 1;
  if (HIT_OUTCOMES.has(outcome)) stats.hits += 1;
  else stats.misses += 1;
  const now = new Date().toISOString();
  stats.firstRunAt = stats.firstRunAt || now;
  stats.lastRunAt = now;
  stats.v = 1;

  const hitRate = stats.totalRuns > 0 ? (stats.hits / stats.totalRuns) * 100 : 0;
  const hitRateStr = hitRate.toFixed(1);

  console.log(
    `[a11y-changed] metrics outcome=${outcome} hits=${stats.hits}/${stats.totalRuns} (${hitRateStr}%) misses=${stats.misses}`,
  );

  if (!noCache && cacheFile) {
    try {
      mkdirSync(CACHE_DIR, { recursive: true });
      writeFileSync(METRICS_FILE, JSON.stringify(stats, null, 2));
    } catch (err) {
      console.log(`[a11y-changed] metrics write failed: ${err.message}`);
    }
  }

  // Per-run outcome for downstream steps (e.g. dashboards, alerts).
  const ghOutput = process.env.GITHUB_OUTPUT;
  if (ghOutput) {
    try {
      const line =
        `cache_outcome=${outcome}\n` +
        `cache_hit=${HIT_OUTCOMES.has(outcome) ? "true" : "false"}\n` +
        `cache_hit_rate=${hitRateStr}\n` +
        `cache_total_runs=${stats.totalRuns}\n`;
      writeFileSync(ghOutput, line, { flag: "a" });
    } catch (err) {
      console.log(`[a11y-changed] GITHUB_OUTPUT write failed: ${err.message}`);
    }
  }

  // Cumulative view on the workflow run summary page.
  const ghSummary = process.env.GITHUB_STEP_SUMMARY;
  if (ghSummary) {
    try {
      const rows = Object.entries(stats.outcomes)
        .sort(([, a], [, b]) => b - a)
        .map(([k, v]) => `| \`${k}\` | ${v} |`)
        .join("\n");
      const md =
        `\n### a11y-changed cache\n\n` +
        `- **This run:** \`${outcome}\`\n` +
        `- **Hit rate:** ${hitRateStr}% (${stats.hits}/${stats.totalRuns})\n` +
        `- **Misses:** ${stats.misses}\n` +
        `- **Since:** ${stats.firstRunAt}\n\n` +
        `| Outcome | Count |\n| --- | ---: |\n${rows}\n`;
      writeFileSync(ghSummary, md, { flag: "a" });
    } catch (err) {
      console.log(`[a11y-changed] GITHUB_STEP_SUMMARY write failed: ${err.message}`);
    }
  }

  postMetricsWebhook({ outcome, stats, hitRate });
}

/**
 * POST run metrics to an external dashboard endpoint for longitudinal
 * monitoring outside GitHub Actions. Enabled by setting
 * `A11Y_METRICS_WEBHOOK_URL`. Optional knobs:
 *  - `A11Y_METRICS_WEBHOOK_TOKEN` → sent as `Authorization: Bearer <token>`
 *  - `A11Y_METRICS_WEBHOOK_HEADER` → extra header, e.g. `X-Api-Key: abc123`
 *  - `A11Y_METRICS_WEBHOOK_TIMEOUT_MS` (default 3000)
 *
 * Uses a synchronous `curl` call so the POST completes before
 * `runSelected`/`runFull` calls `process.exit`. Failures are logged and
 * never abort the run.
 */
function postMetricsWebhook({ outcome, stats, hitRate }) {
  const url = process.env.A11Y_METRICS_WEBHOOK_URL;
  if (!url) return;
  const payload = {
    source: "a11y-changed",
    v: 1,
    outcome,
    isHit: HIT_OUTCOMES.has(outcome),
    hitRate: Number(hitRate.toFixed(2)),
    hits: stats.hits,
    misses: stats.misses,
    totalRuns: stats.totalRuns,
    outcomes: stats.outcomes,
    firstRunAt: stats.firstRunAt,
    lastRunAt: stats.lastRunAt,
    branch: branch || null,
    baseSha: baseSha || null,
    headSha: headSha || null,
    useMergeBase,
    repo: process.env.GITHUB_REPOSITORY || null,
    runId: process.env.GITHUB_RUN_ID || null,
    runAttempt: process.env.GITHUB_RUN_ATTEMPT || null,
    workflow: process.env.GITHUB_WORKFLOW || null,
    eventName: process.env.GITHUB_EVENT_NAME || null,
    ts: new Date().toISOString(),
  };
  // Batching mode: append the payload to an NDJSON file and defer the
  // HTTP request to a final `--flush-metrics` invocation. This lets a
  // workflow with N cache checks emit ONE aggregated webhook instead of N.
  if (BATCH_FILE) {
    try {
      mkdirSync(path.dirname(BATCH_FILE), { recursive: true });
      writeFileSync(BATCH_FILE, JSON.stringify(payload) + "\n", { flag: "a" });
      console.log(
        `[a11y-changed] metrics batched → ${BATCH_FILE} (flush with --flush-metrics${dryRun ? " [dry-run]" : ""})`,
      );
    } catch (err) {
      console.log(`[a11y-changed] metrics batch write failed: ${err.message}`);
    }
    return;
  }
  postWebhookPayload(url, payload);
}

function webhookTimeoutMs() {
  const raw = process.env.A11Y_METRICS_WEBHOOK_TIMEOUT_MS;
  const n = raw ? Number.parseInt(raw, 10) : NaN;
  return Number.isFinite(n) && n > 0 ? n : 3000;
}

function webhookLogResponse() {
  return process.env.A11Y_METRICS_WEBHOOK_LOG_RESPONSE === "1";
}

function webhookLogResponseMaxBytes() {
  const raw = process.env.A11Y_METRICS_WEBHOOK_LOG_RESPONSE_MAX_BYTES;
  const n = raw ? Number.parseInt(raw, 10) : NaN;
  return Number.isFinite(n) && n > 0 ? n : 4096;
}

function truncateResponseBody(body, maxBytes) {
  const buf = Buffer.from(body, "utf8");
  if (buf.length <= maxBytes) return body;
  // Slice to max bytes, then decode safely (may end mid-codepoint, so re-encode from the
  // valid prefix and add an ellipsis marker).
  let valid = buf.slice(0, maxBytes).toString("utf8");
  // If the last byte(s) formed an incomplete multi-byte sequence, the replacement
  // character will appear; strip it and append the marker.
  valid = valid.replace(/\uFFFD$/, "");
  return valid + " … (truncated)";
}

function postWebhookPayload(url, payload) {
  if (dryRun) {
    console.log("[a11y-changed] metrics dry-run: would POST the following payload");
    console.log(JSON.stringify(payload, null, 2));
    return;
  }
  const timeoutMs = webhookTimeoutMs();
  const logResponse = webhookLogResponse();
  const responseMaxBytes = webhookLogResponseMaxBytes();
  const responseFile = logResponse
    ? path.join(
        os.tmpdir(),
        `a11y-webhook-res-${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`,
      )
    : null;
  const args = [
    "-sS",
    "-X",
    "POST",
    "--max-time",
    String(Math.ceil(timeoutMs / 1000)),
    "-H",
    "Content-Type: application/json",
    "-H",
    "User-Agent: a11y-changed-metrics/1",
  ];
  if (process.env.A11Y_METRICS_WEBHOOK_TOKEN) {
    args.push("-H", `Authorization: Bearer ${process.env.A11Y_METRICS_WEBHOOK_TOKEN}`);
  }
  if (process.env.A11Y_METRICS_WEBHOOK_HEADER) {
    args.push("-H", process.env.A11Y_METRICS_WEBHOOK_HEADER);
  }
  args.push("-w", "%{http_code}");
  args.push("-o", logResponse ? responseFile : "/dev/null");
  args.push("--data-binary", JSON.stringify(payload));
  args.push(url);
  try {
    const res = spawnSync("curl", args, {
      encoding: "utf8",
      timeout: timeoutMs + 500,
    });
    if (res.error) {
      console.log(`[a11y-changed] metrics webhook failed: ${res.error.message}`);
      return;
    }
    const code = (res.stdout || "").trim();
    const ok = /^2\d\d$/.test(code);
    console.log(`[a11y-changed] metrics webhook ${ok ? "sent" : "failed"} status=${code || "n/a"}`);
    if (logResponse) {
      try {
        if (responseFile && existsSync(responseFile)) {
          const body = readFileSync(responseFile, "utf8");
          const preview = truncateResponseBody(body, responseMaxBytes);
          console.log(`[a11y-changed] metrics webhook response body: ${preview}`);
        } else {
          console.log("[a11y-changed] metrics webhook response body: (empty)");
        }
      } catch (readErr) {
        console.log(`[a11y-changed] metrics webhook response body read failed: ${readErr.message}`);
      } finally {
        try {
          if (responseFile && existsSync(responseFile)) unlinkSync(responseFile);
        } catch {}
      }
    }
    if (!ok && res.stderr) {
      console.log(`[a11y-changed] metrics webhook stderr: ${res.stderr.trim()}`);
    }
  } catch (err) {
    console.log(`[a11y-changed] metrics webhook error: ${err.message}`);
    if (responseFile) {
      try {
        if (existsSync(responseFile)) unlinkSync(responseFile);
      } catch {}
    }
  }
}

/**
 * Read the NDJSON batch file, aggregate the accumulated per-run payloads,
 * POST a single request, and delete the file. Safe to invoke when no
 * batch file exists — it's a no-op then. Called by `--flush-metrics`.
 */
/**
 * Diagnostic dump of the raw batch NDJSON. Truncated by line count and
 * total bytes so a huge batch can't flood the workflow logs.
 */
function dumpBatchFile(raw) {
  const intEnv = (name, fallback) => {
    const n = Number.parseInt(process.env[name] ?? "", 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };
  const maxLines = intEnv("A11Y_METRICS_DUMP_BATCH_MAX_LINES", 200);
  const maxBytes = intEnv("A11Y_METRICS_DUMP_BATCH_MAX_BYTES", 64 * 1024);
  const lines = raw.split("\n").filter((l) => l.trim());
  const totalBytes = Buffer.byteLength(raw, "utf8");
  console.log(
    `[a11y-changed] --dump-batch: ${BATCH_FILE} (${lines.length} line(s), ${totalBytes} bytes)`,
  );
  let used = 0;
  let printed = 0;
  for (const line of lines.slice(0, maxLines)) {
    const size = Buffer.byteLength(line, "utf8");
    if (used + size > maxBytes) {
      console.log(
        `[a11y-changed] --dump-batch: byte limit (${maxBytes}) reached, output truncated`,
      );
      break;
    }
    used += size;
    printed += 1;
    console.log(`[a11y-changed] batch[${printed - 1}] ${line}`);
  }
  if (printed < lines.length && used <= maxBytes) {
    console.log(
      `[a11y-changed] --dump-batch: ${lines.length - printed} more line(s) omitted (limit ${maxLines})`,
    );
  }
}

/**
 * Minimal schema for a batched per-run metrics payload. Each entry is
 * `[key, validator, required]`. Unknown extra keys are allowed so the
 * payload can evolve without breaking older batches.
 */
const BATCH_LINE_SCHEMA = [
  ["source", (v) => v === "a11y-changed", true],
  ["outcome", (v) => typeof v === "string" && v.length > 0, true],
  ["isHit", (v) => typeof v === "boolean", true],
  ["ts", (v) => typeof v === "string" && !Number.isNaN(Date.parse(v)), true],
  ["hits", (v) => Number.isFinite(v) && v >= 0, false],
  ["misses", (v) => Number.isFinite(v) && v >= 0, false],
  ["totalRuns", (v) => Number.isFinite(v) && v >= 0, false],
  ["hitRate", (v) => Number.isFinite(v), false],
  ["outcomes", (v) => v !== null && typeof v === "object", false],
  ["branch", (v) => v === null || typeof v === "string", false],
  ["baseSha", (v) => v === null || typeof v === "string", false],
  ["headSha", (v) => v === null || typeof v === "string", false],
];

/**
 * Validate one parsed batch line. Returns an array of human-readable
 * problems (empty when the line is valid).
 */
function validateBatchPayload(obj) {
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) {
    return ["not a JSON object"];
  }
  const problems = [];
  for (const [key, check, required] of BATCH_LINE_SCHEMA) {
    const has = Object.prototype.hasOwnProperty.call(obj, key);
    if (!has) {
      if (required) problems.push(`missing required field "${key}"`);
      continue;
    }
    if (!check(obj[key])) {
      problems.push(`invalid value for "${key}": ${JSON.stringify(obj[key])}`);
    }
  }
  return problems;
}

/**
 * Split the raw NDJSON batch into valid run payloads and invalid records.
 * Invalid records keep the original line number and raw text so they can
 * be written to the diagnostics log.
 */
function validateBatchLines(raw) {
  const runs = [];
  const invalid = [];
  const lines = raw.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim()) continue;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch (err) {
      invalid.push({ lineNo: i + 1, raw: line, reasons: [`JSON parse error: ${err.message}`] });
      continue;
    }
    const problems = validateBatchPayload(parsed);
    if (problems.length > 0) {
      invalid.push({ lineNo: i + 1, raw: line, reasons: problems });
      continue;
    }
    runs.push(parsed);
  }
  return { runs, invalid };
}

/**
 * Append invalid batch lines to a dedicated log file and summarise them
 * in the workflow logs. Never throws — diagnostics must not break a flush.
 */
function writeInvalidLog(invalid) {
  const logPath = process.env.A11Y_METRICS_BATCH_INVALID_LOG || `${BATCH_FILE}.invalid.log`;
  const stamp = new Date().toISOString();
  const body = invalid
    .map((e) => `${stamp}\tline=${e.lineNo}\treasons=${e.reasons.join("; ")}\traw=${e.raw}`)
    .join("\n");
  console.log(
    `[a11y-changed] --flush-metrics: ${invalid.length} invalid batch line(s) skipped → ${logPath}`,
  );
  for (const e of invalid.slice(0, 10)) {
    console.log(`[a11y-changed]   line ${e.lineNo}: ${e.reasons.join("; ")}`);
  }
  if (invalid.length > 10) {
    console.log(`[a11y-changed]   ...and ${invalid.length - 10} more (see ${logPath})`);
  }
  try {
    mkdirSync(path.dirname(logPath), { recursive: true });
    writeFileSync(logPath, body + "\n", { flag: "a" });
  } catch (err) {
    console.log(`[a11y-changed] --flush-metrics: invalid-line log write failed: ${err.message}`);
  }
}

/**
 * Retention window for quarantine NDJSON files, in days. `0` disables the
 * automatic deletion entirely.
 */
const QUARANTINE_RETENTION_DAYS = (() => {
  const raw = process.env.A11Y_METRICS_QUARANTINE_RETENTION_DAYS;
  const n = raw != null ? Number.parseFloat(raw) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : 14;
})();

/**
 * Delete quarantine NDJSON files older than the retention window. Scans the
 * directory holding `targetPath` (default: the configured/derived quarantine
 * path) for `*.invalid.ndjson` siblings so rotated files are cleaned too.
 * Never throws.
 */
function pruneQuarantineFiles(targetPath) {
  if (QUARANTINE_RETENTION_DAYS === 0) return 0;
  const configured = process.env.A11Y_METRICS_BATCH_QUARANTINE_FILE;
  if (configured === "off") return 0;
  const base = targetPath || configured || (BATCH_FILE ? `${BATCH_FILE}.invalid.ndjson` : "");
  if (!base) return 0;
  const dir = path.dirname(base);
  if (!existsSync(dir)) return 0;
  const maxAgeMs = QUARANTINE_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  const cutoff = Date.now() - maxAgeMs;
  let removed = 0;
  try {
    for (const f of readdirSync(dir)) {
      if (!f.endsWith(".invalid.ndjson")) continue;
      const full = path.join(dir, f);
      try {
        if (statSync(full).mtimeMs >= cutoff) continue;
        unlinkSync(full);
        removed += 1;
        console.log(
          `[a11y-changed] quarantine retention: deleted ${full} (older than ${QUARANTINE_RETENTION_DAYS}d)`,
        );
      } catch {
        /* ignore individual file errors */
      }
    }
  } catch (err) {
    console.log(`[a11y-changed] quarantine prune scan failed: ${err.message}`);
  }
  return removed;
}

/**
 * Persist the raw invalid lines to a dedicated NDJSON quarantine file so they
 * can be re-processed later. Structured (one JSON object per line), unlike the
 * human-readable `.invalid.log`. Never throws.
 */
/** sha256 of a raw quarantined line. */
function rawHashOf(raw) {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

/** Identity of a (batchFile, lineNo, raw) triple. */
function entryKeyOf(batchFile, lineNo, rawHash) {
  return createHash("sha256")
    .update(`${batchFile}\u0000${lineNo}\u0000${rawHash}`, "utf8")
    .digest("hex");
}

/**
 * Read the existing quarantine file and collect the dedupe indexes
 * (`rawHash` set and `entryKey` set) of everything already stored.
 */

/**
 * Retention window (days) for persisted dedupe hash records. `0` keeps them
 * forever.
 */
const HASH_INDEX_RETENTION_DAYS = (() => {
  const raw = process.env.A11Y_METRICS_HASH_INDEX_RETENTION_DAYS;
  const n = raw != null ? Number.parseFloat(raw) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : 30;
})();

/** Resolve the hash-index path (or null when disabled). */
function hashIndexPath(quarantinePath) {
  const configured = process.env.A11Y_METRICS_HASH_INDEX_FILE;
  if (configured === "off") return null;
  if (configured) return configured;
  const base =
    quarantinePath ||
    process.env.A11Y_METRICS_BATCH_QUARANTINE_FILE ||
    (BATCH_FILE ? `${BATCH_FILE}.invalid.ndjson` : "");
  if (!base || base === "off") return null;
  return `${base}.hashindex.json`;
}

/**
 * Current time in ms. `A11Y_METRICS_NOW` (ISO string or epoch ms) overrides it
 * so TTL boundary behaviour can be asserted deterministically in tests.
 */
function elapsedMs(startedAt) {
  const d = performance.now() - startedAt;
  if (!Number.isFinite(d) || d < 0) return 0;
  return Math.round(d);
}

/**
 * Current time in ms. `A11Y_METRICS_NOW` (ISO string or epoch ms) overrides it
 * so TTL boundary behaviour can be asserted deterministically in tests.
 */
function nowMs() {
  const raw = process.env.A11Y_METRICS_NOW;
  if (raw) {
    const n = Number(raw);
    if (Number.isFinite(n) && raw.trim() !== "") return n;
    const t = Date.parse(raw);
    if (Number.isFinite(t)) return t;
  }
  return Date.now();
}

/**
 * Read the persistent hash index, dropping records older than the retention
 * window. Returns `{ path, records, expired }`. Never throws.
 */
function readHashIndex(quarantinePath) {
  const idxPath = hashIndexPath(quarantinePath);
  const result = {
    path: idxPath,
    records: [],
    expired: 0,
    expiredHashes: new Set(),
    expiredKeys: new Set(),
  };
  if (!idxPath || !existsSync(idxPath)) return result;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(idxPath, "utf8"));
  } catch {
    return result;
  }
  const list = Array.isArray(parsed?.records) ? parsed.records : [];
  const cutoff =
    HASH_INDEX_RETENTION_DAYS === 0
      ? -Infinity
      : nowMs() - HASH_INDEX_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  for (const r of list) {
    if (!r || typeof r.rawHash !== "string") continue;
    const t = Date.parse(r.ts ?? "");
    if (Number.isFinite(t) && t < cutoff) {
      result.expired += 1;
      result.expiredHashes.add(r.rawHash);
      if (typeof r.entryKey === "string") result.expiredKeys.add(r.entryKey);
      continue;
    }
    result.records.push(r);
  }
  return result;
}

/** Persist the hash index (already pruned). Never throws. */
function writeHashIndex(idxPath, records) {
  if (!idxPath) return;
  try {
    mkdirSync(path.dirname(idxPath), { recursive: true });
    writeFileSync(
      idxPath,
      JSON.stringify({ version: 1, updatedAt: new Date(nowMs()).toISOString(), records }, null, 0) +
        "\n",
    );
  } catch (err) {
    console.log(`[a11y-changed] hash index write failed: ${err.message}`);
  }
}

/** Prune expired hash-index records in place. Returns removed count. */
/**
 * Counters + timings for the quarantine / dedupe pass of `--flush-metrics`.
 * Emitted as a single structured log line and persisted as JSON so CI (and
 * tests) can assert on TTL boundary behaviour after cache warm-up.
 * Override the file with `A11Y_METRICS_QUARANTINE_METRICS_FILE` (`off`
 * disables the write); the default is `<quarantine>.qmetrics.json`.
 */
const quarantineMetrics = {
  policy: null,
  scanned: 0,
  fresh: 0,
  duplicates: 0,
  ttlExpired: 0,
  recovered: 0,
  stillInvalid: 0,
  indexDropped: 0,
  indexRecords: 0,
  indexReadMs: 0,
  durationMs: 0,
};

/**
 * Remove stale `<target>.tmp-<pid>-<rand>` files left behind by writers that
 * were killed (e.g. SIGKILL) between `writeFileSync` and `renameSync`.
 * A temp file is stale when its owning pid is gone, or when it is older than
 * `A11Y_METRICS_TMP_STALE_MS` (default 30s) as a safety net for pid reuse.
 */
function sweepStaleMetricsTmp(target) {
  const dir = path.dirname(target);
  const prefix = `${path.basename(target)}.tmp-`;
  const staleMs = Number(process.env.A11Y_METRICS_TMP_STALE_MS ?? 30_000);
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    if (!name.startsWith(prefix)) continue;
    const full = path.join(dir, name);
    const pid = Number(name.slice(prefix.length).split("-")[0]);
    let alive = false;
    if (Number.isFinite(pid) && pid > 0 && pid !== process.pid) {
      try {
        process.kill(pid, 0);
        alive = true;
      } catch (err) {
        alive = err && err.code === "EPERM";
      }
    } else if (pid === process.pid) {
      alive = true;
    }
    let old = true;
    try {
      old = Date.now() - statSync(full).mtimeMs > (Number.isFinite(staleMs) ? staleMs : 30_000);
    } catch {
      continue;
    }
    if (!alive || old) {
      try {
        rmSync(full, { force: true });
      } catch {
        /* best effort */
      }
    }
  }
}

/**
 * Initial cleanup pass: sweep the metrics target AND its fallback location
 * for corrupt / partially written `.tmp-*` leftovers. Runs once per process
 * (at app start via `--sweep-tmp`, or lazily before the first metrics write).
 */
let startupSweepDone = false;
function startupSweepMetricsTmp(target, force = false) {
  if (startupSweepDone && !force) return;
  startupSweepDone = true;
  sweepStaleMetricsTmp(target);
  const fallback = resolveMetricsFallback(target);
  if (fallback) sweepStaleMetricsTmp(fallback);
}

function writeQuarantineMetrics(quarantinePath) {
  console.log(
    `[a11y-changed] quarantine metrics: policy=${quarantineMetrics.policy} ` +
      `scanned=${quarantineMetrics.scanned} fresh=${quarantineMetrics.fresh} ` +
      `duplicates=${quarantineMetrics.duplicates} ttlExpired=${quarantineMetrics.ttlExpired} ` +
      `recovered=${quarantineMetrics.recovered} stillInvalid=${quarantineMetrics.stillInvalid} ` +
      `indexDropped=${quarantineMetrics.indexDropped} indexRecords=${quarantineMetrics.indexRecords} ` +
      `indexReadMs=${quarantineMetrics.indexReadMs} durationMs=${quarantineMetrics.durationMs}`,
  );
  const raw = process.env.A11Y_METRICS_QUARANTINE_METRICS_FILE;
  const configured = typeof raw === "string" ? raw.trim() : raw;
  if (configured && ["off", "none", "false", "0"].includes(configured.toLowerCase())) {
    return;
  }
  const target = configured || (quarantinePath ? `${quarantinePath}.qmetrics.json` : null);
  if (!target) return;
  // Startup / first-write cleanup: reclaim corrupt or partially written
  // temp files BEFORE publishing, so orphans are removed even when every
  // write attempt below fails (full disk, read-only mount, ...).
  startupSweepMetricsTmp(target);
  const payload =
    JSON.stringify({ ...quarantineMetrics, at: new Date(nowMs()).toISOString() }, null, 0) + "\n";
  const primary = publishMetricsFile(target, payload);
  if (primary.ok) return;
  console.log(`[a11y-changed] quarantine metrics write failed: ${primary.error.message}`);
  const fallback = resolveMetricsFallback(target);
  if (!fallback) return;
  const second = publishMetricsFile(fallback, payload, true);
  if (second.ok) {
    console.log(`[a11y-changed] quarantine metrics fallback write: ${fallback}`);
  } else {
    console.log(`[a11y-changed] quarantine metrics fallback write failed: ${second.error.message}`);
  }
}

/** Errors worth retrying: transient disk/IO pressure, not permission denials. */
const RETRYABLE_WRITE_CODES = new Set([
  "ENOSPC",
  "EDQUOT",
  "EIO",
  "EBUSY",
  "EAGAIN",
  "EMFILE",
  "ENFILE",
]);

function sleepSync(ms) {
  if (!(ms > 0)) return;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Optional deterministic fault injection for tests:
 * `A11Y_METRICS_WRITE_FAULT=ENOSPC:3` makes the next 3 write attempts throw
 * ENOSPC. Suffix the code with `@fallback` to also fault the fallback path.
 */
let injectedFaultsLeft = null;
function nextInjectedFault(isFallback) {
  const spec = (process.env.A11Y_METRICS_WRITE_FAULT || "").trim();
  if (!spec) return null;
  const [codePart, countPart] = spec.split(":");
  const [code, scope] = codePart.split("@");
  if (scope !== "fallback" && isFallback) return null;
  if (injectedFaultsLeft === null) {
    const n = Number(countPart);
    injectedFaultsLeft = Number.isFinite(n) && n > 0 ? n : Infinity;
  }
  if (injectedFaultsLeft <= 0) return null;
  injectedFaultsLeft -= 1;
  const err = new Error(`${code}: injected write fault`);
  err.code = code;
  return err;
}

/** Resolve the fallback metrics path (`off` disables it). */
function resolveMetricsFallback(target) {
  const raw = process.env.A11Y_METRICS_QUARANTINE_METRICS_FALLBACK_FILE;
  const configured = typeof raw === "string" ? raw.trim() : raw;
  if (configured && ["off", "none", "false", "0"].includes(configured.toLowerCase())) {
    return null;
  }
  const fallback =
    configured || path.join(os.tmpdir(), "a11y-metrics-fallback", path.basename(target));
  return path.resolve(fallback) === path.resolve(target) ? null : fallback;
}

/**
 * Atomic publish with bounded retries. Returns `{ ok }` or `{ ok:false, error }`
 * — the caller never throws, so a full disk or a read-only mount degrades to a
 * warning instead of failing the a11y run.
 */
function publishMetricsFile(target, payload, isFallback = false) {
  const attempts = Math.max(1, Number(process.env.A11Y_METRICS_WRITE_RETRIES ?? 2) + 1);
  const delay = Number(process.env.A11Y_METRICS_WRITE_RETRY_DELAY_MS ?? 25);
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      mkdirSync(path.dirname(target), { recursive: true });
      // Atomic publish: concurrent writers (multiple processes / threads
      // flushing at once) must never observe a torn or interleaved file.
      // Write to a unique temp file in the same directory, then rename —
      // rename(2) is atomic within a filesystem, so readers always see a
      // complete JSON document written by exactly one writer.
      const tmp = `${target}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
      try {
        const injected = nextInjectedFault(isFallback);
        if (injected) throw injected;
        writeFileSync(tmp, payload);
        renameSync(tmp, target);
      } catch (err) {
        try {
          rmSync(tmp, { force: true });
        } catch {
          /* best effort */
        }
        throw err;
      }
      // Clean up orphaned temp files from writers that died mid-publish.
      sweepStaleMetricsTmp(target);
      if (attempt > 1) {
        console.log(`[a11y-changed] quarantine metrics write succeeded on attempt ${attempt}`);
      }
      return { ok: true };
    } catch (err) {
      lastError = err;
      const retryable = RETRYABLE_WRITE_CODES.has(err.code);
      console.log(
        `[a11y-changed] quarantine metrics write attempt ${attempt}/${attempts} ` +
          `failed (${err.code || "UNKNOWN"}${retryable ? ", retryable" : ", fatal"}): ${err.message}`,
      );
      if (!retryable) break;
      if (attempt < attempts) sleepSync(delay);
    }
  }
  return { ok: false, error: lastError };
}

function pruneHashIndex(quarantinePath) {
  const { path: idxPath, records, expired } = readHashIndex(quarantinePath);
  if (!idxPath || !existsSync(idxPath)) return 0;
  if (expired > 0) writeHashIndex(idxPath, records);
  return expired;
}

function readQuarantineHashes(quarantinePath) {
  const rawHashes = new Set();
  const entryKeys = new Set();
  const idxStart = performance.now();
  const {
    path: idxPath,
    records,
    expired,
    expiredHashes,
    expiredKeys,
  } = readHashIndex(quarantinePath);
  if (expired > 0) {
    console.log(
      `[a11y-changed] hash index: dropped ${expired} record(s) older than ${HASH_INDEX_RETENTION_DAYS}d`,
    );
    writeHashIndex(idxPath, records);
  }
  quarantineMetrics.indexDropped = expired;
  quarantineMetrics.indexRecords = records.length;
  quarantineMetrics.indexReadMs = elapsedMs(idxStart);
  for (const r of records) {
    rawHashes.add(r.rawHash);
    if (typeof r.entryKey === "string") entryKeys.add(r.entryKey);
  }
  if (!quarantinePath || !existsSync(quarantinePath))
    return { rawHashes, entryKeys, expiredHashes, expiredKeys };
  try {
    for (const line of readFileSync(quarantinePath, "utf8").split("\n")) {
      if (!line.trim()) continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      if (!entry || typeof entry !== "object") continue;
      const hash =
        typeof entry.rawHash === "string"
          ? entry.rawHash
          : typeof entry.raw === "string"
            ? rawHashOf(entry.raw)
            : null;
      if (!hash) continue;
      rawHashes.add(hash);
      entryKeys.add(
        typeof entry.entryKey === "string"
          ? entry.entryKey
          : entryKeyOf(entry.batchFile ?? "", entry.lineNo ?? "?", hash),
      );
    }
  } catch {
    /* best effort */
  }
  return { rawHashes, entryKeys, expiredHashes, expiredKeys };
}

/**
 * What to do with a line whose dedupe hash record just expired (TTL):
 *  - `requarantine` (default) treat it as brand new and quarantine it again
 *  - `revalidate`   re-run schema validation first; lines that now pass are
 *                   classified `recovered` and appended back to the batch
 *                   file instead of being quarantined again.
 * Configure with `A11Y_METRICS_HASH_INDEX_EXPIRY_POLICY` or
 * `--hash-index-expiry-policy=<policy>`.
 */
const HASH_INDEX_EXPIRY_POLICY = (() => {
  const flag = process.argv.find((a) => a.startsWith("--hash-index-expiry-policy="));
  const raw = (flag ? flag.split("=")[1] : process.env.A11Y_METRICS_HASH_INDEX_EXPIRY_POLICY)
    ?.trim()
    .toLowerCase();
  return raw === "revalidate" ? "revalidate" : "requarantine";
})();

/** Number of TTL-expired lines recovered back into the batch on this run. */
let lastRecoveredFromTtl = 0;

function writeInvalidQuarantine(invalid) {
  const configured = process.env.A11Y_METRICS_BATCH_QUARANTINE_FILE;
  if (configured === "off") return null;
  const quarantinePath = configured || `${BATCH_FILE}.invalid.ndjson`;
  const startedAt = performance.now();
  quarantineMetrics.policy = HASH_INDEX_EXPIRY_POLICY;
  quarantineMetrics.scanned = invalid.length;
  pruneQuarantineFiles(quarantinePath);
  const ts = new Date(nowMs()).toISOString();
  const { rawHashes, entryKeys, expiredHashes, expiredKeys } = readQuarantineHashes(quarantinePath);
  const fresh = [];
  const recovered = [];
  let duplicates = 0;
  for (const e of invalid) {
    const rawHash = rawHashOf(e.raw);
    const entryKey = entryKeyOf(BATCH_FILE, e.lineNo, rawHash);
    if (entryKeys.has(entryKey) || rawHashes.has(rawHash)) {
      duplicates += 1;
      console.log(
        `[a11y-changed]   quarantine: batchLine=${e.lineNo} skipped duplicate rawHash=${rawHash.slice(0, 12)}`,
      );
      continue;
    }
    const wasExpired = expiredHashes.has(rawHash) || expiredKeys.has(entryKey);
    if (wasExpired) quarantineMetrics.ttlExpired += 1;
    if (wasExpired && HASH_INDEX_EXPIRY_POLICY === "revalidate") {
      let parsed = null;
      let problems = ["JSON parse error"];
      try {
        parsed = JSON.parse(e.raw);
        problems = validateBatchPayload(parsed);
      } catch (err) {
        problems = [`JSON parse error: ${err.message}`];
      }
      if (problems.length === 0) {
        recovered.push({ lineNo: e.lineNo, rawHash, entryKey, payload: parsed });
        console.log(
          `[a11y-changed]   quarantine: batchLine=${e.lineNo} ttl-expired → recovered (revalidate) rawHash=${rawHash.slice(0, 12)}`,
        );
        continue;
      }
      quarantineMetrics.stillInvalid += 1;
      console.log(
        `[a11y-changed]   quarantine: batchLine=${e.lineNo} ttl-expired → still-invalid (revalidate) reasons=${problems.join("; ")}`,
      );
    } else if (wasExpired) {
      console.log(
        `[a11y-changed]   quarantine: batchLine=${e.lineNo} ttl-expired → re-quarantined (requarantine policy)`,
      );
    }
    rawHashes.add(rawHash);
    entryKeys.add(entryKey);
    fresh.push({ ...e, rawHash, entryKey });
  }
  if (recovered.length > 0) {
    lastRecoveredFromTtl = recovered.length;
    try {
      mkdirSync(path.dirname(BATCH_FILE), { recursive: true });
      writeFileSync(BATCH_FILE, recovered.map((r) => JSON.stringify(r.payload)).join("\n") + "\n", {
        flag: "a",
      });
      console.log(
        `[a11y-changed] --flush-metrics: recovered ${recovered.length} ttl-expired line(s) back into ${BATCH_FILE} (aggregated on the next flush)`,
      );
    } catch (err) {
      console.log(`[a11y-changed] --flush-metrics: recovery write failed: ${err.message}`);
    }
    const idxR = readHashIndex(quarantinePath);
    if (idxR.path) {
      writeHashIndex(idxR.path, [
        ...idxR.records,
        ...recovered.map((r) => ({
          rawHash: r.rawHash,
          entryKey: r.entryKey,
          ts,
          status: "recovered",
        })),
      ]);
    }
  }
  if (fresh.length === 0) {
    quarantineMetrics.duplicates = duplicates;
    quarantineMetrics.fresh = 0;
    quarantineMetrics.recovered = recovered.length;
    quarantineMetrics.durationMs = elapsedMs(startedAt);
    console.log(
      `[a11y-changed] --flush-metrics: quarantine skipped ${duplicates} duplicate line(s), nothing new to store`,
    );
    writeQuarantineMetrics(quarantinePath);
    return quarantinePath;
  }
  const body =
    fresh
      .map((e) =>
        JSON.stringify({
          ts,
          batchFile: BATCH_FILE,
          lineNo: e.lineNo,
          attempts: 1,
          firstQuarantinedAt: ts,
          rawHash: e.rawHash,
          entryKey: e.entryKey,
          reasons: e.reasons,
          raw: e.raw,
        }),
      )
      .join("\n") + "\n";
  try {
    mkdirSync(path.dirname(quarantinePath), { recursive: true });
    writeFileSync(quarantinePath, body, { flag: "a" });
    console.log(
      `[a11y-changed] --flush-metrics: quarantined ${fresh.length} raw line(s) (${duplicates} duplicate(s) skipped) → ${quarantinePath}`,
    );
    // Persist the dedupe hashes so duplicates stay detectable after the
    // quarantine NDJSON is pruned or rotated (subject to its own retention).
    const idx = readHashIndex(quarantinePath);
    if (idx.path) {
      writeHashIndex(idx.path, [
        ...idx.records,
        ...fresh.map((e) => ({
          rawHash: e.rawHash,
          entryKey: e.entryKey,
          ts,
        })),
      ]);
    }
    for (const e of fresh) {
      console.log(
        `[a11y-changed]   quarantine: batchLine=${e.lineNo} attempts=1 rawHash=${e.rawHash.slice(0, 12)} reasons=${e.reasons.join("; ")}`,
      );
    }
    quarantineMetrics.duplicates = duplicates;
    quarantineMetrics.fresh = fresh.length;
    quarantineMetrics.recovered = recovered.length;
    quarantineMetrics.durationMs = elapsedMs(startedAt);
    writeQuarantineMetrics(quarantinePath);
    return quarantinePath;
  } catch (err) {
    console.log(`[a11y-changed] --flush-metrics: quarantine write failed: ${err.message}`);
    quarantineMetrics.duplicates = duplicates;
    quarantineMetrics.recovered = recovered.length;
    quarantineMetrics.durationMs = elapsedMs(startedAt);
    writeQuarantineMetrics(quarantinePath);
    return null;
  }
}

/**
 * Resolve the quarantine NDJSON path used for re-processing.
 */
function quarantineFilePath() {
  const override = process.env.A11Y_METRICS_REPROCESS_QUARANTINE_FILE;
  if (override) return override;
  const configured = process.env.A11Y_METRICS_BATCH_QUARANTINE_FILE;
  if (configured === "off") return null;
  if (configured) return configured;
  return BATCH_FILE ? `${BATCH_FILE}.invalid.ndjson` : null;
}

/**
 * Re-read the quarantine NDJSON, re-validate each stored raw line, append the
 * lines that now pass the schema back to the batch file (so the next flush
 * aggregates them) and rewrite the quarantine with the remaining entries.
 * Never throws.
 */
function reprocessQuarantineFile() {
  const quarantinePath = quarantineFilePath();
  if (!quarantinePath) {
    console.log("[a11y-changed] --reprocess-quarantine: no quarantine file configured");
    return { recovered: 0, remaining: 0 };
  }
  if (!existsSync(quarantinePath)) {
    console.log(
      `[a11y-changed] --reprocess-quarantine: no quarantine at ${quarantinePath} (nothing to do)`,
    );
    return { recovered: 0, remaining: 0 };
  }
  if (!BATCH_FILE) {
    console.log(
      "[a11y-changed] --reprocess-quarantine: no batch file configured (set A11Y_METRICS_BATCH_FILE or A11Y_METRICS_BATCH=1)",
    );
    return { recovered: 0, remaining: 0 };
  }
  let rawFile;
  try {
    rawFile = readFileSync(quarantinePath, "utf8");
  } catch (err) {
    console.log(`[a11y-changed] --reprocess-quarantine: read failed: ${err.message}`);
    return { recovered: 0, remaining: 0 };
  }
  const recoveredLines = [];
  const keptEntries = [];
  const auditRows = [];
  const lines = rawFile.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      // Not a quarantine envelope — keep it untouched for manual inspection.
      keptEntries.push(line);
      auditRows.push({
        qLine: i + 1,
        batchLine: "?",
        attempts: "?",
        status: "skipped",
        reasons: ["not a quarantine envelope (unparseable JSON)"],
      });
      continue;
    }
    const raw =
      entry && typeof entry === "object" && typeof entry.raw === "string" ? entry.raw : null;
    if (raw === null) {
      keptEntries.push(line);
      auditRows.push({
        qLine: i + 1,
        batchLine: entry?.lineNo ?? "?",
        attempts: entry?.attempts ?? "?",
        status: "skipped",
        reasons: ["quarantine entry has no string `raw` field"],
      });
      continue;
    }
    const attempts = Number.isFinite(entry.attempts) ? entry.attempts + 1 : 2;
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      const reasons = [`JSON parse error: ${err.message}`];
      keptEntries.push(
        JSON.stringify({
          ...entry,
          reprocessedAt: new Date().toISOString(),
          attempts,
          reasons,
        }),
      );
      auditRows.push({
        qLine: i + 1,
        batchLine: entry.lineNo ?? "?",
        attempts,
        status: "still-invalid",
        reasons,
      });
      continue;
    }
    const problems = validateBatchPayload(parsed);
    if (problems.length > 0) {
      keptEntries.push(
        JSON.stringify({
          ...entry,
          reprocessedAt: new Date().toISOString(),
          attempts,
          reasons: problems,
        }),
      );
      auditRows.push({
        qLine: i + 1,
        batchLine: entry.lineNo ?? "?",
        attempts,
        status: "still-invalid",
        reasons: problems,
      });
      continue;
    }
    recoveredLines.push(JSON.stringify(parsed));
    auditRows.push({
      qLine: i + 1,
      batchLine: entry.lineNo ?? "?",
      attempts,
      status: "recovered",
      reasons: [],
    });
  }
  // Hash-based dedupe of the rewritten quarantine: identical raw payloads or
  // repeated (batchFile, lineNo, raw) triples are collapsed into one entry.
  const seenRawHashes = new Set();
  const seenEntryKeys = new Set();
  let dedupedCount = 0;
  const dedupedEntries = [];
  for (const line of keptEntries) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      dedupedEntries.push(line);
      continue;
    }
    if (!entry || typeof entry !== "object" || typeof entry.raw !== "string") {
      dedupedEntries.push(line);
      continue;
    }
    const rawHash = entry.rawHash || rawHashOf(entry.raw);
    const entryKey =
      entry.entryKey || entryKeyOf(entry.batchFile ?? "", entry.lineNo ?? "?", rawHash);
    if (seenEntryKeys.has(entryKey) || seenRawHashes.has(rawHash)) {
      dedupedCount += 1;
      console.log(
        `[a11y-changed]   quarantine: dropped duplicate batchLine=${entry.lineNo ?? "?"} rawHash=${rawHash.slice(0, 12)}`,
      );
      continue;
    }
    seenRawHashes.add(rawHash);
    seenEntryKeys.add(entryKey);
    dedupedEntries.push(JSON.stringify({ ...entry, rawHash, entryKey }));
  }
  keptEntries.length = 0;
  keptEntries.push(...dedupedEntries);
  if (dedupedCount > 0) {
    console.log(
      `[a11y-changed] --reprocess-quarantine: removed ${dedupedCount} duplicate quarantine entry(ies)`,
    );
  }
  if (recoveredLines.length > 0) {
    try {
      mkdirSync(path.dirname(BATCH_FILE), { recursive: true });
      writeFileSync(BATCH_FILE, recoveredLines.join("\n") + "\n", { flag: "a" });
    } catch (err) {
      console.log(`[a11y-changed] --reprocess-quarantine: batch append failed: ${err.message}`);
      return { recovered: 0, remaining: keptEntries.length };
    }
  }
  try {
    if (keptEntries.length > 0) {
      writeFileSync(quarantinePath, keptEntries.join("\n") + "\n");
    } else {
      unlinkSync(quarantinePath);
    }
  } catch (err) {
    console.log(`[a11y-changed] --reprocess-quarantine: quarantine rewrite failed: ${err.message}`);
  }
  console.log(
    `[a11y-changed] --reprocess-quarantine: ${recoveredLines.length} line(s) recovered → ${BATCH_FILE}, ${keptEntries.length} still invalid in ${quarantinePath}`,
  );
  for (const r of auditRows) {
    const reasonText = r.reasons.length > 0 ? ` reasons=${r.reasons.join("; ")}` : "";
    console.log(
      `[a11y-changed]   audit: qLine=${r.qLine} batchLine=${r.batchLine} attempts=${r.attempts} status=${r.status}${reasonText}`,
    );
  }
  return { recovered: recoveredLines.length, remaining: keptEntries.length };
}

function flushBatchedMetrics() {
  if (!BATCH_FILE) {
    console.log(
      "[a11y-changed] --flush-metrics: no batch file configured (set A11Y_METRICS_BATCH_FILE or A11Y_METRICS_BATCH=1)",
    );
    return;
  }
  if (!existsSync(BATCH_FILE)) {
    console.log(`[a11y-changed] --flush-metrics: no batch at ${BATCH_FILE} (nothing to send)`);
    return;
  }
  let runs = [];
  let invalid = [];
  try {
    const rawBatch = readFileSync(BATCH_FILE, "utf8");
    if (dumpBatch) dumpBatchFile(rawBatch);
    const validated = validateBatchLines(rawBatch);
    runs = validated.runs;
    invalid = validated.invalid;
  } catch (err) {
    console.log(`[a11y-changed] --flush-metrics read failed: ${err.message}`);
    return;
  }
  if (invalid.length > 0) {
    writeInvalidLog(invalid);
    writeInvalidQuarantine(invalid);
    if (process.env.A11Y_METRICS_BATCH_STRICT === "1") {
      console.log(
        `[a11y-changed] --flush-metrics: strict mode, aborting due to ${invalid.length} invalid line(s)`,
      );
      process.exit(1);
    }
  }
  if (runs.length === 0) {
    console.log("[a11y-changed] --flush-metrics: batch empty, nothing to send");
    if (lastRecoveredFromTtl === 0) {
      try {
        unlinkSync(BATCH_FILE);
      } catch {}
    } else {
      console.log(
        `[a11y-changed] --flush-metrics: keeping ${BATCH_FILE} (${lastRecoveredFromTtl} recovered line(s) pending)`,
      );
    }
    return;
  }
  const url = process.env.A11Y_METRICS_WEBHOOK_URL;
  const outcomes = {};
  let hits = 0;
  let misses = 0;
  for (const r of runs) {
    const o = r.outcome || "unknown";
    outcomes[o] = (outcomes[o] || 0) + 1;
    if (r.isHit) hits += 1;
    else misses += 1;
  }
  const total = runs.length;
  const batchHitRate = total > 0 ? Number(((hits / total) * 100).toFixed(2)) : 0;
  const last = runs[runs.length - 1];
  const aggregated = {
    source: "a11y-changed",
    v: 2,
    batched: true,
    batchSize: total,
    batch: {
      hits,
      misses,
      hitRate: batchHitRate,
      outcomes,
      firstAt: runs[0].ts || null,
      lastAt: last.ts || null,
    },
    runs,
    // Latest cumulative counters (from the final run in the batch) so
    // dashboards keep a rolling total without needing to sum `runs[]`.
    cumulative: {
      hits: last.hits,
      misses: last.misses,
      totalRuns: last.totalRuns,
      outcomes: last.outcomes,
      firstRunAt: last.firstRunAt,
      lastRunAt: last.lastRunAt,
    },
    branch: last.branch,
    baseSha: last.baseSha,
    headSha: last.headSha,
    repo: process.env.GITHUB_REPOSITORY || last.repo || null,
    runId: process.env.GITHUB_RUN_ID || last.runId || null,
    runAttempt: process.env.GITHUB_RUN_ATTEMPT || last.runAttempt || null,
    workflow: process.env.GITHUB_WORKFLOW || last.workflow || null,
    eventName: process.env.GITHUB_EVENT_NAME || last.eventName || null,
    ts: new Date().toISOString(),
  };
  console.log(
    `[a11y-changed] --flush-metrics aggregating ${total} run(s) hits=${hits} misses=${misses} (${batchHitRate}%)`,
  );
  if (dryRun) {
    console.log(
      "[a11y-changed] --flush-metrics dry-run: would POST the following aggregated payload",
    );
    console.log(JSON.stringify(aggregated, null, 2));
  } else if (!url) {
    console.log("[a11y-changed] --flush-metrics: A11Y_METRICS_WEBHOOK_URL not set, skipping POST");
  } else {
    postWebhookPayload(url, aggregated);
  }
  try {
    unlinkSync(BATCH_FILE);
  } catch (err) {
    console.log(`[a11y-changed] --flush-metrics: batch cleanup failed: ${err.message}`);
  }
}

// `--flush-metrics` is a terminal invocation: send the aggregated batch
// and exit without running any selection/tests. Kept right after the
// helper definitions so it short-circuits before the cache-read flow.
// `--sweep-tmp` is a terminal maintenance invocation: scan for corrupt or
// partially written temp files at app start and reclaim them.
if (sweepTmpOnly) {
  metricsRecorded = true;
  const raw = process.env.A11Y_METRICS_QUARANTINE_METRICS_FILE;
  const configured = typeof raw === "string" ? raw.trim() : raw;
  const disabled = configured && ["off", "none", "false", "0"].includes(configured.toLowerCase());
  const target = !disabled && configured ? configured : null;
  if (!target) {
    console.log(
      "[a11y-changed] --sweep-tmp: no metrics file configured (set A11Y_METRICS_QUARANTINE_METRICS_FILE)",
    );
  } else {
    startupSweepMetricsTmp(target, true);
    console.log(`[a11y-changed] --sweep-tmp: swept stale temp files for ${target}`);
  }
  process.exit(0);
}

if (pruneHashIndexOnly) {
  metricsRecorded = true;
  if (HASH_INDEX_RETENTION_DAYS === 0) {
    console.log(
      "[a11y-changed] --prune-hash-index: retention disabled (A11Y_METRICS_HASH_INDEX_RETENTION_DAYS=0)",
    );
  } else {
    const removed = pruneHashIndex();
    console.log(
      `[a11y-changed] --prune-hash-index: removed ${removed} record(s) older than ${HASH_INDEX_RETENTION_DAYS}d`,
    );
  }
  process.exit(0);
}

if (flushMetrics) {
  metricsRecorded = true; // suppress the exit-handler "unknown" record
  if (reprocessQuarantine) reprocessQuarantineFile();
  flushBatchedMetrics();
  process.exit(0);
}

// `--reprocess-quarantine` used alone is a terminal maintenance invocation.
if (reprocessQuarantine) {
  metricsRecorded = true;
  reprocessQuarantineFile();
  process.exit(0);
}

// `--prune-quarantine` is a terminal maintenance invocation: apply the
// retention policy to quarantine NDJSON files and exit.
if (pruneQuarantineOnly) {
  metricsRecorded = true;
  pruneHashIndex();
  if (QUARANTINE_RETENTION_DAYS === 0) {
    console.log(
      "[a11y-changed] --prune-quarantine: retention disabled (A11Y_METRICS_QUARANTINE_RETENTION_DAYS=0)",
    );
  } else {
    const removed = pruneQuarantineFiles();
    console.log(
      `[a11y-changed] --prune-quarantine: removed ${removed} file(s) older than ${QUARANTINE_RETENTION_DAYS}d`,
    );
  }
  process.exit(0);
}

// Populated by resolveBase() when merge-base mode successfully resolves a
// base commit. Included in the cache key + identity so toggling
// `--merge-base` (or changing `A11Y_MERGE_BASE_REF`) forces a recompute
// even if the resolved SHA happens to coincide with a previous run's base.
let mergeBaseInfo = null;
// Maintenance commands above never need Git. Selection must fail closed when
// source history is unavailable: treating a failed diff as "no changes" would
// silently omit accessibility coverage in source-only handoffs or bad CI refs.
let base;
let headSha;
let changed;
try {
  if (git("rev-parse", "--is-inside-work-tree") !== "true") {
    throw new Error("working directory is not a Git work tree");
  }
  headSha = git("rev-parse", "--verify", "HEAD^{commit}");
  base = resolveBase();
  changed = git("diff", "--name-only", `${base}...HEAD`).split("\n").filter(Boolean);
} catch (err) {
  console.error(
    `[a11y-changed] cannot select changed suites: ${err.message}\n` +
      "Run from a Git checkout with valid HEAD/base history, or run the full a11y suite directly. " +
      "Metrics maintenance commands do not require Git.",
  );
  process.exit(1);
}
// Resolve base to a full commit SHA when possible so cache keys / stored
// identity survive branch tip movement but still invalidate when the
// underlying commit changes (e.g. rebase, force-push).
let baseSha = base;
try {
  baseSha = git("rev-parse", base);
} catch {
  /* leave as-is; may be a symbolic ref that never resolved */
}
// Current branch name (or `GITHUB_REF_NAME` in CI). Included in the
// cache key so a matching change-set on a different branch does not
// silently reuse another branch's selection.
let branch = process.env.GITHUB_REF_NAME ?? "";
if (!branch) {
  try {
    branch = git("rev-parse", "--abbrev-ref", "HEAD");
  } catch {
    branch = "";
  }
}
if (branch === "HEAD") branch = ""; // detached — no meaningful branch
// Cache key: base + HEAD + changed list + selection-affecting env. Same
// change set → identical selection, so we can skip the scan entirely on
// repeat invocations (rebuilds, retried jobs, watch loops).
const cacheKey = createHash("sha256")
  .update(
    JSON.stringify({
      base,
      baseSha,
      branch,
      head: headSha,
      changed,
      priorityDirs: PRIORITY_DIRS,
      ignorePatterns: IGNORE_PATTERNS,
      manyChangesThreshold: MANY_CHANGES_THRESHOLD,
      fallbackFull,
      useMergeBase,
      mergeBase: mergeBaseInfo,
      v: 3,
    }),
  )
  .digest("hex");
const cacheFile = headSha ? path.join(CACHE_DIR, `${cacheKey}.json`) : "";

// Ensure an outcome is recorded even on unexpected early exits.
process.on("exit", () => {
  if (!metricsRecorded) recordOutcome("unknown");
});

function runSelected(files) {
  recordOutcome(pendingOutcome ?? "miss-selected");
  const r = spawnSync("bunx", ["vitest", "run", ...files], {
    stdio: "inherit",
  });
  process.exit(r.status ?? 1);
}
function runFull(reason) {
  recordOutcome(pendingOutcome ?? "miss-full");
  console.log(`[a11y-changed] ${reason} → running full a11y suite`);
  const r = spawnSync("bun", ["run", "test:a11y"], { stdio: "inherit" });
  process.exit(r.status ?? 1);
}
// Set by cache-read branches so runSelected/runFull can distinguish hit vs miss.
let pendingOutcome = null;
function writeCache(payload) {
  if (noCache || !cacheFile) return;
  try {
    mkdirSync(CACHE_DIR, { recursive: true });
    // Stamp identity into every cached decision so a hash collision or a
    // manually-copied cache file can still be rejected on read.
    const stamped = {
      ...payload,
      identity: {
        base,
        baseSha,
        branch,
        head: headSha,
        useMergeBase,
        mergeBase: mergeBaseInfo,
        v: 3,
      },
    };
    writeFileSync(cacheFile, JSON.stringify(stamped));
    pruneCache();
  } catch (err) {
    console.log(`[a11y-changed] cache write failed: ${err.message}`);
  }
}

// Prune on startup so a stale cache directory (e.g. restored from a
// long-lived CI cache) is trimmed before we consider reusing an entry.
pruneCache();

// When cache is disabled/unavailable, `pendingOutcome` stays null and the
// eventual runSelected/runFull/exit records a plain miss-* outcome — that
// keeps the hit-rate denominator honest without double-counting.
if (noCache || !headSha) pendingOutcome = null;

if (!noCache && cacheFile && existsSync(cacheFile)) {
  try {
    const cached = JSON.parse(readFileSync(cacheFile, "utf8"));
    const id = cached.identity ?? null;
    const mismatch =
      !id ||
      id.v !== 3 ||
      id.base !== base ||
      id.baseSha !== baseSha ||
      id.branch !== branch ||
      id.head !== headSha ||
      id.useMergeBase !== useMergeBase ||
      JSON.stringify(id.mergeBase ?? null) !== JSON.stringify(mergeBaseInfo);
    if (mismatch) {
      const detail = id
        ? `branch=${id.branch}→${branch} base=${(id.baseSha || "").slice(0, 7)}→${(baseSha || "").slice(0, 7)} head=${(id.head || "").slice(0, 7)}→${(headSha || "").slice(0, 7)}`
        : "no identity stamp";
      console.log(`[a11y-changed] cache identity mismatch (${detail}) → recomputing`);
      pendingOutcome = "mismatch";
      throw new Error("cache identity mismatch");
    }
    console.log(`[a11y-changed] cache hit (${cacheKey.slice(0, 12)}) → action=${cached.action}`);
    if (cached.action === "skip") {
      console.log("[a11y-changed] no relevant changes → skipping run");
      recordOutcome("hit-skip");
      process.exit(0);
    }
    if (cached.action === "full") {
      pendingOutcome = "hit-full";
      runFull("cached full-suite decision");
    }
    if (cached.action === "selected" && Array.isArray(cached.files)) {
      const stillThere = cached.files.every((f) => existsSync(f));
      if (stillThere && cached.files.length > 0) {
        for (const f of cached.files) console.log(`  - ${f}`);
        pendingOutcome = "hit-selected";
        runSelected(cached.files);
      }
      console.log("[a11y-changed] cached selection stale → recomputing");
      pendingOutcome = "stale";
    }
  } catch (err) {
    console.log(`[a11y-changed] cache read failed: ${err.message}`);
  }
}

if (IGNORE_REGEXES.length) {
  const before = changed.length;
  changed = changed.filter((file) => {
    if (isIgnored(file)) {
      console.log(`[a11y-changed] ignored by pattern: ${file}`);
      return false;
    }
    return true;
  });
  if (before !== changed.length) {
    console.log(`[a11y-changed] dropped ${before - changed.length} ignored file(s)`);
  }
}

const selected = new Set();
const a11yRe = /\.a11y\.test\.tsx?$/;

function isPriorityPath(file) {
  if (a11yRe.test(file)) return true;
  if (file.includes("/__snapshots__/")) return true;
  return PRIORITY_DIRS.some((dir) => file.startsWith(`${dir}/`));
}

const manyChanges = changed.length > MANY_CHANGES_THRESHOLD;
const changedToScan = manyChanges
  ? changed.filter((file) => {
      const keep = isPriorityPath(file);
      if (!keep) {
        console.log(`[a11y-changed] skipping non-priority change: ${file}`);
      }
      return keep;
    })
  : changed;

/**
 * Given any file path, add every sibling a11y suite that could be
 * affected by a change to it. Handles both `src/...` source files and
 * synthetic paths derived from snapshot owners.
 */
function addSiblingA11ySuites(file) {
  if (!file.startsWith("src/")) return;
  // Strip trailing extension(s): .tsx / .ts / .jsx / .js and any test
  // variant suffix so `foo.e2e-bar.test` collapses to `foo`. We try both
  // the raw stripped path and the base-module path.
  const noExt = file.replace(/\.(tsx?|jsx?)$/, "");
  const candidates = new Set([noExt]);
  // Drop `.test` and any `.<variant>.test` chain: e.g.
  // `foo.e2e-bar.test` → `foo`, `foo.integration.test` → `foo`.
  const base = noExt.replace(/(\.[^./]+)*\.test$/, "");
  if (base && base !== noExt) candidates.add(base);
  for (const stem of candidates) {
    for (const ext of [".a11y.test.tsx", ".a11y.test.ts"]) {
      const candidate = `${stem}${ext}`;
      if (existsSync(candidate)) selected.add(candidate);
    }
  }
}

for (const file of changedToScan) {
  if (a11yRe.test(file) && existsSync(file)) {
    selected.add(file);
    continue;
  }
  // Snapshot → owning test file
  const snap = file.match(/^(.*)\/__snapshots__\/(.+)\.snap$/);
  if (snap) {
    const owner = path.join(snap[1], snap[2]);
    if (a11yRe.test(owner) && existsSync(owner)) {
      selected.add(owner);
    } else {
      // Non-a11y owner (e.g. a visual/e2e snapshot): still map it back
      // through the sibling rule so a related a11y suite gets picked up
      // instead of the snapshot being silently ignored.
      addSiblingA11ySuites(owner);
    }
    continue;
  }
  addSiblingA11ySuites(file);
}

const files = [...selected];

console.log(
  `[a11y-changed] base=${base}${baseSha && baseSha !== base ? ` (${baseSha.slice(0, 7)})` : ""}${branch ? ` branch=${branch}` : ""}`,
);
console.log(
  `[a11y-changed] changed files: ${changed.length}` +
    (manyChanges ? ` (scanned ${changedToScan.length} priority files)` : ""),
);
console.log(`[a11y-changed] selected suites: ${files.length}`);
for (const f of files) console.log(`  - ${f}`);

if (files.length === 0) {
  const hasScannedChanges = changedToScan.length > 0;
  if (hasScannedChanges || fallbackFull) {
    const reason = hasScannedChanges
      ? manyChanges
        ? "priority changes detected but no matched a11y suite"
        : "changes detected but no matched a11y suite (e.g. snapshot owner not found)"
      : "no matches (fallback-full requested)";
    writeCache({ action: "full", reason });
    runFull(reason);
  }
  writeCache({ action: "skip" });
  console.log("[a11y-changed] no relevant changes → skipping run");
  recordOutcome(
    pendingOutcome === "mismatch" || pendingOutcome === "stale" ? pendingOutcome : "miss-skip",
  );
  process.exit(0);
}

writeCache({ action: "selected", files });
runSelected(files);
