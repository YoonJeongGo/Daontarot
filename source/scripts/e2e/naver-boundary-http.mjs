/** Inactive Naver HTTP boundary verification; no provider, login, identity or
 * password calls. Run only after owner approval of SQL159 + dedicated local key.
 *
 * node scripts/e2e/naver-boundary-http.mjs --config <private.json> --phase prepare
 * Restart the owned application using its launcher; record the verified new runId.
 * node scripts/e2e/naver-boundary-http.mjs --config <private.json> --phase verify
 * After the original expiresAt (no clock/row edits): --phase expiry
 *
 * Config: { appOrigin, appRunId, checkpointPath, reportDirectory,
 *           ownerSessionFile?, otherSessionFile? }
 * Session files are private JSON {access_token}; root obtains existing approved
 * synthetic-account sessions serially. This driver never logs or changes them.
 * Report paths/checkpoints must be in the parent workspace .local directory.
 */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const privateRoot = path.resolve(source, "../.local");
const sourceFingerprint = () =>
  execFileSync(process.execPath, ["scripts/source-fingerprint.mjs"], {
    cwd: source,
    encoding: "utf8",
  }).trim();
const args = process.argv.slice(2);
const option = (name) => args[args.indexOf(name) + 1];
assert(
  args.includes("--config") && args.includes("--phase"),
  "Explicit private config and phase are required.",
);
const phase = option("--phase");
assert(["prepare", "verify", "expiry"].includes(phase));
const privatePath = (value) => {
  assert.equal(typeof value, "string");
  const resolved = path.resolve(value),
    relative = path.relative(privateRoot, resolved);
  assert(
    relative && !relative.startsWith("..") && !path.isAbsolute(relative),
    "Use the owned workspace .local only.",
  );
  return resolved;
};
const config = JSON.parse(fs.readFileSync(privatePath(option("--config")), "utf8"));
const app = new URL(config.appOrigin);
assert(
  app.protocol === "http:" &&
    ["127.0.0.1", "localhost", "[::1]"].includes(app.hostname) &&
    app.pathname === "/" &&
    !app.username &&
    !app.password &&
    !app.search &&
    !app.hash,
);
assert.equal(typeof config.appRunId, "string");
assert(config.appRunId.length > 0);
const checkpointPath = privatePath(config.checkpointPath),
  reportDirectory = privatePath(config.reportDirectory);
const loadToken = (file) =>
  file ? JSON.parse(fs.readFileSync(privatePath(file), "utf8")).access_token : null;
const ownerToken = loadToken(config.ownerSessionFile),
  otherToken = loadToken(config.otherSessionFile);
for (const token of [ownerToken, otherToken])
  assert(token === null || (typeof token === "string" && /^[A-Za-z0-9_.-]+$/.test(token)));
