// Real isolated PostgreSQL durability evidence; provider/PKCE/password results remain MOCK.
// Run only after dedicated key approval and SQL158 application. No Auth/mail calls or account edits.
import path from "node:path";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createHarness, readPrivateJson, ensure, app } from "./isolated-harness.mjs";

const configPath = process.argv[2],
  workers = [];
let h;
async function worker() {
  const env = {};
  for (const [name, value] of Object.entries(process.env))
    if (
      /^(path|pathext|systemroot|windir|comspec|os|processor_architecture|number_of_processors|userprofile|localappdata|appdata|programfiles|programfiles\(x86\)|programdata|temp|tmp|tmpdir)$/i.test(
        name,
      )
    )
      env[name] = value;
  const child = fork(path.join(import.meta.dirname, "recovery-durable-worker.mjs"), [configPath], {
    cwd: app,
    env,
    windowsHide: true,
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  const pending = new Map(),
    events = new Map();
  let next = 0,
    dead = false;
  const state = { child, metrics: {}, call, waitEvent, stop, crashed: false };
  function waitEvent(name, timeout = 20_000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        events.delete(name);
        reject(Error("RECOVERY_WORKER_EVENT_TIMEOUT"));
      }, timeout);
      events.set(name, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject,
      });
    });
  }
  function call(command, payload = {}) {
    return new Promise((resolve, reject) => {
      ensure(!dead, "RECOVERY_WORKER_STOPPED");
      const id = ++next,
        timer = setTimeout(() => {
          pending.delete(id);
          reject(Error("RECOVERY_WORKER_CALL_TIMEOUT"));
        }, 20_000);
      pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      child.send({ id, command, payload });
    });
  }
  async function stop(crash = false) {
    if (dead) return;
    state.crashed = crash;
    const exited = new Promise((resolve) => child.once("exit", resolve));
    if (crash) child.kill();
    else await call("close");
    await exited;
  }
  child.on("message", (message) => {
    if (message.metrics) state.metrics = message.metrics;
    if (message.event === "blocked") events.get("ready")?.reject(Error(message.reason));
    else if (message.event) {
      events.get(message.event)?.resolve(message);
      events.delete(message.event);
    } else {
      const p = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) p?.reject(Error(message.error));
      else p?.resolve(message.result);
    }
  });
  child.on("exit", () => {
    dead = true;
    for (const p of pending.values()) p.reject(Error("RECOVERY_WORKER_EXITED"));
    pending.clear();
  });
  child.on("error", () => {
    events.get("ready")?.reject(Error("RECOVERY_WORKER_LAUNCH_FAILED"));
  });
  workers.push(state);
  await waitEvent("ready");
  return state;
}

