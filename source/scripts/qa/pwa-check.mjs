import { localWorker, fixtureContext } from "./local-worker.mjs";
import assert from "node:assert/strict";
const env = await localWorker();
try {
  const manifest = await (await fetch(env.origin + "/manifest.webmanifest")).json();
  assert.equal(manifest.display, "standalone");
  assert.deepEqual(
    manifest.shortcuts.map((s) => s.url),
    ["/instant", "/consult", "/messages", "/mypage"],
  );
  for (const item of manifest.icons) assert.equal((await fetch(env.origin + item.src)).status, 200);
  for (const path of ["/mcp", "/.mcp/list-tools", "/.well-known/oauth-protected-resource"]) {
    const res = await fetch(env.origin + path, { headers: { accept: "text/html" } });
    assert.equal(res.status, 404, path);
  }
  const page = await fixtureContext(env, { width: 375, height: 812, app: true });
  page.setDefaultTimeout(10000);
  await page.goto(env.origin);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  if (process.env.DAON_SHOTS)
    await page.screenshot({
      path: process.env.DAON_SHOTS + "/home.jpg",
      quality: 85,
      animations: "disabled",
    });
  await page.goto(env.origin + "/mypage");
  await page.locator("main h1").waitFor();
  env.disconnect(true);
  await page.goto(env.origin + "/messages");
  await page.getByText("인터넷 연결을 확인해 주세요").waitFor();
  const cache = await page.evaluate(async () =>
    Promise.all(
      (await caches.keys()).map(async (key) =>
        (await (await caches.open(key)).keys()).map((r) => new URL(r.url).pathname),
      ),
    ),
  );
  assert.deepEqual(cache.flat(), ["/offline.html"]);
  env.disconnect(false);
  await page.getByRole("button", { name: "다시 시도" }).tap();
  await page.getByText("상담사 문의", { exact: true }).first().waitFor();
  assert.equal(new URL(page.url()).pathname, "/messages");
  console.log("PASS · 앱 바로가기, 아이콘, 폐기 경로 404, 오프라인 안내·캐시·연결 복구");
} finally {
  await env.close();
}
