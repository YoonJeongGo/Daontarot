import path from "node:path";
import { createHarness, digest } from "./isolated-harness.mjs";
import {
  localLoginAtReturn,
  localLogoutPage,
  verifyLocalEmailFailure,
} from "./local-login-return.mjs";

// Read-only ownership/entry proof. Actual local Auth UI; no new coupons or policies.
export async function runCouponEntry(h) {
  const { ensure, expect, step } = h,
    destination = "/benefits?view=coupons",
    page = h.sessions.get("anonymous").page;
  const proof = (h.proof.couponEntry = {
    requirementId: "CM-0087-01",
    newPolicies: 0,
    newCoupons: 0,
    newQuotes: 0,
    walletWrites: 0,
    externalKakao: "NOT_RUN",
    mechanism: "ACTUAL_LOCAL_EMAIL_FORM_AND_OWNED_BENEFIT_WALLET",
    requeries: 0,
  });
  const snapshot = async () =>
    digest(
      (
        await h.handle
          .sql`SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY c.id),'[]') data FROM private.benefit_coupons c`
      )[0].data,
    );
  const before = await snapshot();
  const loginUrl = (u) =>
    u.pathname === "/login" && u.searchParams.get("redirectTo") === destination;
  const privateAbsent = async () => {
    await expect(page.locator('[data-testid^="benefit-coupon-"]')).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "내 쿠폰", exact: true })).toHaveCount(0);
  };
  const ownedVisible = async () => {
    await expect(page.getByRole("heading", { name: "쿠폰함", exact: true })).toBeVisible();
    const heading = page.getByRole("heading", { name: "내 쿠폰", exact: true });
    await expect(heading).toBeVisible();
    await expect(heading).toBeFocused();
    const ids = await page
      .locator('[data-testid^="benefit-coupon-"]')
      .evaluateAll((nodes) =>
        nodes.map((n) => n.getAttribute("data-testid").replace("benefit-coupon-", "")),
      );
    const rows = await h.handle
      .sql`SELECT id FROM private.benefit_coupons WHERE owner_id=${h.actorId("customer_a")}::uuid ORDER BY id`;
    ensure(
      ids.length > 0 && JSON.stringify(ids.sort()) === JSON.stringify(rows.map((r) => r.id).sort()),
      "COUPON_ENTRY_OWNER_SET_MISMATCH",
    );
    proof.requeries++;
  };
  await step(
    "coupon_public_menu_autologin_real_auth_return_focus_reload_back",
    "anonymous",
    async () => {
      await page.goto(h.target.appOrigin + "/");
      const menu = page.getByRole("button", { name: "전체 메뉴", exact: true });
      await expect
        .poll(() =>
          menu.evaluate((el) =>
            Object.keys(el).some(
              (k) => k.startsWith("__reactProps$") && typeof el[k].onClick === "function",
            ),
          ),
        )
        .toBe(true);
      await menu.click();
      await page
        .getByRole("navigation", { name: "펼친 메뉴" })
        .getByRole("link", { name: "쿠폰함", exact: true })
        .click();
      await page.waitForURL(loginUrl);
      await privateAbsent();
      await verifyLocalEmailFailure(h, page, "customer_a");
      await localLoginAtReturn(h, page, "customer_a");
      await page.waitForURL(
        (u) => u.pathname === "/benefits" && u.searchParams.get("view") === "coupons",
      );
      await ownedVisible();
      await page.reload();
      await ownedVisible();
      await page.goBack();
      await page.waitForURL((u) => u.pathname === "/");
    },
  );
  await step(
    "coupon_direct_entry_valid_session_and_local_logout_recheck",
    "anonymous",
    async () => {
      await page.goto(h.target.appOrigin + destination);
      await ownedVisible();
      await localLogoutPage(h, page);
      await page.waitForURL(loginUrl);
      await privateAbsent();
      await page.goto(
        h.target.appOrigin +
          destination +
          "&ownerId=" +
          h.actorId("customer_b") +
          "&redirectTo=https://outside.invalid",
      );
      await page.waitForURL(loginUrl);
      await privateAbsent();
      await localLoginAtReturn(h, page, "customer_a");
      await page.waitForURL(
        (u) => u.pathname === "/benefits" && u.searchParams.get("view") === "coupons",
      );
      await ownedVisible();
    },
  );
  await step(
    "coupon_invalid_view_does_not_trigger_unsafe_redirect_or_private_read",
    "anonymous",
    async () => {
      await localLogoutPage(h, page);
      await page.goto(
        h.target.appOrigin + "/benefits?view=invalid&redirectTo=https://outside.invalid",
      );
      await expect(page.getByRole("heading", { name: "내 혜택", exact: true })).toBeVisible();
      await expect(page.getByRole("link", { name: "로그인 후 확인", exact: true })).toBeVisible();
      ensure(
        new URL(page.url()).origin === h.target.appOrigin &&
          new URL(page.url()).pathname === "/benefits",
        "COUPON_INVALID_VIEW_REDIRECTED",
      );
      await privateAbsent();
    },
  );
  await step("coupon_entry_preserves_existing_coupon_records", "admin", async () => {
    ensure((await snapshot()) === before, "COUPON_ENTRY_MUTATED_RECORDS");
    proof.existingCouponRecordsPreserved = true;
  });
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  let h;
  try {
    const flag = process.argv.indexOf("--config");
    h = await createHarness({
      configPath: flag >= 0 ? process.argv[flag + 1] : process.argv[2],
      label: "coupon-entry",
      minimumSql: 151,
    });
    await h.ready();
    await runCouponEntry(h);
  } catch (error) {
    if (h)
      await h.step("coupon_entry_unexpected", "anonymous", async () => {
        throw error;
      });
    else
      console.log(
        JSON.stringify({
          status: "NOT_RUN",
          code: error.safeCode ?? error.code ?? "HARNESS_PREFLIGHT_FAILED",
          secretsPrinted: false,
        }),
      );
    process.exitCode = 1;
  } finally {
    if (h) process.exitCode = (await h.finish()).status === "PASS" ? 0 : 1;
  }
}
