import { spawn, spawnSync } from "node:child_process";
import {
  createWriteStream,
  readFileSync,
  readdirSync,
  mkdirSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { sourceFingerprint } from "./source-fingerprint.mjs";
const cwd = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sourceHashBefore = sourceFingerprint(cwd);
const output = resolve(cwd, "../.local/e2e-" + new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(output, { recursive: true });
const service =
  /SUPABASE|LOVABLE|KAKAO|TOSS|RESEND|PAYMENT|WEBHOOK|^ALERT_EMAIL_|^DATABASE_|^DB_|^E2E_|^CLEANUP_ALERT_CONFIG_NOTIFY|^CLOUDFLARE_|^CF_API/i;
for (const file of readdirSync(cwd).filter((n) => /^\.env(?:\.|$)/.test(n))) {
  for (const line of readFileSync(resolve(cwd, file), "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([\w]+)\s*=\s*(.*?)\s*$/);
    if (m && service.test(m[1]) && !/^(?:#.*|"\s*"\s*(?:#.*)?|'\s*'\s*(?:#.*)?)?$/.test(m[2]))
      throw Error(`Nonempty service setting ${file}:${m[1]}`);
  }
}
const env = { ...process.env };
for (const key of Object.keys(env)) if (service.test(key)) delete env[key];
const edge = resolve(
  process.env["ProgramFiles(x86)"] ?? "C:/Program Files (x86)",
  "Microsoft/Edge/Application/msedge.exe",
);
if (!existsSync(edge)) throw Error("System Microsoft Edge not installed");
Object.assign(env, {
  E2E_CHROMIUM_PATH: edge,
  E2E_BASE_URL: "http://127.0.0.1:8080",
  LOCAL_E2E_ONLY: "1",
  LOCAL_E2E_MANAGED_SERVER: "1",
  PLAYWRIGHT_JSON_OUTPUT_FILE: resolve(output, "results.json"),
  TEMP: resolve(cwd, "../.local/tmp"),
  TMP: resolve(cwd, "../.local/tmp"),
  TMPDIR: resolve(cwd, "../.local/tmp"),
  DO_NOT_TRACK: "1",
  WRANGLER_SEND_METRICS: "false",
});
const serverLog = createWriteStream(resolve(output, "server.log"));
const server = spawn(
  process.execPath,
  ["node_modules/vite/bin/vite.js", "dev", "--host", "127.0.0.1", "--port", "8080", "--strictPort"],
  { cwd, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
);
server.stdout.pipe(serverLog, { end: false });
server.stderr.pipe(serverLog, { end: false });
const projects = [
  "chromium-mobile",
  "chromium-mobile-reduced-motion",
  "chromium-desktop",
  "chromium-desktop-reduced-motion",
];
const specs = process.argv.includes("--public")
  ? ["e2e/public-pages.spec.ts"]
  : ["e2e/period-comparison.spec.ts", "e2e/public-pages.spec.ts"];
const args = [
  "node_modules/playwright/cli.js",
  "test",
  ...specs,
  ...projects.flatMap((p) => ["--project", p]),
  "--workers=2",
  "--reporter=line,json",
  "--update-snapshots=none",
  "--output",
  resolve(output, "artifacts"),
];
const startedAt = new Date().toISOString();
let exitCode = 1;
let startupError;
let preflightStatus = "NOT_RUN";
let test;

// A successful SSR response alone does not prove that the browser's client
// module graph loaded. Keep this one-shot readiness result separate from E2E
// assertions, and retain failures instead of silently reloading until green.
async function checkClientReadiness() {
  const startedAt = new Date().toISOString();
  const entryPath = "/node_modules/@tanstack/react-start/dist/plugin/default-entry/client.tsx";
  const pathname = (value) => {
    try {
      return new URL(value).pathname;
    } catch {
      return "[invalid-url]";
    }
  };
  const safeMessage = (value) =>
    String(value)
      .replace(/(?:https?|wss?):\/\/[^\s"'<>]+/g, pathname)
      .slice(0, 1500);
  const allowed = (value, socket = false) => {
    try {
      const url = new URL(value);
      return (
        url.hostname === "127.0.0.1" &&
        url.port === "8080" &&
        url.protocol === (socket ? "ws:" : "http:")
      );
    } catch {
      return false;
    }
  };
  const report = {
    startedAt,
    endedAt: null,
    status: "FAIL",
    attempts: 1,
    browser: "fresh Microsoft Edge context; no stored session",
    network: "only 127.0.0.1:8080 HTTP/WebSocket allowed; service workers blocked",
    entry: { pathname: entryPath, status: null },
    hydratedMenu: false,
    pageErrors: [],
    httpErrors: [],
    failedRequests: [],
    blockedRequests: [],
    error: null,
  };
  const blocked = new WeakSet();
  let browser;
  let collecting = true;
  try {
    browser = await chromium.launch({ executablePath: edge, headless: true, env });
    const context = await browser.newContext({
      viewport: { width: 420, height: 900 },
      serviceWorkers: "block",
    });
    await context.route("**/*", (route) => {
      const request = route.request();
      if (allowed(request.url())) return route.continue();
      blocked.add(request);
      report.blockedRequests.push({ pathname: pathname(request.url()), transport: "HTTP" });
      return route.abort();
    });
    await context.routeWebSocket("**/*", (socket) => {
      if (allowed(socket.url(), true)) return socket.connectToServer();
      report.blockedRequests.push({ pathname: pathname(socket.url()), transport: "WebSocket" });
      return socket.close();
    });
    context.on("requestfailed", (request) => {
      if (!collecting) return;
      report.failedRequests.push({
        pathname: pathname(request.url()),
        failure: safeMessage(request.failure()?.errorText ?? "request_failed"),
        intentionallyBlocked: blocked.has(request),
      });
    });
    context.on("response", (response) => {
      if (!collecting) return;
      const url = response.url();
      if (allowed(url) && pathname(url) === entryPath) report.entry.status = response.status();
      if (response.status() >= 400)
        report.httpErrors.push({ pathname: pathname(url), status: response.status() });
    });
    const page = await context.newPage();
    page.on("pageerror", (error) => {
      if (collecting) report.pageErrors.push(safeMessage(error.message));
    });
    await page.goto(env.E2E_BASE_URL, { waitUntil: "networkidle", timeout: 60_000 });
    if (report.entry.status !== 200) throw Error("client_entry_http_200_required");
    const header = page.getByTestId("site-header");
    // Opening the mobile navigation requires the actual hydrated React handler.
    await header.getByRole("button", { name: "전체 메뉴", exact: true }).click({ timeout: 10_000 });
    await page
      .getByRole("navigation", { name: "펼친 메뉴" })
      .getByRole("link", { name: "실시간 상담", exact: true })
      .waitFor({ state: "visible", timeout: 10_000 });
    report.hydratedMenu = true;
    await page.waitForLoadState("networkidle", { timeout: 10_000 });
    // Deliberately blocked external fonts/resources are recorded separately;
    // every unexpected request failure, HTTP error and page error fails startup.
    if (
      report.pageErrors.length ||
      report.httpErrors.length ||
      report.failedRequests.some((r) => !r.intentionallyBlocked)
    )
      throw Error("client_readiness_failed_see_preflight_evidence");
    report.status = "PASS";
  } catch (error) {
    report.error = safeMessage(error instanceof Error ? error.message : error);
    throw Error("Client readiness failed; inspect preflight.json");
  } finally {
    collecting = false;
    try {
      if (browser) await browser.close();
    } finally {
      report.endedAt = new Date().toISOString();
      writeFileSync(resolve(output, "preflight.json"), JSON.stringify(report, null, 2));
    }
  }
}

try {
  let ready = false;
  for (let i = 0; i < 180; i++) {
    if (server.exitCode !== null) throw Error("Vite exited " + server.exitCode);
    try {
      const r = await fetch("http://127.0.0.1:8080/@vite/client", {
        signal: AbortSignal.timeout(1500),
      });
      await r.arrayBuffer();
      if (r.ok) {
        ready = true;
        break;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  if (!ready) throw Error("Vite startup timeout");
  // Warm the SSR graph before concurrent requests, without credentials or writes.
  await (
    await fetch("http://127.0.0.1:8080/", { signal: AbortSignal.timeout(60000) })
  ).arrayBuffer();
  preflightStatus = "RUNNING";
  await checkClientReadiness();
  preflightStatus = "PASS";
  const testLog = createWriteStream(resolve(output, "tests.log"));
  test = spawn(process.execPath, args, {
    cwd,
    env,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  test.stdout.pipe(testLog, { end: false });
  test.stderr.pipe(testLog, { end: false });
  test.stdout.pipe(process.stdout);
  test.stderr.pipe(process.stderr);
  exitCode = await new Promise((r) => test.once("close", (code) => r(code ?? 1)));
  testLog.end();
} catch (e) {
  if (preflightStatus === "RUNNING") preflightStatus = "FAIL";
  startupError = e.message;
} finally {
  if (test && test.exitCode === null)
    spawnSync("taskkill", ["/PID", String(test.pid), "/T", "/F"], {
      windowsHide: true,
      stdio: "ignore",
    });
  if (server.exitCode === null)
    spawnSync("taskkill", ["/PID", String(server.pid), "/T", "/F"], {
      windowsHide: true,
      stdio: "ignore",
    });
  serverLog.end();
  const report = {
    startedAt,
    sourceHashBefore,
    sourceHashAfter: sourceFingerprint(cwd),
    endedAt: new Date().toISOString(),
    command: [process.execPath, ...args],
    cwd,
    projects,
    specs,
    db: "NONE; empty service environment; local synthetic UI fixture only",
    externalRequests: "non-loopback HTTP/WebSocket blocked",
    browser: edge,
    exitCode,
    startupError,
    preflightStatus,
    preflight: preflightStatus === "NOT_RUN" ? null : "preflight.json",
  };
  writeFileSync(resolve(output, "run.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ output, exitCode, startupError }));
  process.exitCode = exitCode;
}
