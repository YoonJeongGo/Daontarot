// Foreground supervisor for one owned, loopback-only Vite process.
// Default command is plan. It never installs tools, writes source env files,
// creates Auth accounts, connects to SQL, or starts an unverified target.
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomUUID, createHash } from "node:crypto";
import { app as source, readPrivateJson, validateTarget } from "./isolated-harness.mjs";
import { authBoundaryEnv } from "./auth-boundary-env.mjs";

const launcherHere = path.dirname(fileURLToPath(import.meta.url));
let here, statePath, controlPath, stopPath, execution;
const command = process.argv[2] || "plan";
const assert = (value, code) => {
  if (!value) throw Object.assign(Error(code), { safeCode: code });
};
const json = (file) => JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
function privatePath(file) {
  assert(typeof file === "string" && path.isAbsolute(file), "ABSOLUTE_PRIVATE_PATH_REQUIRED");
  const parent = fs.realpathSync(path.dirname(file));
  const relative = path.relative(source, parent);
  assert(
    path.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + path.sep),
    "LAUNCHER_STATE_MUST_BE_OUTSIDE_SOURCE",
  );
  if (fs.existsSync(file)) {
    const resolved = fs.realpathSync(file),
      rel = path.relative(source, resolved);
    assert(
      path.isAbsolute(rel) || rel === ".." || rel.startsWith(".." + path.sep),
      "PRIVATE_PATH_TARGET_INSIDE_SOURCE",
    );
  }
  return path.join(parent, path.basename(file));
}
function configure() {
  const index = process.argv.indexOf("--config");
  assert(index >= 0, "EXTERNAL_CONFIG_REQUIRED");
  execution = readPrivateJson(process.argv[index + 1]);
  assert(
    execution.schemaVersion === 1 &&
      execution.syntheticOnly === true &&
      execution.allowLocalWrites === true,
    "EXPLICIT_LOCAL_CONFIG_REQUIRED",
  );
  statePath = privatePath(execution.appLifecycleFile);
  here = path.dirname(statePath);
  controlPath = path.join(here, "app-control.local-secret.json");
  stopPath = path.join(here, "app-stop.local-secret.json");
}
const save = (state) => fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
const hash = (value) => createHash("sha256").update(value).digest("hex");
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const print = (value) => console.log(JSON.stringify(value));
let sid;
function privateFile(file, contents = "") {
  assert(!fs.existsSync(file), "PRIVATE_CONTROL_FILE_ALREADY_EXISTS");
  const fd = fs.openSync(file, "wx", 0o600);
  try {
    if (process.platform === "win32") {
      if (!sid) {
        const who = spawnSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
          ],
          { encoding: "utf8", windowsHide: true },
        );
        sid = who.stdout?.trim();
        assert(who.status === 0 && /^S-1-(?:\d+-)+\d+$/.test(sid), "CURRENT_USER_SID_UNAVAILABLE");
      }
      const result = spawnSync("icacls.exe", [file, "/inheritance:r", "/grant:r", `*${sid}:(F)`], {
        encoding: "utf8",
        windowsHide: true,
      });
      assert(result.status === 0, "PRIVATE_FILE_ACL_FAILED");
    }
    fs.writeFileSync(fd, contents);
  } finally {
    fs.closeSync(fd);
  }
}
function assertEmptyRuntimeEnvFiles() {
  for (const name of fs.readdirSync(source)) {
    if (
      !/^(?:\.env|\.dev\.vars)(?:\.|$)/.test(name) ||
      [".env.example", ".dev.vars.example"].includes(name)
    )
      continue;
    for (const line of fs.readFileSync(path.join(source, name), "utf8").split(/\r?\n/)) {
      if (!line.trim() || /^\s*#/.test(line)) continue;
      const assignment = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      assert(
        assignment && /^(?:#.*|"\s*"\s*(?:#.*)?|'\s*'\s*(?:#.*)?)?$/.test(assignment[2]),
        "SOURCE_RUNTIME_ENV_NOT_EMPTY",
      );
    }
  }
}
function inputs() {
  const target = readPrivateJson(execution.targetFile);
  const secret = readPrivateJson(execution.accountsFile);
  const fixture = readPrivateJson(execution.fixtureFile);
  validateTarget(target);
  assert(
    target.projectId === execution.expectedProjectId &&
      target.expectedSystemIdentifier === execution.expectedSystemIdentifier,
    "APP_PROJECT_ID_MISMATCH",
  );
  assert(
    hash(fs.readFileSync(privatePath(target.composeConfigProofFile))) ===
      target.composeConfigProofSha256,
    "APP_COMPOSE_PROOF_CHANGED",
  );
  const api = new URL(target.apiUrl);
  if (target.supabaseUrl)
    assert(new URL(target.supabaseUrl).origin === api.origin, "APP_API_ALIAS_MISMATCH");
  assert(
    secret.projectId === target.projectId &&
      fixture.projectId === target.projectId &&
      secret.supabaseUrl === api.origin &&
      secret.syntheticSeedOnly === true &&
      fixture.schemaApplied === true &&
      fixture.originalSqlApplied === 101 &&
      fixture.syntheticSeedOnly === true &&
      fixture.paymentEvidence === "NONE",
    "APP_OFFICIAL_SCHEMA_AND_FIXTURE_REQUIRED",
  );
  const key = secret.publishableKey;
  assert(
    typeof key === "string" && key.length > 20 && !key.startsWith("sb_secret_"),
    "PUBLISHABLE_KEY_REQUIRED",
  );
  if (key.split(".").length === 3) {
    const payload = JSON.parse(Buffer.from(key.split(".")[1], "base64url"));
    assert(payload.role === "anon", "SERVICE_ROLE_FORBIDDEN_IN_APP_ENV");
  } else assert(key.startsWith("sb_publishable_"), "PUBLISHABLE_KEY_FORMAT_REQUIRED");
  assertEmptyRuntimeEnvFiles();
  let mediaKey;
  if (execution.mediaKeyFile) {
    assert(execution.mediaApproval === true, "LOCAL_MEDIA_SCOPE_APPROVAL_REQUIRED");
    const media = readPrivateJson(execution.mediaKeyFile);
    assert(
      media.schemaVersion === 1 &&
        media.projectId === target.projectId &&
        media.apiUrl === api.origin &&
        media.syntheticOnly === true &&
        media.scope === "local-media-attestation" &&
        /^[a-f0-9]{64}$/.test(media.keyHex),
      "MEDIA_KEY_SCOPE_MISMATCH",
    );
    mediaKey = media.keyHex;
  }
  const authEnv = authBoundaryEnv(execution, target, api.origin, mediaKey, readPrivateJson);
  return { target, secret, fixture, apiOrigin: api.origin, mediaKey, authEnv };
}
function verifyPinnedContainers(target) {
  assert(path.isAbsolute(execution.dockerExecutable), "EXPLICIT_DOCKER_REQUIRED");
  assert(
    execution.dockerHost === "npipe:////./pipe/dockerDesktopLinuxEngine" ||
      /^unix:\/\/\/[^\s]+$/.test(execution.dockerHost),
    "LOCAL_DOCKER_SOCKET_REQUIRED",
  );
  const run = (args) => {
    const result = spawnSync(
      execution.dockerExecutable,
      ["--host", execution.dockerHost, ...args],
      { encoding: "utf8", windowsHide: true, timeout: 20000 },
    );
    assert(result.status === 0, "LOCAL_DOCKER_INSPECTION_FAILED");
    return result.stdout;
  };
  const ids = run([
    "ps",
    "--all",
    "--filter",
    `label=com.docker.compose.project=${target.projectId}`,
    "--format",
    "{{.ID}}",
  ])
    .trim()
    .split(/\r?\n/)
    .filter(Boolean);
  assert(ids.length === 10, "TEN_HEALTHY_SERVICES_REQUIRED");
  let pinned = false;
  const ports = [];
  for (const id of ids) {
    const [fullId, name, state, labels, bindings] = JSON.parse(
      run([
        "inspect",
        "--format",
        "[{{json .Id}},{{json .Name}},{{json .State}},{{json .Config.Labels}},{{json .NetworkSettings.Ports}}]",
        id,
      ]),
    );
    assert(
      labels["com.docker.compose.project"] === target.projectId &&
        state.Running &&
        state.Health?.Status === "healthy",
      "APP_RUNTIME_UNHEALTHY",
    );
    for (const values of Object.values(bindings ?? {}))
      for (const binding of values ?? []) {
        assert(binding.HostIp === "127.0.0.1", "PUBLIC_PORT_FORBIDDEN");
        ports.push(Number(binding.HostPort));
      }
    if (name === "/" + target.containerName) {
      assert(fullId === target.containerId, "PINNED_CONTAINER_MISMATCH");
      pinned = true;
    }
  }
  assert(
    pinned &&
      JSON.stringify(ports.sort()) === JSON.stringify([...execution.expectedPublishedPorts].sort()),
    "APP_PINNED_RUNTIME_MISMATCH",
  );
}
function childEnv({ target, secret, apiOrigin, mediaKey, authEnv }) {
  // Start empty; omit NODE_OPTIONS, proxies, provider keys, database keys,
  // service_role, inherited Supabase settings and arbitrary credential names.
  const allowed = new Set([
    "path",
    "pathext",
    "systemroot",
    "windir",
    "comspec",
    "os",
    "processor_architecture",
    "processor_identifier",
    "number_of_processors",
    "userprofile",
    "localappdata",
    "appdata",
    "programfiles",
    "programfiles(x86)",
    "programdata",
    "temp",
    "tmp",
    "tmpdir",
    "lang",
  ]);
  const env = {};
  for (const [name, value] of Object.entries(process.env))
    if (allowed.has(name.toLowerCase())) env[name] = value;
  Object.assign(env, {
    NODE_ENV: "development",
    DO_NOT_TRACK: "1",
    WRANGLER_SEND_METRICS: "false",
    SUPABASE_URL: apiOrigin,
    SUPABASE_PUBLISHABLE_KEY: secret.publishableKey,
    VITE_SUPABASE_URL: apiOrigin,
    VITE_SUPABASE_PUBLISHABLE_KEY: secret.publishableKey,
    DAON_LOCAL_APP_ORIGIN: target.appOrigin,
    DAON_LOCAL_API_ORIGIN: apiOrigin,
  });
  if (mediaKey) env.DAON_MEDIA_ATTESTATION_KEY = mediaKey;
  Object.assign(env, authEnv);
  return env;
}
async function assertPortAvailable(port) {
  // An ordinary TCP bind, not an HTTP/API call; closes before Vite starts.
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", () =>
      reject(Object.assign(Error(), { safeCode: "APP_PORT_ALREADY_IN_USE" })),
    );
    server.listen({ host: "127.0.0.1", port, exclusive: true }, () => server.close(resolve));
  });
}
function verifyOwnedListener(childPid, port) {
  assert(
    process.platform === "win32" && Number.isInteger(childPid),
    "WINDOWS_OWNED_LISTENER_CHECK_REQUIRED",
  );
  const probe = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `@(Get-NetTCPConnection -State Listen -LocalPort ${port} -ErrorAction Stop | Select-Object LocalAddress,OwningProcess) | ConvertTo-Json -Compress`,
    ],
    { encoding: "utf8", windowsHide: true, timeout: 5000 },
  );
  assert(probe.status === 0, "APP_LISTENER_OWNER_QUERY_FAILED");
  const parsed = JSON.parse(probe.stdout);
  const listeners = Array.isArray(parsed) ? parsed : [parsed];
  assert(
    listeners.length > 0 &&
      listeners.every(
        (row) => row.OwningProcess === childPid && ["127.0.0.1", "::1"].includes(row.LocalAddress),
      ),
    "APP_LISTENER_BIND_OR_OWNER_MISMATCH",
  );
}

