import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { sourceFingerprint } from "../source-fingerprint.mjs";

export const app = path.resolve(import.meta.dirname, "../..");
export const dependencies = createRequire(path.join(app, "package.json"));
export const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
export const ensure = (condition, code) => {
  if (!condition) throw Object.assign(new Error(code), { safeCode: code });
};
export const digest = (value) =>
  crypto
    .createHash("sha256")
    .update(typeof value === "string" || Buffer.isBuffer(value) ? value : JSON.stringify(value))
    .digest("hex");
export function loopbackOrigin(value) {
  let u;
  try {
    u = new URL(value);
  } catch {
    return false;
  }
  return (
    u.protocol === "http:" &&
    u.hostname === "127.0.0.1" &&
    !u.username &&
    !u.password &&
    u.pathname === "/" &&
    !u.search &&
    !u.hash &&
    !!u.port
  );
}
export function validateTarget(target) {
  ensure(target.runtimeKind === "official-supabase-compose", "OFFICIAL_COMPOSE_REQUIRED");
  ensure(
    [
      "endpointIdentityApproved",
      "identityVerified",
      "disposable",
      "externalServicesDisabled",
      "publishedBindingsVerifiedLoopback",
    ].every((key) => target[key] === true),
    "ISOLATED_BOUNDARY_REQUIRED",
  );
  ensure(/^local-[a-z0-9-]+$/.test(target.projectId), "LOCAL_PROJECT_ID_REQUIRED");
  ensure(
    target.host === "127.0.0.1" &&
      Number.isInteger(target.port) &&
      target.port > 1024 &&
      target.port < 65536,
    "LOCAL_DB_REQUIRED",
  );
  ensure(
    loopbackOrigin(target.apiUrl) &&
      loopbackOrigin(target.appOrigin) &&
      target.apiUrl !== target.appOrigin,
    "LOOPBACK_ORIGINS_REQUIRED",
  );
  ensure(
    /^\d+$/.test(target.expectedSystemIdentifier) && /^[0-9a-f]{64}$/.test(target.containerId),
    "PINNED_DATABASE_REQUIRED",
  );
  ensure(
    typeof target.containerName === "string" && target.containerName.length > 0,
    "DB_CONTAINER_NAME_REQUIRED",
  );
}
function externalFile(file, code) {
  ensure(typeof file === "string" && path.isAbsolute(file), code);
  const resolved = fs.realpathSync(file),
    relative = path.relative(app, resolved);
  ensure(
    path.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + path.sep),
    "PRIVATE_CONFIG_MUST_BE_OUTSIDE_SOURCE",
  );
  return resolved;
}
export const readPrivateJson = (file) => readJson(externalFile(file, "PRIVATE_FILE_REQUIRED"));
export async function createHarness({
  configPath,
  label = "normal-use",
  minimumSql = 120,
  launchBrowser = true,
} = {}) {
  const config = readJson(externalFile(configPath, "EXTERNAL_CONFIG_REQUIRED"));
  ensure(
    config.schemaVersion === 1 && config.syntheticOnly === true && config.allowLocalWrites === true,
    "EXPLICIT_SYNTHETIC_WRITE_PLAN_REQUIRED",
  );
  const target = readJson(externalFile(config.targetFile, "TARGET_FILE_REQUIRED"));
  validateTarget(target);
  ensure(
    config.expectedProjectId === target.projectId &&
      config.expectedSystemIdentifier === target.expectedSystemIdentifier,
    "CONFIG_TARGET_MISMATCH",
  );
  ensure(
    digest(
      fs.readFileSync(externalFile(target.composeConfigProofFile, "COMPOSE_PROOF_REQUIRED")),
    ) === target.composeConfigProofSha256,
    "COMPOSE_PROOF_CHANGED",
  );
  const secret = readJson(externalFile(config.accountsFile, "ACCOUNTS_FILE_REQUIRED"));
  const fixture = readJson(externalFile(config.fixtureFile, "FIXTURE_FILE_REQUIRED"));
  ensure(
    secret.projectId === target.projectId &&
      secret.supabaseUrl === target.apiUrl &&
      secret.syntheticSeedOnly === true &&
      fixture.projectId === target.projectId &&
      fixture.syntheticSeedOnly === true,
    "SYNTHETIC_TARGET_MISMATCH",
  );
  const roles = [
    "customer_a",
    "customer_b",
    "assigned_counselor",
    "unrelated_counselor",
    "admin",
    "ops_viewer",
  ];
  for (const role of roles)
    ensure(
      secret.accounts[role]?.email?.endsWith(".invalid") &&
        secret.accounts[role].userId === fixture.accounts[role]?.userId,
      "SYNTHETIC_ACCOUNT_REQUIRED",
    );
  ensure(
    typeof secret.publishableKey === "string" && secret.publishableKey.length > 20,
    "PUBLISHABLE_KEY_REQUIRED",
  );
  if (secret.publishableKey.startsWith("eyJ")) {
    let claims;
    try {
      claims = JSON.parse(Buffer.from(secret.publishableKey.split(".")[1], "base64url").toString());
    } catch {
      /* Rejected below. */
    }
    ensure(claims?.role === "anon", "ANON_PUBLISHABLE_KEY_REQUIRED");
  } else ensure(secret.publishableKey.startsWith("sb_publishable_"), "PUBLISHABLE_KEY_REQUIRED");
  ensure(path.isAbsolute(config.outputDirectory), "OUTPUT_MUST_BE_OUTSIDE_SOURCE");
  fs.mkdirSync(config.outputDirectory, { recursive: true });
  externalFile(config.outputDirectory, "OUTPUT_MUST_BE_OUTSIDE_SOURCE");
  const runId = new Date().toISOString().replace(/[:.]/g, "-");
  const output = path.join(config.outputDirectory, `${label}-integration-${runId}.json`);
  const privateLog = path.join(
    config.outputDirectory,
    `${label}-integration-${runId}.local-secret.log`,
  );
  const proof = {
    runId,
    startedAt: new Date().toISOString(),
    status: "RUNNING",
    actualAuthLogins: 0,
    localApiRequests: 0,
    applicationRequests: 0,
    freshIdentityChecks: [],
    checks: [],
    networkBlocked: [],
    pageErrors: [],
    httpFailures: [],
    providerApiCalls: 0,
    externalWebhookReceipts: 0,
    productionWrites: 0,
    scope:
      "Official isolated Compose; actual Auth/application/browser; explicit external config; loopback only",
    sourceFingerprint: sourceFingerprint(app),
    portableHarness: true,
    secondMachineExecution: "NOT_RUN",
  };
  const save = () =>
    fs.writeFileSync(output, JSON.stringify(proof, null, 2) + "\n", { mode: 0o600 });
  const options = {
    encoding: "utf8",
    windowsHide: true,
    timeout: 20000,
    stdio: ["ignore", "pipe", "pipe"],
  };
  ensure(path.isAbsolute(config.dockerExecutable), "EXPLICIT_DOCKER_EXECUTABLE_REQUIRED");
  ensure(
    config.dockerHost === "npipe:////./pipe/dockerDesktopLinuxEngine" ||
      /^unix:\/\/\/[^\s]+$/.test(config.dockerHost),
    "LOCAL_DOCKER_SOCKET_REQUIRED",
  );
  const docker = (args) =>
    execFileSync(config.dockerExecutable, ["--host", config.dockerHost, ...args], options);
  const ids = docker([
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
  ensure(ids.length === 10, "TEN_SERVICES_REQUIRED");
  let dbMatched = false;
  const ports = [];
  for (const id of ids) {
    const [fullId, name, state, labels, bindings] = JSON.parse(
      docker([
        "inspect",
        "--format",
        "[{{json .Id}},{{json .Name}},{{json .State}},{{json .Config.Labels}},{{json .NetworkSettings.Ports}}]",
        id,
      ]),
    );
    ensure(
      labels["com.docker.compose.project"] === target.projectId &&
        state.Running &&
        state.Health?.Status === "healthy",
      "ISOLATED_SERVICE_UNHEALTHY",
    );
    for (const values of Object.values(bindings ?? {}))
      for (const binding of values ?? []) {
        ensure(binding.HostIp === "127.0.0.1", "PUBLIC_PORT_FORBIDDEN");
        ports.push(Number(binding.HostPort));
      }
    if (name === "/" + target.containerName) {
      ensure(fullId === target.containerId, "PINNED_CONTAINER_MISMATCH");
      dbMatched = true;
    }
  }
  ensure(
    dbMatched &&
      JSON.stringify(ports.sort()) === JSON.stringify([...config.expectedPublishedPorts].sort()),
    "PORT_SET_MISMATCH",
  );
  const password = fs
    .readFileSync(externalFile(target.passwordFile, "DB_PASSWORD_FILE_REQUIRED"), "utf8")
    .trim();
  const sql = dependencies("postgres")({
    host: target.host,
    port: target.port,
    database: "postgres",
    username: "postgres",
    password,
    ssl: false,
    max: 1,
    prepare: false,
    connect_timeout: 5,
    idle_timeout: 0,
    onnotice: () => {},
  });
  let browser;
  const realtimeClients = [],
    sessions = new Map();
  try {
    const [identity] =
      await sql`SELECT system_identifier::text system_identifier,current_database() db,current_user AS actor FROM pg_control_system()`;
    ensure(
      identity.system_identifier === target.expectedSystemIdentifier &&
        identity.db === "postgres" &&
        identity.actor === "postgres",
      "DB_IDENTITY_MISMATCH",
    );
    const ledger =
      await sql`SELECT ordinal,file,sha256 FROM daon_test_meta.applied_sql ORDER BY ordinal`;
    ensure(ledger.length >= minimumSql, "SQL_LEDGER_INCOMPLETE");
    for (const [i, row] of ledger.entries()) {
      ensure(
        row.ordinal === i + 1 &&
          /^(?:supabase|drizzle)\/migrations\/[a-zA-Z0-9_-]+\.sql$/.test(row.file),
        "INVALID_SQL_LEDGER",
      );
      ensure(
        digest(fs.readFileSync(path.join(app, row.file))) === row.sha256,
        "APPLIED_SQL_CHANGED",
      );
    }
    proof.runtime = {
      projectId: target.projectId,
      healthyContainers: ids.length,
      publishedPorts: ports,
      allPublishedLoopback: true,
      systemIdentifierMatched: true,
      appliedSql: ledger.length,
    };
    const state = readJson(externalFile(config.appLifecycleFile, "APP_LIFECYCLE_REQUIRED"));
    ensure(
      state.status === "RUNNING" &&
        state.ready &&
        state.projectId === target.projectId &&
        state.appOrigin === target.appOrigin &&
        Date.now() - Date.parse(state.heartbeatAt) < 10000 &&
        state.listenerVerification === "OWNED_PID_LOOPBACK_ONLY",
      "OWNED_LOOPBACK_APP_REQUIRED",
    );
    proof.appRunId = state.runId;
    ensure(path.isAbsolute(config.browserExecutable), "EXPLICIT_BROWSER_REQUIRED");
    const env = {};
    for (const [k, v] of Object.entries(process.env))
      if (
        /^(path|pathext|systemroot|windir|comspec|os|userprofile|localappdata|appdata|programfiles|programfiles\(x86\)|programdata|temp|tmp|tmpdir)$/i.test(
          k,
        )
      )
        env[k] = v;
    browser = launchBrowser
      ? await dependencies("playwright").chromium.launch({
          executablePath: config.browserExecutable,
          headless: true,
          env,
        })
      : null;
    const expect = dependencies("@playwright/test").expect.configure({ timeout: 20000 });
    const actorId = (role) => secret.accounts[role].userId;
    const ok = (result, code) => {
      ensure(result.ok, code);
      return result.data;
    };
    const reject = (result, code) => {
      ensure(result.status !== 401, "AUTH401_IS_NOT_PERMISSION_EVIDENCE");
      ensure(result.status !== 429, "RATE429_IS_NOT_PERMISSION_EVIDENCE");
      ensure(!result.ok && [400, 403, 404, 409].includes(result.status), code);
    };
    async function rawApi(role, route, body, method = body === undefined ? "GET" : "POST") {
      const newsPath =
        "[0-9a-f-]{36}/[0-9a-f-]{36}/image-[0-9a-f-]{36}-[0-9a-f-]{36}\\.(?:png|jpg|webp)";
      const newsSign =
        new RegExp("^/storage/v1/object/sign/news-media/" + newsPath + "$").test(route) &&
        method === "POST";
      const newsDelete =
        route === "/storage/v1/object/news-media" &&
        method === "DELETE" &&
        Array.isArray(body?.prefixes) &&
        body.prefixes.length === 1 &&
        new RegExp("^" + newsPath + "$").test(body.prefixes[0]);
      ensure(
        route.startsWith("/rest/v1/") || route === "/auth/v1/user" || newsSign || newsDelete,
        "API_PATH_NOT_ALLOWED",
      );
      const url = new URL(route, target.apiUrl);
      ensure(url.origin === target.apiUrl && url.hostname === "127.0.0.1", "LOCAL_API_ONLY");
      const response = await fetch(url, {
        method,
        headers: {
          apikey: secret.publishableKey,
          ...(sessions.get(role)?.token
            ? { Authorization: `Bearer ${sessions.get(role).token}` }
            : {}),
          "Content-Type": "application/json",
          Prefer: "return=representation",
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        redirect: "error",
        signal: AbortSignal.timeout(20000),
      });
      proof.localApiRequests++;
      let data = null;
      try {
        data = await response.json();
      } catch {
        /* No response body is allowed. */
      }
      return { ok: response.ok, status: response.status, data };
    }
    async function fresh(role, purpose) {
      if (role === "anonymous") return;
      const result = await rawApi(role, "/auth/v1/user");
      ensure(result.ok && result.data?.id === actorId(role), "FRESH_AUTH_IDENTITY_REQUIRED");
      proof.freshIdentityChecks.push({
        role,
        purpose,
        matched: true,
        checkedAt: new Date().toISOString(),
      });
    }
    async function api(role, route, body, method) {
      if (route !== "/auth/v1/user") await fresh(role, route.split("?")[0]);
      const result = await rawApi(role, route, body, method);
      if (role !== "anonymous" && route !== "/auth/v1/user")
        ensure(result.status !== 401, "AUTH401_IS_NOT_PERMISSION_EVIDENCE");
      return result;
    }
    const rpc = (role, name, body = {}) => api(role, "/rest/v1/rpc/" + name, body);
    const safeCode = (e) =>
      e.safeCode ??
      (e.name === "TimeoutError"
        ? "UI_TIMEOUT"
        : /strict mode violation/.test(e.message ?? "")
          ? "UI_SELECTOR_AMBIGUOUS"
          : (e.code ?? "CHECK_FAILED"));
    async function step(name, role, fn) {
      const record = { name, role, status: "RUNNING", startedAt: new Date().toISOString() };
      proof.checks.push(record);
      save();
      try {
        await fn();
        record.status = "PASS";
      } catch (error) {
        record.status = error.blocked === true ? "BLOCKED" : "FAIL";
        record.code = safeCode(error);
        const page = sessions.get(role)?.page;
        const snapshot = await page
          ?.locator("body")
          .ariaSnapshot({ timeout: 2000 })
          .catch(() => null);
        fs.appendFileSync(
          privateLog,
          `${name}/${role}\n${error.stack ?? error.message}\n${snapshot ?? ""}\n`,
          { mode: 0o600 },
        );
      } finally {
        record.finishedAt = new Date().toISOString();
        save();
      }
    }
    async function contextFor(role) {
      ensure(browser, "BROWSER_DISABLED_FOR_RUNTIME_TASK");
      const context = await browser.newContext({
        viewport: { width: 1365, height: 900 },
        locale: "ko-KR",
        timezoneId: "Asia/Seoul",
        serviceWorkers: "block",
        reducedMotion: "reduce",
      });
      const allowed = (value) => {
        try {
          const u = new URL(value);
          if (u.protocol === "ws:") u.protocol = "http:";
          return (
            [target.apiUrl, target.appOrigin].includes(u.origin) &&
            !/^\/api\/(?:public\/auth\/kakao|public\/payments|internal\/payments)/.test(u.pathname)
          );
        } catch {
          return false;
        }
      };
      await context.route("**/*", (route) => {
        if (allowed(route.request().url())) return route.continue();
        proof.networkBlocked.push({ role, type: route.request().resourceType() });
        return route.abort();
      });
      await context.routeWebSocket("**/*", (socket) =>
        allowed(socket.url()) ? socket.connectToServer() : socket.close(),
      );
      context.on("response", (response) => {
        const u = new URL(response.url());
        if (u.origin === target.appOrigin && u.pathname.startsWith("/_server"))
          proof.applicationRequests++;
        if ([target.appOrigin, target.apiUrl].includes(u.origin) && response.status() >= 400)
          proof.httpFailures.push({
            role,
            path: u.pathname.startsWith("/_server") ? "/_server" : u.pathname,
            status: response.status(),
          });
      });
      const page = await context.newPage();
      page.setDefaultTimeout(20000);
      page.on("pageerror", () => proof.pageErrors.push({ role, type: "PAGE_ERROR" }));
      return { context, page };
    }
    async function login(role, session) {
      session ??= await contextFor(role);
      const actor = secret.accounts[role],
        { page } = session;
      await page.goto(target.appOrigin + "/staff-login", { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => {
        const el = document.querySelector("#staff-id");
        const key = el && Object.keys(el).find((k) => k.startsWith("__reactProps$"));
        return key && typeof el[key].onChange === "function";
      });
      await page.getByLabel("아이디", { exact: true }).fill(actor.email);
      await page.getByLabel("비밀번호", { exact: true }).fill(actor.password);
      const responsePromise = page.waitForResponse(
        (r) =>
          new URL(r.url()).origin === target.apiUrl &&
          new URL(r.url()).pathname === "/auth/v1/token" &&
          r.request().method() === "POST",
      );
      await page.getByRole("button", { name: "로그인", exact: true }).click();
      const response = await responsePromise;
      ensure(response.ok(), "REAL_AUTH_FAILED");
      const result = await response.json();
      ensure(
        result.user?.id === actor.userId && typeof result.access_token === "string",
        "AUTH_IDENTITY_MISMATCH",
      );
      session.token = result.access_token;
      sessions.set(role, session);
      proof.actualAuthLogins++;
      const destination =
        role === "admin"
          ? "/admin"
          : role === "ops_viewer"
            ? "/ops/dashboard"
            : role.endsWith("counselor")
              ? "/counselor-profile"
              : "/mypage";
      await page.waitForURL((u) => u.pathname === destination);
      proof.staffLoginDestinations ??= [];
      proof.staffLoginDestinations.push({ role, destination, checkedAt: new Date().toISOString() });
      await fresh(role, "login");
      return session;
    }
    async function visit(role, route) {
      await fresh(role, "page:" + route.split("?")[0]);
      const page = sessions.get(role).page;
      await page.goto(target.appOrigin + route, { waitUntil: "domcontentloaded" });
      const browserUserId = await page.evaluate(async () => {
        const { supabase } = await import("/src/integrations/supabase/client.ts");
        const { data, error } = await supabase.auth.getSession();
        if (error) return "AUTH_UNAVAILABLE";
        return data.session?.user?.id ?? null;
      });
      ensure(
        browserUserId === (role === "anonymous" ? null : actorId(role)),
        "BROWSER_SESSION_ROLE_MISMATCH",
      );
      proof.browserIdentityChecks ??= [];
      proof.browserIdentityChecks.push({
        role,
        purpose: "page:" + route.split("?")[0],
        matched: true,
        checkedAt: new Date().toISOString(),
      });
      return page;
    }
    async function createRealtimeClient(role) {
      await fresh(role, "realtime");
      const client = dependencies("@supabase/supabase-js").createClient(
        target.apiUrl,
        secret.publishableKey,
        { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } },
      );
      await client.realtime.setAuth(sessions.get(role).token);
      realtimeClients.push(client);
      return client;
    }
    async function ready() {
      for (const role of roles) await step("real_browser_auth_login", role, () => login(role));
      ensure(
        roles.every((role) => sessions.has(role)),
        "ALL_AUTH_SESSIONS_REQUIRED",
      );
      sessions.set("anonymous", await contextFor("anonymous"));
    }
    async function screenshot(role, name) {
      const page = sessions.get(role).page;
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      const file = path.join(config.outputDirectory, `${label}-${runId}-${name}.png`);
      await page.screenshot({ path: file, fullPage: true });
      proof.screenshots ??= [];
      proof.screenshots.push({
        file: path.basename(file),
        automatic: true,
        visuallyReviewed: false,
      });
      return file;
    }
    async function finish() {
      proof.sourceFingerprintAfter = sourceFingerprint(app);
      proof.finishedAt = new Date().toISOString();
      proof.total = proof.checks.length;
      proof.passed = proof.checks.filter((c) => c.status === "PASS").length;
      proof.failed = proof.checks.filter((c) => c.status === "FAIL").length;
      proof.blocked = proof.checks.filter((c) => c.status === "BLOCKED").length;
      proof.sourceStable = proof.sourceFingerprint === proof.sourceFingerprintAfter;
      proof.status =
        proof.failed === 0 &&
        proof.blocked === 0 &&
        proof.total > 0 &&
        proof.sourceStable &&
        proof.pageErrors.length === 0
          ? "PASS"
          : "FAIL";
      if (proof.failed === 0 && proof.blocked > 0) proof.status = "BLOCKED";
      for (const client of realtimeClients) {
        await client.removeAllChannels();
        await client.realtime.disconnect();
      }
      await browser?.close();
      await sql.end();
      save();
      console.log(
        JSON.stringify({
          output,
          status: proof.status,
          passed: proof.passed,
          total: proof.total,
          failed: proof.failed,
          blocked: proof.blocked,
          sourceStable: proof.sourceStable,
          actualAuthLogins: proof.actualAuthLogins,
          localApiRequests: proof.localApiRequests,
          applicationRequests: proof.applicationRequests,
          failures: proof.checks.filter((c) => c.status === "FAIL"),
          blockedChecks: proof.checks.filter((c) => c.status === "BLOCKED"),
        }),
      );
      return proof;
    }
    return {
      config,
      runId,
      proof,
      step,
      expect,
      ensure,
      ok,
      reject,
      api,
      rpc,
      fresh,
      visit,
      login,
      ready,
      finish,
      createRealtimeClient,
      screenshot,
      sessions,
      roles,
      fixture,
      target,
      handle: { sql, target, ledger },
      actorId,
    };
  } catch (error) {
    for (const client of realtimeClients) await client.removeAllChannels().catch(() => {});
    await browser?.close();
    await sql.end();
    throw error;
  }
}
