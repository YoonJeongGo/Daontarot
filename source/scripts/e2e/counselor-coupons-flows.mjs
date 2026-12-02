import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { app, createHarness, digest, readPrivateJson } from "./isolated-harness.mjs";

// One new owned policy/coupon, two quotes at most. No wallet funding, global policy
// switch, old fixture reset, booking/PG mutation or external provider request.
export async function runCounselorCoupons(h) {
  const { ensure, expect, ok, rpc, step, visit } = h;
  const sqlFile = "supabase/migrations/20261030040000_reference_counselor_coupons.sql";
  ensure(
    h.handle.ledger.some(
      (row) =>
        row.file === sqlFile && row.sha256 === digest(fs.readFileSync(path.join(app, sqlFile))),
    ),
    "COUPON_SQL_NOT_APPLIED",
  );
  const statePath = path.join(h.config.outputDirectory, "coupons-owned-flow.local-secret.json");
  const admin = () =>
    rpc("admin", "counselor_coupon_admin").then((r) => ok(r, "COUPON_ADMIN_READ"));
  const wallet = (role = "customer_a") =>
    rpc(role, "benefit_dashboard", { _page: 1 }).then((r) => ok(r, "COUPON_WALLET_READ"));
  const dashboard = (role = "customer_a") =>
    rpc(role, "coupon_quote_dashboard").then((r) => ok(r, "COUPON_QUOTE_READ"));
  const catalog = await admin();
  const [counselor] = await h.handle
    .sql`SELECT id,name,price_30min FROM public.tarotists WHERE user_id=${h.actorId("assigned_counselor")}::uuid AND is_active ORDER BY id LIMIT 1`;
  ensure(
    counselor && counselor.price_30min > 1 && catalog.available,
    "COUPON_SYNTHETIC_PRECONDITIONS_REQUIRED",
  );
  const freshFixture = !fs.existsSync(statePath),
    state = freshFixture
      ? {
          schemaVersion: 1,
          projectId: h.target.projectId,
          syntheticOnly: true,
          adminId: h.actorId("admin"),
          ownerId: h.actorId("customer_a"),
          counselorId: counselor.id,
          marker: "합성 상담사 쿠폰 " + h.runId,
          policyId: null,
          couponId: null,
          quoteIds: [],
          completed: false,
          attempts: [],
        }
      : readPrivateJson(statePath);
  ensure(
    state.schemaVersion === 1 &&
      state.projectId === h.target.projectId &&
      state.syntheticOnly &&
      state.adminId === h.actorId("admin") &&
      state.ownerId === h.actorId("customer_a") &&
      state.counselorId === counselor.id,
    "COUPON_OWNED_STATE_MISMATCH",
  );
  const save = () =>
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  const attempt = {
    runId: h.runId,
    sourceFingerprint: h.proof.sourceFingerprint,
    appRequests: [],
    readOnlyRequery: state.completed,
  };
  state.attempts.push(attempt);
  save();
  h.proof.coupons = {
    freshFixture,
    readOnlyRequery: state.completed,
    maximumNewPolicies: 1,
    maximumNewCoupons: 1,
    maximumNewQuotes: 2,
    operatingPriceChanges: 0,
    bookingWrites: 0,
    directDatabaseWrites: 0,
    externalPayments: 0,
    externalSends: 0,
    applicationMutations: [],
  };
  const existing = catalog.items.filter((o) => o.title === state.marker);
  ensure(existing.length <= 1, "COUPON_DUPLICATE_OWNED_POLICY");
  if (!state.policyId && existing[0]) {
    const [audit] = await h.handle
      .sql`SELECT count(*)::int n FROM private.coupon_offer_audit WHERE policy_id=${existing[0].policyId}::uuid AND actor_id=${state.adminId}::uuid AND action='created'`;
    ensure(audit.n === 1, "COUPON_POLICY_RECOVERY_AUDIT_REQUIRED");
    state.policyId = existing[0].policyId;
    save();
  }
  const owned = async () => {
    ensure(state.policyId, "COUPON_POLICY_REQUIRED");
    const o = (await admin()).items.find((o) => o.policyId === state.policyId);
    ensure(
      o && o.title === state.marker && o.counselorId === state.counselorId,
      "COUPON_OWNED_POLICY_CHANGED",
    );
    return o;
  };
  if (state.policyId) {
    const matches = (await wallet()).coupons.filter((c) => c.policyId === state.policyId);
    ensure(matches.length <= 1, "COUPON_ISSUANCE_BUDGET");
    if (!state.couponId && matches[0]) {
      state.couponId = matches[0].id;
      save();
    }
  }
  const currentCoupon = async () => {
    ensure(state.couponId, "COUPON_ID_REQUIRED");
    const c = (await wallet()).coupons.find((c) => c.id === state.couponId);
    ensure(c && c.policyId === state.policyId, "COUPON_OWNED_COUPON_CHANGED");
    return c;
  };
  const quotes = async () =>
    (await dashboard()).quotes.filter((q) => q.couponId === state.couponId);
  const baseSettings = digest(
    (await h.handle.sql`SELECT to_jsonb(s) data FROM private.benefit_settings s`)[0].data,
  );
  const beforeBalance = (await wallet()).balance;
  if (!state.couponId)
    ensure(beforeBalance >= 1, "COUPON_EXISTING_TEST_BALANCE_REQUIRED_NO_FUNDING");
  const oldBookings = digest(
    (
      await h.handle
        .sql`SELECT coalesce(jsonb_agg(to_jsonb(b) ORDER BY id),'[]') data FROM public.bookings b`
    )[0].data,
  );
  const reject = (r, code, expected) => {
    h.reject(r, code);
    ensure(JSON.stringify(r.data).includes(expected), code + "_KIND");
  };
  async function hydrated(locator) {
    await expect
      .poll(() =>
        locator.evaluate((el) => {
          const form = el.closest("form");
          return (
            Object.keys(el).some(
              (k) => k.startsWith("__reactProps$") && typeof el[k].onClick === "function",
            ) ||
            (el.type === "submit" &&
              form &&
              Object.keys(form).some(
                (k) => k.startsWith("__reactProps$") && typeof form[k].onSubmit === "function",
              ))
          );
        }),
      )
      .toBe(true);
  }
  async function click(role, locator, label) {
    const page = h.sessions.get(role).page;
    await h.fresh(role, "coupon-app:" + label);
    await expect(locator).toBeEnabled();
    await hydrated(locator);
    const capture = page.waitForRequest(
      (r) =>
        r.method() === "POST" &&
        new URL(r.url()).origin === h.target.appOrigin &&
        new URL(r.url()).pathname.startsWith("/_server") &&
        r.postData()?.includes("requestId"),
    );
    await locator.click();
    const request = await capture,
      response = await request.response();
    ensure(
      response && response.status() !== 401 && response.status() < 500,
      "COUPON_APP_RESPONSE_FAILED",
    );
    const value = { label, path: new URL(request.url()).pathname, body: request.postData() };
    ensure(
      !/access_token|refresh_token|Bearer\s/i.test(value.body),
      "COUPON_CAPTURE_CONTAINS_SESSION",
    );
    attempt.appRequests.push(value);
    h.proof.coupons.applicationMutations.push({
      label,
      role,
      responseStatus: response.status(),
      requestBodySha256: digest(value.body),
    });
    save();
  }
  async function adminPage() {
    const page = await visit("admin", "/mypage");
    await page.getByRole("link", { name: "관리자", exact: true }).click();
    await page.waitForURL((u) => u.pathname === "/admin");
    await page.getByRole("link", { name: "상담사 쿠폰 관리", exact: true }).click();
    await page.waitForURL((u) => u.pathname === "/admin/counselor-coupons");
    await expect(
      page.getByRole("heading", { name: "상담사 쿠폰 관리", exact: true }),
    ).toBeVisible();
    return page;
  }
  async function publish(value) {
    const page = await adminPage();
    const card = page.getByRole("article").filter({ hasText: state.marker });
    await card
      .getByRole("textbox", { name: "게시 변경 사유", exact: true })
      .fill("합성 쿠폰 흐름 검사");
    await click(
      "admin",
      card.getByRole("button", { name: value ? "게시" : "게시 중단", exact: true }),
      value ? "offer-publish" : "offer-unpublish",
    );
    await expect.poll(async () => (await owned()).published).toBe(value);
  }
  async function quotePage() {
    const page = await visit("customer_a", "/benefits");
    const coupon = page.getByTestId("benefit-coupon-" + state.couponId);
    await expect(coupon).toBeVisible();
    await coupon.getByRole("link", { name: "시험 견적", exact: true }).click();
    await page.waitForURL((u) => u.pathname === "/coupon-quotes");
    return page;
  }
  async function createQuote() {
    const page = await quotePage();
    const rows = await quotes(),
      open = rows.find((q) => q.status === "quoted" || q.status === "accepted");
    if (open) return open;
    ensure(rows.length < 2, "COUPON_QUOTE_BUDGET");
    await page
      .getByRole("combobox", { name: "보유 쿠폰", exact: true })
      .selectOption(state.couponId);
    await click(
      "customer_a",
      page.getByRole("button", { name: "견적 확인", exact: true }),
      "quote-create",
    );
    await expect
      .poll(async () => (await quotes()).filter((q) => q.status === "quoted").length)
      .toBe(1);
    const current = (await quotes()).find((q) => q.status === "quoted");
    state.quoteIds = Array.from(new Set([...state.quoteIds, current.id]));
    save();
    return current;
  }
  async function quoteAction(quote, action) {
    const page = await quotePage(),
      card = page.getByTestId("coupon-quote-" + quote.id);
    await click(
      "customer_a",
      card.getByRole("button", {
        name: action === "accept" ? "시험 적용" : "적용 취소",
        exact: true,
      }),
      "quote-" + action,
    );
    await expect
      .poll(async () => (await quotes()).find((q) => q.id === quote.id)?.status)
      .toBe(action === "accept" ? "accepted" : "cancelled");
  }
  async function publicFlow() {
    const page = await visit("anonymous", "/counselors");
    const filter = page.getByRole("checkbox", { name: "쿠폰", exact: true });
    await expect
      .poll(() =>
        filter.evaluate((el) =>
          Object.keys(el).some(
            (k) => k.startsWith("__reactProps$") && typeof el[k].onChange === "function",
          ),
        ),
      )
      .toBe(true);
    await filter.check();
    await page.waitForURL((u) => u.searchParams.get("coupons") === "true");
    const card = page
      .getByRole("article")
      .filter({ has: page.getByRole("link", { name: counselor.name, exact: true }) });
    await expect(card).toBeVisible();
    await card.getByRole("link", { name: "상세 보기", exact: true }).click();
    await page.waitForURL((u) => u.pathname === "/counselors/" + state.counselorId);
    const link = page
      .getByRole("article")
      .filter({ hasText: state.marker })
      .getByRole("link", { name: "로그인하고 쿠폰 받기", exact: true });
    await expect(link).toBeVisible();
    ensure(
      new URL(await link.getAttribute("href"), h.target.appOrigin).searchParams.get(
        "redirectTo",
      ) ===
        "/counselors/" + state.counselorId,
      "COUPON_GUEST_RETURN_MISSING",
    );
  }
  const previous = state.attempts.at(-2);
  const previousFile =
    previous &&
    path.join(h.config.outputDirectory, `counselor-coupons-integration-${previous.runId}.json`);
  const priorProof =
    previousFile && fs.existsSync(previousFile) ? readPrivateJson(previousFile) : null;
  const resumePublicOnly =
    !state.completed &&
    state.quoteIds.length === 2 &&
    priorProof?.sourceStable === true &&
    priorProof.checks
      .filter((c) => c.status === "FAIL")
      .every((c) => c.name === "coupon_public_filter_card_detail_and_guest_return") &&
    [
      "coupon_customer_real_application_claim_existing_wallet_and_quote",
      "coupon_actual_owner_target_quantity_and_generic_use_guards",
      "coupon_real_postgresql_same_quote_race_and_exact_retry",
    ].every((name) => priorProof.checks.some((c) => c.name === name && c.status === "PASS"));
  try {
    if (state.completed) {
      await step("coupon_completed_fixture_read_only_requery", "customer_a", async () => {
        ensure(
          (await currentCoupon()).status === "returned" && !(await owned()).published,
          "COUPON_COMPLETED_STATE_CHANGED",
        );
        ensure(
          (await quotes()).every((q) => q.status === "cancelled"),
          "COUPON_COMPLETED_QUOTE_CHANGED",
        );
      });
      return;
    }
    if (resumePublicOnly) {
      h.proof.coupons.scope =
        "Public discovery correction and existing-state recheck; prior writes and concurrency are not replayed or counted as new success.";
      h.proof.coupons.previousExecution = {
        runId: priorProof.runId,
        sourceFingerprint: priorProof.sourceFingerprint,
      };
      h.proof.coupons.newExchanges = 0;
      h.proof.coupons.newQuotes = 0;
      h.proof.coupons.newConcurrencyRace = false;
      await step("coupon_public_filter_card_detail_guest_recheck", "anonymous", async () => {
        if (!(await owned()).published) await publish(true);
        await publicFlow();
      });
      await step("coupon_prior_quote_results_current_state_recheck", "customer_a", async () => {
        const items = await quotes();
        ensure(
          items.length === 2 &&
            items.every((q) => q.status === "cancelled") &&
            (await currentCoupon()).status === "available",
          "COUPON_RESUME_STATE_CHANGED",
        );
        const page = await quotePage();
        for (const quote of items)
          await expect(page.getByTestId("coupon-quote-" + quote.id)).toContainText("취소됨");
      });
      return;
    }
    await step(
      "coupon_admin_menu_draft_and_publish_without_global_policy_switch",
      "admin",
      async () => {
        if (!state.policyId) {
          const page = await adminPage();
          await page
            .getByRole("combobox", { name: "상담사", exact: true })
            .selectOption(state.counselorId);
          for (const [name, value] of [
            ["쿠폰 이름", state.marker],
            ["변경 사유", "합성 쿠폰 정상 사용 검사"],
          ])
            await page.getByRole("textbox", { name, exact: true }).fill(value);
          for (const [name, value] of [
            ["교환 포인트", "1"],
            ["총 수량", "1"],
            ["1인 한도", "1"],
            ["발급 후 유효일", "1"],
            ["시험 할인액", "1"],
          ])
            await page.getByRole("spinbutton", { name, exact: true }).fill(value);
          const [{ server_now: instant }] = await h.handle
            .sql`SELECT clock_timestamp()::text server_now`;
          for (const [name, delta] of [
            ["시작 시각", -3600000],
            ["종료 시각", 86400000],
          ]) {
            const value = await page.evaluate(
              (iso) => {
                const d = new Date(iso);
                return new Date(d.getTime() - d.getTimezoneOffset() * 60000)
                  .toISOString()
                  .slice(0, 16);
              },
              new Date(Date.parse(instant) + delta).toISOString(),
            );
            await page.getByLabel(name, { exact: true }).fill(value);
          }
          await click(
            "admin",
            page.getByRole("button", { name: "초안 저장", exact: true }),
            "offer-create",
          );
          await expect
            .poll(async () => (await admin()).items.filter((o) => o.title === state.marker).length)
            .toBe(1);
          state.policyId = (await admin()).items.find((o) => o.title === state.marker).policyId;
          save();
        }
        if (!(await owned()).published) await publish(true);
        ensure(
          (
            await rpc("anonymous", "counselor_coupon_list", { _counselor_id: state.counselorId })
          ).data.items.some((o) => o.policyId === state.policyId),
          "COUPON_PUBLIC_OFFER_MISSING",
        );
      },
    );
    ensure(state.policyId, "COUPON_CREATE_STEP_REQUIRED");
    await step("coupon_public_filter_card_detail_and_guest_return", "anonymous", publicFlow);
    await step(
      "coupon_customer_real_application_claim_existing_wallet_and_quote",
      "customer_a",
      async () => {
        if (!state.couponId) {
          const page = await visit("customer_a", "/counselors/" + state.counselorId);
          const offer = page.getByRole("article").filter({ hasText: state.marker });
          await click(
            "customer_a",
            offer.getByRole("button", { name: "쿠폰 받기 · 1 P", exact: true }),
            "coupon-claim",
          );
          await expect
            .poll(
              async () =>
                (await wallet()).coupons.filter((c) => c.policyId === state.policyId).length,
            )
            .toBe(1);
          state.couponId = (await wallet()).coupons.find((c) => c.policyId === state.policyId).id;
          save();
        }
        ensure((await currentCoupon()).targeted, "COUPON_WALLET_TARGET_FLAG");
        const v = await createQuote();
        ensure(
          v.baseAmount === counselor.price_30min &&
            v.discountAmount === 1 &&
            v.finalAmount === counselor.price_30min - 1,
          "COUPON_SERVER_QUOTE_MISMATCH",
        );
        if (v.status === "quoted") await quoteAction(v, "accept");
        ensure((await currentCoupon()).status === "used", "COUPON_APPLICATION_NOT_REFLECTED");
        const page = await quotePage();
        await page.reload();
        await expect(page.getByTestId("coupon-quote-" + v.id)).toContainText("시험 적용됨");
        await h.login("customer_a", h.sessions.get("customer_a"));
        await quotePage();
        await expect(page.getByTestId("coupon-quote-" + v.id)).toContainText("시험 적용됨");
        await quoteAction({ ...v, status: "accepted" }, "cancel");
        ensure((await currentCoupon()).status === "available", "COUPON_CANCEL_NOT_RESTORED");
      },
    );
    await step(
      "coupon_actual_owner_target_quantity_and_generic_use_guards",
      "customer_b",
      async () => {
        const c = await currentCoupon();
        for (const role of h.roles.filter((r) => r !== "admin"))
          reject(
            await rpc(role, "counselor_coupon_publish", {
              _policy_id: state.policyId,
              _publish: false,
              _expected_revision: (await owned()).revision,
              _reason: "합성 거부 검사",
              _request_id: randomUUID(),
            }),
            "COUPON_ADMIN_DENIED_" + role,
            "SUPPORT_FORBIDDEN",
          );
        reject(
          await rpc("customer_b", "coupon_quote_create", {
            _coupon_id: c.id,
            _counselor_id: state.counselorId,
            _product_code: "booking_30",
            _quantity: 1,
            _request_id: randomUUID(),
          }),
          "COUPON_OTHER_OWNER_DENIED",
          "COUPON_NOT_FOUND",
        );
        reject(
          await rpc("customer_a", "coupon_quote_create", {
            _coupon_id: c.id,
            _counselor_id: state.counselorId,
            _product_code: "booking_30",
            _quantity: 2,
            _request_id: randomUUID(),
          }),
          "COUPON_QUANTITY_DENIED",
          "COUPON_INVALID",
        );
        reject(
          await rpc("customer_a", "benefit_coupon_action", {
            _id: c.id,
            _action: "use",
            _expected_revision: c.revision,
            _request_id: randomUUID(),
          }),
          "COUPON_GENERIC_USE_DENIED",
          "COUPON_QUOTE_REQUIRED",
        );
      },
    );
    await step("coupon_real_postgresql_same_quote_race_and_exact_retry", "customer_a", async () => {
      const v = await createQuote();
      ensure(v.status === "quoted", "COUPON_RACE_REQUIRES_UNAPPLIED_QUOTE");
      const args = { _id: v.id, _action: "accept", _expected_revision: v.revision };
      const requests = [randomUUID(), randomUUID()].map((_request_id) => ({
        ...args,
        _request_id,
      }));
      attempt.raceRequests = requests;
      save();
      const values = await Promise.all(
        requests.map((body) => rpc("customer_a", "coupon_quote_action", body)),
      );
      ensure(values.filter((r) => r.ok).length === 1, "COUPON_RACE_WINNER_COUNT");
      const win = values.findIndex((r) => r.ok);
      reject(values[1 - win], "COUPON_RACE_LOST", "COUPON_CONFLICT");
      const again = ok(
        await rpc("customer_a", "coupon_quote_action", requests[win]),
        "COUPON_EXACT_RETRY",
      );
      ensure(again.revision === values[win].data.revision, "COUPON_RETRY_DUPLICATED");
      await quoteAction(again, "cancel");
    });
    await step("coupon_responsive_real_quote_content", "customer_a", async () => {
      const page = await quotePage();
      for (const width of [360, 390, 768, 1365]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(page.getByRole("heading", { name: "시험 견적", exact: true })).toBeVisible();
        ensure(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
          "COUPON_OVERFLOW_" + width,
        );
        await h.screenshot("customer_a", "quotes-" + width);
      }
      await page.setViewportSize({ width: 390, height: 900 });
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      ensure(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        "COUPON_TEXT200_OVERFLOW",
      );
      await h.screenshot("customer_a", "quotes-390-text200");
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
    });
  } finally {
    await step(
      "coupon_owned_cleanup_preserves_audit_balance_old_bookings_and_policy",
      "admin",
      async () => {
        const successfulFlow = h.proof.checks.every(
          (c) => c.status === "PASS" || c.status === "RUNNING",
        );
        if (!attempt.readOnlyRequery && state.policyId) {
          if (state.couponId && successfulFlow) {
            for (const q of await quotes())
              if (q.status === "accepted") await quoteAction(q, "cancel");
            const c = await currentCoupon();
            if (c.status === "available" || c.status === "expired") {
              const page = await visit("customer_a", "/benefits");
              await click(
                "customer_a",
                page
                  .getByTestId("benefit-coupon-" + c.id)
                  .getByRole("button", { name: "교환 취소 · 1 P 복원", exact: true }),
                "coupon-return",
              );
              await expect.poll(async () => (await currentCoupon()).status).toBe("returned");
            }
          }
          if ((await owned()).published) await publish(false);
        }
        ensure(
          digest(
            (await h.handle.sql`SELECT to_jsonb(s) data FROM private.benefit_settings s`)[0].data,
          ) === baseSettings,
          "COUPON_GLOBAL_POLICY_CHANGED",
        );
        ensure(
          digest(
            (
              await h.handle
                .sql`SELECT coalesce(jsonb_agg(to_jsonb(b) ORDER BY id),'[]') data FROM public.bookings b`
            )[0].data,
          ) === oldBookings,
          "COUPON_BOOKING_CHANGED",
        );
        const [counts] = await h.handle
          .sql`SELECT (SELECT count(*)::int FROM private.counselor_coupon_offers WHERE policy_id=${state.policyId}::uuid) offers,(SELECT count(*)::int FROM private.benefit_coupons WHERE policy_id=${state.policyId}::uuid) coupons,(SELECT count(*)::int FROM private.coupon_quotes WHERE policy_id=${state.policyId}::uuid) quotes`;
        ensure(
          counts.offers <= 1 && counts.coupons <= 1 && counts.quotes <= 2,
          "COUPON_FIXTURE_LIMIT_EXCEEDED",
        );
        h.proof.coupons.counts = counts;
        h.proof.coupons.finalBalance = (await wallet()).balance;
        h.proof.coupons.balanceBefore = beforeBalance;
        h.proof.coupons.globalPolicyPreserved = true;
        h.proof.coupons.existingBookingsPreserved = true;
        state.completed =
          !!state.couponId &&
          h.proof.checks.every((c) => c.status === "PASS" || c.status === "RUNNING");
        attempt.finishedAt = new Date().toISOString();
        save();
      },
    );
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  let h;
  try {
    const flag = process.argv.indexOf("--config");
    h = await createHarness({
      configPath: flag >= 0 ? process.argv[flag + 1] : process.argv[2],
      label: "counselor-coupons",
      minimumSql: 151,
    });
    await h.ready();
    await runCounselorCoupons(h);
  } catch (error) {
    if (h)
      await h.step("coupon_unexpected", "admin", async () => {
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
