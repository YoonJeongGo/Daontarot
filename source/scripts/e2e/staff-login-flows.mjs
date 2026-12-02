import path from "node:path";
import { randomUUID } from "node:crypto";
import { createHarness, readPrivateJson } from "./isolated-harness.mjs";

/** Existing six synthetic accounts only. No account/role/recovery changes. */
export async function runStaffLogin(h) {
  const { ensure, expect, visit } = h;
  const defaults = {
    customer_a: "/mypage",
    customer_b: "/mypage",
    assigned_counselor: "/counselor-profile",
    unrelated_counselor: "/counselor-profile",
    admin: "/admin",
    ops_viewer: "/ops/dashboard",
  };
  const proof = (h.proof.staffLogin = {
    originalRequirementIds: ["CM-0202"],
    roleWrites: 0,
    newAccounts: 0,
    passwordResetRequests: 0,
    externalMessages: 0,
    externalOAuth: 0,
    defaults: [],
    returns: [],
    responsive: [],
    recovery: "BLOCKED_EXTERNAL_POLICY; support entry only, no OTP or email recovery sent",
  });
  const readyButton = async (page) => {
    await page.waitForFunction(() => {
      const el = document.querySelector("#staff-id");
      const key = el && Object.keys(el).find((k) => k.startsWith("__reactProps$"));
      return key && typeof el[key].onChange === "function" && !el.disabled;
    });
  };
  for (const [role, expected] of Object.entries(defaults)) {
    await h.step("staff_current_real_login_destination", role, async () => {
      await h.fresh(role, "staff_default_destination");
      const page = h.sessions.get(role).page;
      ensure(new URL(page.url()).pathname === expected, "EXACT_ROLE_DESTINATION_REQUIRED");
      await expect(page.getByText("계정 확인 중", { exact: true })).toHaveCount(0);
      proof.defaults.push({
        role,
        destination: expected,
        origin: "actual_password_login_in_harness_ready",
      });
    });
  }
  for (const [role, target, expected] of [
    ["customer_a", "/admin", "/mypage"],
    ["customer_b", "https://outside.invalid/untrusted", "/mypage"],
    ["assigned_counselor", "/ops/dashboard", "/counselor-profile"],
    ["unrelated_counselor", "/staff-login", "/counselor-profile"],
    ["ops_viewer", "/admin/operators", "/ops/dashboard"],
    ["admin", "/support", "/support"],
    ["customer_a", "/audio-notes?bookingId=invalid&next=https://outside.invalid", "/audio-notes"],
  ]) {
    await h.step(
      "staff_current_account_verified_return_" + proof.returns.length,
      role,
      async () => {
        const page = await visit(role, "/staff-login?redirectTo=" + encodeURIComponent(target));
        await readyButton(page);
        await page.getByRole("button", { name: "현재 계정으로 계속", exact: true }).click();
        await page.waitForURL((url) => url.pathname + url.search === expected);
        await h.fresh(role, "staff_after_return");
        proof.returns.push({
          role,
          requested: target,
          destination: expected,
          realCallerCheck: true,
        });
      },
    );
  }
  await h.step("staff_anonymous_failure_support_and_responsive_controls", "anonymous", async () => {
    const page = await visit("anonymous", "/staff-login");
    await readyButton(page);
    const credentials = readPrivateJson(h.config.accountsFile),
      actor = credentials.accounts.customer_a;
    ensure(
      credentials.projectId === h.target.projectId &&
        actor.userId === h.actorId("customer_a") &&
        actor.email.endsWith(".invalid"),
      "EXISTING_SYNTHETIC_IDENTITY_REQUIRED",
    );
    await page.getByLabel("아이디", { exact: true }).fill(actor.email);
    await page.getByLabel("비밀번호", { exact: true }).fill("invalid-synthetic-" + randomUUID());
    const auth = page.waitForResponse(
      (response) =>
        new URL(response.url()).origin === h.target.apiUrl &&
        new URL(response.url()).pathname === "/auth/v1/token" &&
        response.request().method() === "POST",
    );
    await page.getByRole("button", { name: "로그인", exact: true }).click();
    const response = await auth;
    ensure(response.status() === 400, "ACTUAL_INVALID_PASSWORD_RESPONSE_REQUIRED");
    proof.failedPasswordRequests = 1;
    await expect(page.getByRole("alert")).toHaveText("아이디 또는 비밀번호를 확인해 주세요.");
    await expect(page.getByRole("alert")).toBeFocused();
    await expect(page.getByLabel("비밀번호", { exact: true })).toHaveValue("");
    await page.getByLabel("아이디", { exact: true }).fill("");
    try {
      for (const [width, font] of [
        [360, 100],
        [390, 100],
        [768, 100],
        [1365, 100],
        [390, 200],
      ]) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate((value) => {
          document.documentElement.style.fontSize = value === 100 ? "" : value + "%";
        }, font);
        await expect(
          page.getByRole("heading", { name: "상담사·운영자 로그인", exact: true }),
        ).toBeVisible();
        await expect
          .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
          .toBeLessThanOrEqual(1);
        const controls = [
          page.getByLabel("아이디", { exact: true }),
          page.getByLabel("비밀번호", { exact: true }),
          page.getByRole("button", { name: "로그인", exact: true }),
          page
            .getByRole("navigation", { name: "로그인 도움" })
            .getByRole("link", { name: "로그인 도움", exact: true }),
        ];
        for (const control of controls) {
          await control.scrollIntoViewIfNeeded();
          await control.focus();
          await expect(control).toBeFocused();
          const hit = await control.evaluate((el) => {
            const r = el.getBoundingClientRect(),
              p = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
            return (
              r.left >= -1 &&
              r.right <= innerWidth + 1 &&
              r.top >= -1 &&
              r.bottom <= innerHeight + 1 &&
              !!p &&
              (p === el || el.contains(p))
            );
          });
          ensure(hit, "STAFF_CONTROL_KEYBOARD_HIT_REQUIRED");
        }
        await page
          .getByRole("heading", { name: "상담사·운영자 로그인", exact: true })
          .scrollIntoViewIfNeeded();
        const file = await h.screenshot("anonymous", `staff-login-${width}-font${font}`);
        proof.responsive.push({
          width,
          font,
          file: path.basename(file),
          automatic: true,
          visuallyReviewed: false,
        });
      }
    } finally {
      await page.setViewportSize({ width: 1365, height: 900 });
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "";
      });
    }
    await page
      .getByRole("navigation", { name: "로그인 도움" })
      .getByRole("link", { name: "로그인 도움", exact: true })
      .click();
    await page.waitForURL((url) => url.pathname === "/help");
    await expect(page.locator("main")).toBeVisible();
    proof.publicHelp = true;
  });
  const reset = (h.proof.resetPasswordInitialization = {
    originalRequirementIds: ["CM-0203"],
    passwordUpdates: 0,
    recoveryRequests: 0,
    actualRecoveryCompleted: false,
  });
  const observe = (request) => {
    const url = new URL(request.url());
    if (url.origin !== h.target.apiUrl) return;
    if (url.pathname === "/auth/v1/user" && request.method() === "PUT") reset.passwordUpdates++;
    if (["/auth/v1/recover", "/auth/v1/otp", "/auth/v1/resend"].includes(url.pathname))
      reset.recoveryRequests++;
  };
  const contexts = [h.sessions.get("anonymous").context, h.sessions.get("customer_a").context];
  for (const context of contexts) context.on("request", observe);
  try {
    await h.step(
      "reset_guest_initialization_finishes_without_password_or_recovery_request",
      "anonymous",
      async () => {
        const page = await visit("anonymous", "/reset-password");
        await expect(
          page.getByRole("heading", { name: "유효하지 않은 링크예요", exact: true }),
        ).toBeVisible();
        await expect(page.getByLabel("새 비밀번호 (6자 이상)", { exact: true })).toHaveCount(0);
        await expect(page.getByRole("link", { name: "회원 로그인", exact: true })).toHaveAttribute(
          "href",
          "/login",
        );
        await expect(page.getByRole("link", { name: "로그인 도움", exact: true })).toHaveAttribute(
          "href",
          "/help",
        );
        reset.guestInvalid = true;
      },
    );
    await h.step(
      "reset_existing_auth_own_account_form_and_expired_link_are_separate",
      "customer_a",
      async () => {
        const page = await visit("customer_a", "/reset-password");
        await expect(
          page.getByText("현재 로그인한 내 계정의 비밀번호를 변경해요.", { exact: true }),
        ).toBeVisible();
        await expect(page.getByLabel("새 비밀번호 (6자 이상)", { exact: true })).toBeVisible();
        await visit("customer_a", "/reset-password?err=expired");
        await expect(
          page.getByRole("heading", { name: "재설정 링크가 만료되었어요", exact: true }),
        ).toBeVisible();
        await expect(page.getByLabel("새 비밀번호 (6자 이상)", { exact: true })).toHaveCount(0);
        ensure(
          reset.passwordUpdates === 0 && reset.recoveryRequests === 0,
          "RESET_INSPECTION_MUST_NOT_CHANGE_PASSWORD_OR_SEND",
        );
        reset.existingOwnFormVerified = true;
        reset.expiredLinkNoForm = true;
      },
    );
  } finally {
    for (const context of contexts) context.off("request", observe);
  }
  return proof;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  let h;
  try {
    const i = process.argv.indexOf("--config");
    h = await createHarness({
      configPath: i >= 0 ? process.argv[i + 1] : process.argv[2],
      label: "staff-login",
      minimumSql: 149,
    });
    await h.ready();
    await runStaffLogin(h);
  } catch (error) {
    if (h)
      await h.step("staff_login_unexpected", "anonymous", async () => {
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
    if (h) {
      const result = await h.finish();
      process.exitCode = result.status === "PASS" ? 0 : 1;
    }
  }
}