try {
  if (command !== "plan") configure();
  if (command === "plan") {
    print({
      status: "NOT_RUN",
      commands: ["plan", "check-inputs", "start", "status", "stop"],
      appOrigin: "From verified external configuration",
      sourceEnvModified: false,
      credentials:
        "Verified same-target publishable settings and optional approved server media attestation; no inherited service_role/provider keys",
      logs: "*.local-secret.log, local-only and excluded from ZIP",
      actualServersStarted: 0,
    });
  } else if (command === "check-inputs") {
    const config = inputs();
    const env = childEnv(config);
    print({
      status: "INPUTS_VALIDATED_ONLY",
      projectId: config.target.projectId,
      appOrigin: config.target.appOrigin,
      apiOrigin: config.apiOrigin,
      populatedServiceNames: Object.keys(env).filter((key) => /SUPABASE/.test(key)),
      sourceEnvEmpty: true,
      networkCalls: 0,
      serverStarted: false,
    });
  } else if (command === "status") {
    if (!fs.existsSync(statePath)) print({ status: "NOT_STARTED", networkCalls: 0 });
    else {
      const state = json(statePath);
      const ageMs = Date.now() - new Date(state.heartbeatAt).getTime();
      print({
        ...state,
        currentLiveness: ["RUNNING", "STARTING"].includes(state.status)
          ? ageMs < 5000
            ? "RECENT_OWNER_HEARTBEAT"
            : "UNKNOWN_STALE_HEARTBEAT"
          : "FINISHED",
      });
    }
  } else if (command === "stop") {
    assert(fs.existsSync(controlPath), "NO_OWNED_SUPERVISOR_CONTROL_FILE");
    const control = json(controlPath);
    const state = json(statePath);
    assert(
      ["STARTING", "RUNNING"].includes(state.status) &&
        state.runId === control.runId &&
        Date.now() - new Date(state.heartbeatAt).getTime() < 5000,
      "NO_RECENT_OWNED_SUPERVISOR",
    );
    privateFile(stopPath, JSON.stringify({ runId: control.runId, nonce: control.nonce }));
    print({
      status: "STOP_REQUESTED",
      runId: control.runId,
      mechanism: "Owned supervisor file signal; no arbitrary PID kill",
    });
  } else if (command === "start") await start();
  else throw Object.assign(Error(), { safeCode: "UNSUPPORTED_LAUNCHER_COMMAND" });
} catch (error) {
  print({
    status: "BLOCKED",
    reason:
      error.code === "ENOENT"
        ? "LOCAL_INPUT_FILE_MISSING"
        : error.safeCode || "LOCAL_LAUNCHER_FAILED",
    rawLogPrinted: false,
  });
  process.exitCode = 2;
}

