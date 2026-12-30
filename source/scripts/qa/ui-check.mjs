// Run via node scripts/qa/run.mjs --ui-only to stay inside the isolated fixture.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { localWorker, fixtureContext, counselor } from "./local-worker.mjs";

const day = new Date(Date.now() + (48 + 9) * 3600_000).toISOString().slice(0, 10);
const booking = "/consult?tarotistId=" + counselor(1) + "&date=" + day + "&time=10%3A30";
const entries = [
  "/",
  booking,
  "/instant",
  "/messages",
  "/login",
  "/mypage",
  "/counselor-dashboard",
  "/counselor-bookings",
  "/admin",
  "/support",
  "/counselors",
  "/pricing",
  "/search",
  "/reviews",
  "/staff-login",
  "/community",
  "/checkout",
  "/reserve",
  "/questions",
  "/policies",
  "/account-settings",
  "/benefits",
  "/notices",
  "/news",
  "/help",
  "/payments/history",
  "/videos",
  "/trial-deals",
  "/tarotist-availability",
  "/consult",
];
const needsLogin = new Set(["/admin", "/checkout", "/tarotist-availability"]);
const env = await localWorker();
const report = [];
const byName = (page, role, name) => page.getByRole(role, { name, exact: true });
async function inspect(page, entry, width) {
  const url = new URL(entry, env.origin);
  await page.goto(url.href, { waitUntil: "load" });
  const expected = needsLogin.has(entry) ? "/login" : url.pathname;
  await page.waitForURL((next) => next.pathname === expected);
  const main = page.getByRole("main");
  await main.getByRole("heading", { level: 1 }).waitFor();
  if (entry === booking) {
    await page.locator('[data-testid="slot-10:30"][aria-pressed="true"]').waitFor();
    assert.equal(await page.locator("#consult-memo, #consult-name").count(), 0);
  }
  assert.equal(await main.count(), 1);
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
    true,
    entry,
  );
  await byName(page, "link", "본문 바로가기").press("Enter");
  await page.waitForFunction(() => document.activeElement?.tagName === "MAIN");
  await page.addScriptTag({ path: "node_modules/axe-core/axe.min.js" });
  const violations = await page.evaluate(async () => {
    const result = await window.axe.run({
      runOnly: {
        type: "tag",
        values: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa", "best-practice"],
      },
    });
    return result.violations.map(({ id, nodes }) => ({ id, targets: nodes.map((n) => n.target) }));
  });
  report.push({ width, entry, landed: expected, violations });
}

async function checkMenu(page) {
  await page.goto(env.origin + "/");
  const toggle = byName(page, "button", "전체 메뉴");
  await toggle.press("Enter");
  const panel = page.getByRole("dialog");
  const box = byName(panel, "searchbox", "메뉴 검색");
  await box.fill("상담실");
  await byName(panel, "link", "선생님 상담실").waitFor();
  assert.equal(await panel.getByRole("link", { name: "예약 상담", exact: true }).count(), 0);
  await box.fill("없는메뉴");
  await panel.getByText(/일치하는 메뉴가 없어요/).waitFor();
  await byName(panel, "button", "메뉴 검색 초기화").click();
  assert.equal(await box.inputValue(), "");
  assert.ok(await box.evaluate((el) => document.activeElement === el));
  await box.fill("예약  상담");
  await byName(panel, "link", "예약 상담").waitFor();
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden" });
  await page.waitForFunction(
    () => document.activeElement?.getAttribute("aria-label") === "전체 메뉴",
  );
  await toggle.press("Enter");
  assert.equal(await box.inputValue(), "");
  await byName(panel, "link", "예약 상담").press("Enter");
  await page.waitForURL((u) => u.pathname === "/consult");
  await panel.waitFor({ state: "hidden" });
}
try {
  for (const [width, height] of [
    [320, 700],
    [1440, 900],
  ]) {
    const page = await fixtureContext(env, { width, height });
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on("pageerror", (err) => errors.push(err.message));
    for (const entry of entries) {
      await inspect(page, entry, width);
      console.log(
        width,
        entry.split("?")[0],
        report.at(-1).violations.map((v) => v.id),
      );
    }
    await checkMenu(page);
    assert.deepEqual(errors, []);
    await page.context().close();
  }
  assert.equal(report.length, entries.length * 2);
  assert.deepEqual(
    report.filter((check) => check.violations.length),
    [],
  );
  console.log("PASS", report.length, "UI entry checks + 2 keyboard menu journeys");
} finally {
  if (process.env.DAON_SHOTS)
    fs.writeFileSync(path.join(process.env.DAON_SHOTS, "ui.json"), JSON.stringify(report, null, 2));
  await env.close();
}