try {
  const config = readPrivateJson(configPath);
  ensure(
    config.recoveryDurableWriteApproved === true,
    "BLOCKED_DEDICATED_KEY_AND_FIXTURE_APPROVAL_REQUIRED",
  );
  const boundary = readPrivateJson(config.recoverySigningKeyFile),
    target = readPrivateJson(config.targetFile);
  ensure(
    boundary.schemaVersion === 1 &&
      boundary.scope === "local-auth-boundary-v1" &&
      boundary.syntheticOnly === true &&
      boundary.projectId === target.projectId &&
      boundary.apiUrl === target.apiUrl &&
      boundary.appOrigin === target.appOrigin,
    "PRIVATE_RECOVERY_KEY_TARGET_REQUIRED",
  );
  ensure(
    typeof boundary.recoveryKeyHex === "string" &&
      /^[0-9a-f]{64}$/.test(boundary.recoveryKeyHex) &&
      boundary.recoveryKeyHex !== boundary.naverKeyHex,
    "RECOVERY_KEY_FORMAT_REQUIRED",
  );
  h = await createHarness({
    configPath,
    label: "recovery-durable",
    minimumSql: 158,
    launchBrowser: false,
  });
  h.proof.scope =
    "Actual isolated signed PostgreSQL ledger RPC across independent processes; MOCK provider only; no official recovery success";
  h.proof.actualRecoveryEmails = 0;
  h.proof.actualRecoverySessions = 0;
  h.proof.actualPasswordChanges = 0;
  h.proof.fixturePolicy = {
    browserLimit: 3,
    addressLimit: 3,
    globalLimit: 20,
    windowMinutes: 15,
    ttlMinutes: 10,
    retentionMinutes: 60,
    ownerLeaseSeconds: 15,
    operationalPolicy: false,
  };
  const a = await worker(),
    b = await worker();
  const fixture = (name) => ({
    id: randomUUID(),
    browser: randomUUID(),
    email: `${name}-${randomUUID()}@example.invalid`,
  });
  const limit = fixture("limits"),
    limits = [limit, { ...limit, id: randomUUID() }, { ...limit, id: randomUUID() }];
  await h.step("durable_admission_duplicate_and_browser_address_limit", "anonymous", async () => {
    for (const item of limits)
      ensure(
        (await a.call("request", { ...item, enabled: false })).status === "disabled",
        "DISABLED_ADMISSION_FAILED",
      );
    ensure(
      (await b.call("request", { ...limit, enabled: false })).status === "disabled",
      "CROSS_PROCESS_DUPLICATE_FAILED",
    );
    ensure(
      (await b.call("request", { ...limit, id: randomUUID(), enabled: false })).status ===
        "limited",
      "CROSS_PROCESS_LIMIT_LOST",
    );
    ensure(
      (await b.call("request", { ...limit, browser: randomUUID(), enabled: false })).status ===
        "invalid",
      "BROWSER_BINDING_LOST",
    );
  });
  const normal = fixture("claims");
  await h.step(
    "live_owner_atomic_callback_and_password_claim_mock_provider",
    "anonymous",
    async () => {
      ensure((await a.call("request", normal)).status === "accepted", "MOCK_REQUEST_FAILED");
      ensure((await b.call("consume", normal)) === "retry", "FOREIGN_OWNER_NOT_REJECTED");
      const callback = await Promise.all([a.call("consume", normal), a.call("consume", normal)]);
      ensure(
        callback.filter((x) => x === "ready").length === 1 &&
          callback.filter((x) => x === "used").length === 1,
        "CALLBACK_CLAIM_NOT_ATOMIC",
      );
      ensure((await b.call("status", normal)) === "retry", "FOREIGN_SESSION_RECREATED");
      const changes = await Promise.all([a.call("complete", normal), a.call("complete", normal)]);
      ensure(
        changes.filter((x) => x === "changed").length === 1 &&
          changes.filter((x) => x === "used").length === 1,
        "CHANGE_CLAIM_NOT_ATOMIC",
      );
      ensure((await b.call("complete", normal)) === "used", "COMPLETE_REPLAY_ALLOWED");
    },
  );
  const accepted = fixture("restart-pkce"),
    ready = fixture("restart-session"),
    uncertain = fixture("interrupted-write");
  await h.step(
    "process_crash_fixture_prepares_metadata_without_real_auth",
    "anonymous",
    async () => {
      for (const item of [accepted, ready, uncertain])
        ensure((await a.call("request", item)).status === "accepted", "MOCK_REQUEST_FAILED");
      ensure((await a.call("consume", ready)) === "ready", "MOCK_SESSION_PREPARATION_FAILED");
      ensure((await a.call("consume", uncertain)) === "ready", "MOCK_SESSION_PREPARATION_FAILED");
      await a.call("hang-next-write");
      const entered = a.waitEvent("mock-write-entered");
      const changing = a.call("complete", uncertain).catch(() => "worker-exited");
      await entered;
      await a.stop(true);
      await changing;
    },
  );
  // Natural lease expiry, never change DB clocks/TTLs or delete prior rate-limit records.
  await new Promise((resolve) => setTimeout(resolve, 16_000));
  await h.step(
    "restart_invalidates_pkce_and_sessions_preserves_indeterminate_write",
    "anonymous",
    async () => {
      for (const item of [accepted, ready]) {
        ensure((await b.call("status", item)) === "invalid", "RESTART_SESSION_NOT_INVALIDATED");
        ensure((await b.call("complete", item)) === "invalid", "RESTART_SESSION_UPDATE_ATTEMPTED");
      }
      ensure(
        (await b.call("status", uncertain)) === "uncertain",
        "INTERRUPTED_RESULT_NOT_PRESERVED",
      );
      const before = await b.call("metrics");
      ensure((await b.call("complete", uncertain)) === "uncertain", "INTERRUPTED_WRITE_RETRIED");
      const after = await b.call("metrics");
      ensure(
        before.mockPasswordUpdates === 0 && after.mockPasswordUpdates === 0,
        "INDETERMINATE_MUST_PRECEDE_UPDATE_CALL",
      );
      ensure(
        (await b.call("request", { ...limit, id: randomUUID(), enabled: false })).status ===
          "limited",
        "RESTART_RATE_LIMIT_LOST",
      );
    },
  );
  await h.step(
    "retained_durable_rows_match_scoped_fixture_and_have_no_raw_identity",
    "anonymous",
    async () => {
      const ids = [...limits, normal, accepted, ready, uncertain].map((x) => x.id),
        sql = h.handle.sql;
      const rows =
        await sql`SELECT request_id::text,state, browser_hash,address_hash,subject_hash FROM private.recovery_requests WHERE request_id IN ${sql(ids)}`;
      ensure(rows.length === 7, "OWNED_ROW_COUNT_MISMATCH");
      const states = Object.fromEntries(rows.map((x) => [x.request_id, x.state]));
      ensure(
        states[accepted.id] === "restart_invalid" &&
          states[ready.id] === "restart_invalid" &&
          states[uncertain.id] === "change_unknown",
        "DURABLE_STATE_MISMATCH",
      );
      ensure(
        rows.every(
          (x) =>
            /^[a-f0-9]{64}$/.test(x.browser_hash) &&
            /^[a-f0-9]{64}$/.test(x.address_hash) &&
            x.subject_hash === null,
        ),
        "RAW_IDENTITY_OR_SESSION_RETAINED",
      );
      h.proof.durableFixtureRows = rows.length;
      h.proof.retainedRateLimitRecords = true;
      h.proof.sensitiveRestartDisposition = "invalidated; no PKCE or Auth session reconstruction";
    },
  );
} catch (error) {
  if (h) {
    h.proof.checks.push({
      name: "driver_execution",
      status: "FAIL",
      reason: /^[A-Z0-9_]+$/.test(error.message) ? error.message : "RECOVERY_DRIVER_FAILED",
    });
  } else {
    console.log(
      JSON.stringify({
        status: "BLOCKED",
        reason: "RECOVERY_KEY_APPROVAL_OR_ISOLATED_SETUP_REQUIRED",
        actualAuthRequests: 0,
        actualEmails: 0,
        actualPasswordChanges: 0,
      }),
    );
    process.exitCode = 1;
  }
} finally {
  for (const item of workers) await item.stop().catch(() => item.child.kill());
  if (h) {
    h.proof.workers = workers.map((item) => ({ crashed: item.crashed, ...item.metrics }));
    h.proof.localApiRequests = workers.reduce(
      (n, item) => n + (item.metrics.ledgerRpcCalls ?? 0),
      0,
    );
    h.proof.mockProviderEvidenceOnly = true;
    const result = await h.finish();
    if (result.status !== "PASS") process.exitCode = 1;
  }
}
