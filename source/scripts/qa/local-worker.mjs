import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";
import http from "node:http";
import { chromium } from "@playwright/test";
const { Miniflare, convertV4MiniflareOptions } = createRequire(import.meta.url)("miniflare");
export async function localWorker() {
  const root = path.resolve(".output/server"),
    pub = path.resolve(".output/public");
  const modules = [
    "index.mjs",
    ...fs
      .readdirSync(root, { recursive: true })
      .filter((x) => x !== "index.mjs" && /\.(?:mjs|wasm|js)$/.test(x)),
  ].map((f) => ({
    type: f.endsWith(".wasm") ? "CompiledWasm" : "ESModule",
    path: path.join(root, f),
    contents: fs.readFileSync(path.join(root, f), f.endsWith(".wasm") ? undefined : "utf8"),
  }));
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules,
      modulesRoot: root,
      compatibilityDate: "2025-09-24",
      compatibilityFlags: ["nodejs_compat"],
      host: "127.0.0.1",
      port: 0,
      outboundService: () => new Response("blocked", { status: 403 }),
    }),
  );
  await mf.ready;
  let networkDown = false;
  const server = http.createServer(async (req, res) => {
    if (networkDown) {
      req.socket.destroy();
      return;
    }
    try {
      const url = new URL(req.url, "http://localhost"),
        file = path.join(pub, url.pathname);
      if (file.startsWith(pub + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) {
        const bytes = fs.readFileSync(file);
        res.setHeader(
          "Content-Type",
          {
            ".css": "text/css",
            ".js": "application/javascript",
            ".jpg": "image/jpeg",
            ".webp": "image/webp",
            ".png": "image/png",
            ".webmanifest": "application/manifest+json",
            ".html": "text/html; charset=utf-8",
            ".svg": "image/svg+xml",
            ".ico": "image/x-icon",
            ".woff2": "font/woff2",
          }[path.extname(file)] ?? "application/octet-stream",
        );
        return res.end(bytes);
      }
      const r = await mf.dispatchFetch("http://127.0.0.1:" + server.address().port + req.url, {
        redirect: "manual",
        headers: {
          accept: req.headers.accept ?? "*/*",
          "user-agent": req.headers["user-agent"] || "",
        },
      });
      res.writeHead(r.status, Object.fromEntries(r.headers));
      res.end(Buffer.from(await r.arrayBuffer()));
    } catch {
      res.writeHead(500);
      res.end();
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const origin = "http://127.0.0.1:" + server.address().port;
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: ["--disable-dev-shm-usage"],
  });
  return {
    browser,
    origin,
    disconnect(value) {
      networkDown = value;
    },
    async close() {
      await browser.close();
      server.closeAllConnections();
      server.close();
      await mf.dispose();
    },
  };
}
export const counselor = (i) => "20000000-0000-4000-8000-00000000000" + i;
export const profiles = ["은하", "하늘"].map((name, i) => ({
  id: counselor(i + 1),
  name,
  slug: "fixture-" + i,
  years: i + 3,
  specialty: "관계·직장",
  title: "다온 " + name,
  price_30min: [30000, 45000][i],
}));
export const weekly = Array.from({ length: 7 }, (_, day_of_week) => ({
  day_of_week,
  start_time: "09:00:00",
  end_time: "18:00:00",
  slot_duration_min: 30,
}));
export async function fixtureContext(env, { width, height, app = false }, handle) {
  const context = await env.browser.newContext({
    viewport: { width, height },
    locale: "ko-KR",
    timezoneId: "Asia/Seoul",
    isMobile: width <= 834,
    hasTouch: width <= 834,
    serviceWorkers: app ? "allow" : "block",
    reducedMotion: "reduce",
  });
  await context.routeWebSocket("**/*", (s) => s.close());
  await context.route("**/*", async (r) => {
    const u = new URL(r.request().url());
    if (u.origin === env.origin && !u.pathname.startsWith("/_serverFn/")) return r.continue();
    if (u.origin !== "https://qa.invalid" && u.origin !== env.origin) return r.abort();
    if (handle && (await handle(r, u))) return;
    if (u.origin === env.origin) return r.fulfill({ status: 503, json: { message: "로컬 격리" } });
    return r.fulfill({
      json:
        u.pathname === "/rest/v1/tarotists"
          ? profiles
          : u.pathname.endsWith("/tarotist_availability")
            ? weekly
            : [],
    });
  });
  const page = await context.newPage();
  return page;
}