const result = {
  phase,
  startedAt: new Date().toISOString(),
  processId: process.pid,
  appRunId: config.appRunId,
  sourceFingerprint: sourceFingerprint(),
  status: "RUNNING",
  checks: [],
  httpRequests: 0,
  bearerRequests: 0,
  newStateRequestsAccepted: 0,
  actualAuthLogins: 0,
  externalNaverCalls: 0,
  providerTokenExchanges: 0,
  profileRequests: 0,
  sessionsIssued: 0,
  identitiesLinked: 0,
  passwordChanges: 0,
  productionWrites: 0,
  boundary:
    "Actual loopback application HTTP; Supabase persistence requires SQL/key and owned launcher evidence. No external OAuth success.",
};
const request = async (pathname, { method = "POST", body, cookie, token } = {}) => {
  const url = new URL(pathname, app.origin);
  assert(
    url.origin === app.origin &&
      ["/api/public/auth/naver-boundary", "/auth/naver/callback"].includes(url.pathname),
  );
  result.httpRequests++;
  if (token) result.bearerRequests++;
  const response = await fetch(url, {
    method,
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
    headers: {
      origin: app.origin,
      ...(cookie ? { cookie } : {}),
      ...(token ? { authorization: "Bearer " + token } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return {
    httpStatus: response.status,
    data: await response.json(),
    cookie: response.headers.get("set-cookie")?.split(";")[0],
    cookieHeader: response.headers.get("set-cookie"),
  };
};
const bootstrap = async (token) => {
  const response = await request("/api/public/auth/naver-boundary", { method: "GET", token });
  assert.equal(response.httpStatus, 200);
  assert.equal(response.data.providerEnabled, false);
  assert(
    response.cookieHeader?.includes("HttpOnly") &&
      response.cookieHeader.includes("SameSite=Strict"),
  );
  return response.cookie;
};
const begin = async (cookie, token = null, purpose = token ? "link" : "sign_in") => {
  const response = await request("/api/public/auth/naver-boundary", {
    cookie,
    token,
    body: {
      action: "begin",
      purpose,
      confirmed: true,
      returnTo: token ? "/account-settings" : "/mypage",
    },
  });
  assert.equal(response.httpStatus, 200);
  assert.equal(response.data.status, "PENDING_LOCAL_BOUNDARY_ONLY");
  assert(/^[a-f0-9]{64}$/.test(response.data.state));
  result.newStateRequestsAccepted++;
  return { cookie, state: response.data.state, expiresAt: response.data.expiresAt };
};
const callback = (record, token = null, suffix = "code=synthetic-code") =>
  request(`/auth/naver/callback?state=${record.state}&${suffix}`, { cookie: record.cookie, token });
const inspect = (record, action = "status", token = null) =>
  request("/api/public/auth/naver-boundary", {
    cookie: record.cookie,
    token,
    body: { action, state: record.state },
  });
const check = async (name, fn) => {
  try {
    await fn();
    result.checks.push({ name, status: "PASS" });
  } catch (error) {
    result.checks.push({
      name,
      status: "FAIL",
      code: error?.code === "ERR_ASSERTION" ? "ASSERTION_FAILED" : "LOCAL_HTTP_FAILURE",
    });
  }
};
const blocked = (name, reason) => result.checks.push({ name, status: "BLOCKED", reason });
let checkpoint;
try {
  if (phase === "prepare") {
    assert(
      !fs.existsSync(checkpointPath),
      "Do not overwrite an existing checkpoint or create fixtures repeatedly.",
    );
    checkpoint = {
      createdAt: new Date().toISOString(),
      processId: process.pid,
      appRunId: config.appRunId,
      records: {},
    };
    await check("anonymous_browser_binding_and_durable_pending_state", async () => {
      checkpoint.records.pending = await begin(await bootstrap());
    });
    await check("cancellation_persisted_before_restart", async () => {
      const record = await begin(await bootstrap());
      assert.equal((await inspect(record, "cancel")).data.status, "CANCELLED");
      checkpoint.records.cancelled = record;
    });
    await check("expiry_fixture_uses_original_database_deadline", async () => {
      checkpoint.records.expiring = await begin(await bootstrap());
      assert(Date.parse(checkpoint.records.expiring.expiresAt) > Date.now());
    });
    if (ownerToken) {
      await check("verified_current_session_link_pending_before_restart", async () => {
        checkpoint.records.link = await begin(await bootstrap(ownerToken), ownerToken);
      });
      await check("account_switch_fixture_prepared", async () => {
        checkpoint.records.switching = await begin(await bootstrap(ownerToken), ownerToken);
      });
      await check("loss_of_authenticated_caller_fixture_prepared", async () => {
        checkpoint.records.unsigned = await begin(await bootstrap(ownerToken), ownerToken);
      });
    } else blocked("verified_current_session_link", "APPROVED_OWNER_SESSION_FILE_MISSING");
    fs.mkdirSync(path.dirname(checkpointPath), { recursive: true });
    fs.writeFileSync(checkpointPath, JSON.stringify(checkpoint, null, 2) + "\n", { flag: "wx" });
  } else {
    checkpoint = JSON.parse(fs.readFileSync(checkpointPath, "utf8"));
    assert.notEqual(checkpoint.processId, process.pid, "Use a genuinely separate driver process.");
    if (phase === "verify") {
      assert.notEqual(
        checkpoint.appRunId,
        config.appRunId,
        "Restart the owned app and verify its launcher run ID before this phase.",
      );
      result.previousAppRunId = checkpoint.appRunId;
      result.restartEvidenceBoundary =
        "Distinct owner-verified launcher run IDs; correlate with launcher receipts. This driver does not restart the app.";
      await check("pending_state_survives_app_and_client_restart", async () =>
        assert.equal(
          (await inspect(checkpoint.records.pending)).data.status,
          "PENDING_LOCAL_BOUNDARY_ONLY",
        ),
      );
      await check("other_browser_cannot_consume_existing_pending_state", async () => {
        const otherBrowser = await bootstrap();
        const denied = await callback({ ...checkpoint.records.pending, cookie: otherBrowser });
        assert.equal(denied.httpStatus, 409);
        assert.equal(
          (await inspect(checkpoint.records.pending)).data.status,
          "PENDING_LOCAL_BOUNDARY_ONLY",
        );
      });
      await check("simultaneous_callbacks_consume_once_and_replay_is_rejected", async () => {
        const responses = await Promise.all([
          callback(checkpoint.records.pending),
          callback(checkpoint.records.pending),
        ]);
        assert.deepEqual(
          responses.map((x) => x.data.status).sort(),
          ["CALLBACK_CONSUMED_NO_PROVIDER", "INVALID_OR_USED"].sort(),
        );
        assert.equal((await callback(checkpoint.records.pending)).httpStatus, 409);
      });
      await check("cancelled_state_cannot_reopen_after_restart", async () =>
        assert.equal((await callback(checkpoint.records.cancelled)).httpStatus, 409),
      );
      await check("new_tab_supersedes_prior_attempt_in_same_browser", async () => {
        const cookie = await bootstrap(),
          first = await begin(cookie),
          second = await begin(cookie);
        assert.equal((await callback(first)).httpStatus, 409);
        assert.equal((await callback(second)).data.status, "CALLBACK_CONSUMED_NO_PROVIDER");
      });
      await check("malformed_code_error_burns_state_without_token_exchange", async () => {
        const flow = await begin(await bootstrap());
        assert.equal((await callback(flow, null, "code=a&error=access_denied")).httpStatus, 409);
        assert.equal((await callback(flow)).httpStatus, 409);
      });
      await check("profile_payload_cannot_enter_callback_http_route", async () => {
        const flow = await begin(await bootstrap());
        assert.equal((await callback(flow, null, "code=a&profile=synthetic")).httpStatus, 400);
        assert.equal((await callback(flow)).data.status, "CALLBACK_CONSUMED_NO_PROVIDER");
      });
      if (ownerToken && checkpoint.records.link)
        await check(
          "existing_auth_session_link_state_survives_restart_without_identity_write",
          async () => {
            const response = await callback(checkpoint.records.link, ownerToken);
            assert.equal(response.data.status, "CALLBACK_CONSUMED_NO_PROVIDER");
            assert.equal(response.data.purpose, "link");
            assert.equal(response.data.identityLinked, false);
            assert.equal(response.data.sessionIssued, false);
          },
        );
      else
        blocked(
          "existing_auth_session_link_after_restart",
          "APPROVED_OWNER_SESSION_OR_PREPARED_LINK_MISSING",
        );
      if (ownerToken && otherToken && checkpoint.records.switching)
        await check("account_switch_burns_the_prior_account_attempt", async () => {
          assert.equal((await callback(checkpoint.records.switching, otherToken)).httpStatus, 409);
          assert.equal((await callback(checkpoint.records.switching, ownerToken)).httpStatus, 409);
        });
      else blocked("account_switch", "APPROVED_OWNER_OTHER_SESSION_OR_PREPARED_STATE_MISSING");
      if (ownerToken && checkpoint.records.unsigned)
        await check(
          "missing_current_auth_burns_link_attempt_without_logging_shared_user_out",
          async () => {
            assert.equal((await callback(checkpoint.records.unsigned)).httpStatus, 409);
            assert.equal((await callback(checkpoint.records.unsigned, ownerToken)).httpStatus, 409);
          },
        );
      else blocked("missing_current_auth", "APPROVED_OWNER_SESSION_OR_PREPARED_STATE_MISSING");
    } else {
      const deadline = Date.parse(checkpoint.records.expiring?.expiresAt);
      if (!Number.isFinite(deadline) || Date.now() < deadline)
        blocked(
          "database_expiry",
          "ORIGINAL_DATABASE_DEADLINE_NOT_ELAPSED_NO_CLOCK_OR_ROW_MUTATION",
        );
      else
        await check("original_database_deadline_expired_without_clock_or_record_edits", async () =>
          assert.equal((await callback(checkpoint.records.expiring)).httpStatus, 409),
        );
    }
  }
} catch {
  result.checks.push({
    name: "preconditions",
    status: "FAIL",
    code: "PRIVATE_CONFIG_CHECKPOINT_OR_RESTART_PRECONDITION_FAILED",
  });
}
result.sourceFingerprintAfter = sourceFingerprint();
result.sourceStable = result.sourceFingerprint === result.sourceFingerprintAfter;
result.checks.push({
  name: "source_unchanged_during_http_phase",
  status: result.sourceStable ? "PASS" : "FAIL",
});
result.total = result.checks.length;
result.passed = result.checks.filter((x) => x.status === "PASS").length;
result.failed = result.checks.filter((x) => x.status === "FAIL").length;
result.blocked = result.checks.filter((x) => x.status === "BLOCKED").length;
result.status = result.failed ? "FAIL" : result.blocked ? "BLOCKED" : "PASS";
result.finishedAt = new Date().toISOString();
fs.mkdirSync(reportDirectory, { recursive: true });
const report = path.join(
  reportDirectory,
  `naver-http-${phase}-${result.startedAt.replaceAll(":", "-")}.json`,
);
fs.writeFileSync(report, JSON.stringify(result, null, 2) + "\n", { flag: "wx" });
console.log(
  JSON.stringify({
    phase,
    status: result.status,
    total: result.total,
    passed: result.passed,
    failed: result.failed,
    blocked: result.blocked,
    report,
  }),
);
process.exitCode = result.failed ? 1 : result.blocked ? 2 : 0;