async function start() {
  const config = inputs();
  assert(
    !fs.existsSync(controlPath) && !fs.existsSync(stopPath),
    "OWNED_CONTROL_EXISTS_REVIEW_BEFORE_NEW_START",
  );
  const port = Number(new URL(config.target.appOrigin).port);
  verifyPinnedContainers(config.target);
  await assertPortAvailable(port);
  const vite = path.join(source, "node_modules/vite/bin/vite.js");
  assert(fs.existsSync(vite), "EXISTING_VITE_NOT_FOUND");
  const runId = `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;
  const rawLog = path.join(here, `vite-${runId}.local-secret.log`);
  privateFile(rawLog);
  const logFd = fs.openSync(rawLog, "a");
  const { sourceFingerprint } = await import(
    pathToFileURL(path.join(source, "scripts/source-fingerprint.mjs")).href
  );
  const state = {
    runId,
    status: "STARTING",
    appOrigin: config.target.appOrigin,
    apiOrigin: config.apiOrigin,
    projectId: config.target.projectId,
    ownerPid: process.pid,
    childPid: null,
    startedAt: new Date().toISOString(),
    heartbeatAt: new Date().toISOString(),
    ready: false,
    sourceFingerprint: sourceFingerprint(source),
    childExit: null,
    rawLogBasename: path.basename(rawLog),
    envPolicy:
      "minimal system environment plus same-target publishable settings and optional approved server media attestation",
    fetchPolicy:
      "global fetch restricted to exact app/Supabase loopback origins; redirects refused; raw sockets not intercepted",
    mediaAttestationConfigured: Boolean(config.mediaKey),
    credentialsPrinted: false,
  };
  let child,
    stopRequested = false,
    interval,
    completed = false;
  const nonce = randomUUID() + randomUUID();
  const finish = (code, signal, reason) => {
    if (completed) return;
    completed = true;
    clearInterval(interval);
    state.status = stopRequested ? "STOPPED" : "EXITED";
    state.ready = false;
    state.childExit = code;
    state.signal = signal;
    state.finishedAt = new Date().toISOString();
    state.heartbeatAt = state.finishedAt;
    state.finishReason = reason;
    state.sourceFingerprintAfter = sourceFingerprint(source);
    save(state);
    fs.closeSync(logFd);
    // Remove only this run's two known control files after the child exited.
    for (const file of [stopPath, controlPath])
      if (fs.existsSync(file)) {
        try {
          const value = json(file);
          if (value.runId === runId) fs.unlinkSync(file);
        } catch {}
      }
    print({
      status: state.status,
      runId,
      childPid: state.childPid,
      childExit: code,
      statePath,
      rawLogPrinted: false,
      sourceUnchanged: state.sourceFingerprintAfter === state.sourceFingerprint,
    });
  };
  privateFile(controlPath, JSON.stringify({ runId, nonce, ownerPid: process.pid }));
  save(state);
  child = spawn(
    process.execPath,
    [
      "--import",
      pathToFileURL(path.join(launcherHere, "local-fetch-guard.mjs")).href,
      vite,
      "dev",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--strictPort",
    ],
    { cwd: source, env: childEnv(config), windowsHide: true, stdio: ["ignore", logFd, logFd] },
  );
  state.childPid = child.pid || null;
  save(state);
  const stopOwnChild = (reason) => {
    if (completed || stopRequested) return;
    stopRequested = true;
    state.stopReason = reason;
    save(state);
    child.kill("SIGTERM");
  };
  process.once("SIGINT", () => stopOwnChild("OWNER_SIGINT"));
  process.once("SIGTERM", () => stopOwnChild("OWNER_SIGTERM"));
  const closed = new Promise((resolve) => {
    child.once("error", () => {
      finish(null, null, "OWNED_CHILD_START_ERROR");
      resolve();
    });
    child.once("exit", (code, signal) => {
      finish(code, signal, "OWNED_CHILD_EXIT");
      resolve();
    });
  });
  interval = setInterval(() => {
    if (completed) return;
    state.heartbeatAt = new Date().toISOString();
    save(state);
    if (!fs.existsSync(stopPath)) return;
    try {
      const request = json(stopPath);
      if (request.runId === runId && hash(request.nonce || "") === hash(nonce))
        stopOwnChild("OWNER_FILE_SIGNAL");
    } catch {
      /* An incomplete/mismatched file cannot terminate a different process. */
    }
  }, 1000);
  for (let attempt = 0; attempt < 120 && !completed && !stopRequested; attempt++) {
    try {
      const response = await fetch(`${config.target.appOrigin}/staff-login`, {
        redirect: "error",
        signal: AbortSignal.timeout(1000),
      });
      await response.body?.cancel();
      if (response.status === 200 && !completed) {
        try {
          verifyOwnedListener(child.pid, port);
        } catch (error) {
          state.listenerVerification = error.safeCode || "OWNER_CHECK_FAILED";
          stopOwnChild("APP_LISTENER_NOT_OWNED_LOOPBACK");
          break;
        }
        state.status = "RUNNING";
        state.ready = true;
        state.readyAt = new Date().toISOString();
        state.heartbeatAt = state.readyAt;
        save(state);
        state.listenerVerification = "OWNED_PID_LOOPBACK_ONLY";
        save(state);
        print({
          status: "READY",
          runId,
          childPid: state.childPid,
          appOrigin: state.appOrigin,
          statePath,
          browserHydration: "NOT_YET_VERIFIED",
          rawLogPrinted: false,
        });
        break;
      }
    } catch {
      /* Preserve bounded readiness failure in state, never request details. */
    }
    await delay(500);
  }
  if (!completed && !state.ready && !stopRequested) stopOwnChild("LOCAL_APP_STARTUP_TIMEOUT");
  await closed;
  // An unrequested server exit is not a successful startup/lifecycle check.
  process.exitCode =
    stopRequested &&
    ["OWNER_SIGINT", "OWNER_SIGTERM", "OWNER_FILE_SIGNAL"].includes(state.stopReason)
      ? 0
      : 1;
}
