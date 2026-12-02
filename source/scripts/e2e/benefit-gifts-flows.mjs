import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createHarness, digest, readPrivateJson } from "./isolated-harness.mjs";
import {
  assertGiftRunMoneyUnchanged,
  reconcileGiftCheckpoint,
  validateGiftLedger,
  readOwnedCouponLedgerEvidence,
} from "./benefit-gifts-ledger.mjs";

// Real isolated Auth/UI/DB verification. Reuses the benefits harness's existing
// immutable test policy, actors and at most one additional coupon. Never resets
// issuance, attendance, accounts or balances; accepted ownership is permanent.
export async function runBenefitGifts(h) {
  const { ensure, expect, ok, rpc, step, visit } = h;
  const parentFile = path.join(h.config.outputDirectory, "benefits-owned-flow.local-secret.json");
  ensure(fs.existsSync(parentFile), "PRIOR_BENEFITS_FLOW_REQUIRED");
  const prior = readPrivateJson(parentFile);
  ensure(
    prior.projectId === h.target.projectId &&
      prior.syntheticOnly === true &&
      prior.ownerA === h.actorId("customer_a") &&
      prior.ownerB === h.actorId("customer_b") &&
      prior.flowPolicy &&
      prior.flowCoupon &&
      prior.completed.flow_ui_return,
    "VERIFIED_BENEFITS_PREREQUISITES_REQUIRED",
  );
  const stateFile = path.join(
    h.config.outputDirectory,
    "benefit-gifts-owned-flow.local-secret.json",
  );
  const initial = ok(
    await rpc("admin", "benefit_admin_dashboard", { _page: 1 }),
    "GIFT_ADMIN_SETTINGS",
  );
  const freshFixture = !fs.existsSync(stateFile);
  const state = freshFixture
    ? {
        schemaVersion: 1,
        projectId: h.target.projectId,
        syntheticOnly: true,
        ownerA: h.actorId("customer_a"),
        ownerB: h.actorId("customer_b"),
        policyId: prior.flowPolicy,
        originalActivePolicy: initial.activePolicyId,
        couponId: null,
        stages: {},
        completed: {},
        appRequests: [],
        raceCancelRequest: randomUUID(),
      }
    : readPrivateJson(stateFile);
  ensure(
    state.schemaVersion === 1 &&
      state.syntheticOnly === true &&
      state.projectId === h.target.projectId &&
      state.ownerA === prior.ownerA &&
      state.ownerB === prior.ownerB &&
      state.policyId === prior.flowPolicy,
    "GIFT_OWNED_STATE_MISMATCH",
  );
  const save = () =>
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2) + "\n", {
      mode: 0o600,
    });
  save();
  const proof = (h.proof.benefitGifts = {
    syntheticOnly: true,
    testMode: true,
    freshFixture,
    maximumAdditionalCoupons: 1,
    additionalCouponsThisRun: 0,
    policiesCreatedThisRun: 0,
    externalDeliveries: 0,
    directWalletWrites: 0,
    recordsDeleted: 0,
    accountsReplaced: 0,
    applicationMutations: [],
    receiptsResumed: [],
    testGiftRulesAreOperatingDefaults: false,
  });
  const receipt = (key, details = {}) => {
    state.completed[key] = {
      runId: h.runId,
      sourceFingerprint: h.proof.sourceFingerprint,
      checkedAt: new Date().toISOString(),
      ...details,
    };
    save();
  };
  const resumed = (key) => {
    const r = state.completed[key];
    ensure(r, "GIFT_PRIOR_RECEIPT_REQUIRED");
    proof.receiptsResumed.push({
      key,
      firstRunId: r.runId,
      firstSourceFingerprint: r.sourceFingerprint,
    });
  };
  const blocked = (code) => {
    throw Object.assign(new Error(code), { safeCode: code, blocked: true });
  };
  const reject = (result, code, kind) => {
    h.reject(result, code);
    if (kind) ensure(JSON.stringify(result.data).includes(kind), code + "_ERROR_KIND");
  };
  const benefit = async (role) =>
    ok(await rpc(role, "benefit_dashboard", { _page: 1 }), "GIFT_BENEFIT_DASHBOARD");
  const gifts = async (role, scope = "received", page = 1) =>
    ok(await rpc(role, "benefit_gift_dashboard", { _scope: scope, _page: page }), "GIFT_DASHBOARD");
  const admin = async () =>
    ok(await rpc("admin", "benefit_admin_dashboard", { _page: 1 }), "GIFT_ADMIN_SETTINGS");
  const ownCoupon = async (role) =>
    (await benefit(role)).coupons.find((c) => c.id === state.couponId);
  const balancePair = async () => ({
    customer_a: (await benefit("customer_a")).balance,
    customer_b: (await benefit("customer_b")).balance,
  });
  const sameBalances = (a, b, code) =>
    ensure(a.customer_a === b.customer_a && a.customer_b === b.customer_b, code);
  const owners = { customer_a: state.ownerA, customer_b: state.ownerB };
  let ownedCouponEvidence;
  if (h.config.giftLedgerCouponProofFile) {
    const manifest = readPrivateJson(h.config.giftLedgerCouponProofFile);
    ensure(
      /^[a-f0-9]{64}$/.test(h.config.giftLedgerCouponProofSha256 || "") &&
        digest(fs.readFileSync(h.config.giftLedgerCouponProofFile)) ===
          h.config.giftLedgerCouponProofSha256,
      "GIFT_COUPON_PROOF_MANIFEST_CHANGED",
    );
    ensure(
      manifest.schemaVersion === 1 &&
        manifest.projectId === h.target.projectId &&
        manifest.syntheticOnly === true,
      "GIFT_COUPON_PROOF_TARGET_MISMATCH",
    );
    const bundle = { eventPins: manifest.eventPins };
    for (const key of ["ownedState", "claimReceipt", "returnReceipt"]) {
      const ref = manifest[key];
      // Resolve/check the private source boundary before reading bytes for its pin.
      readPrivateJson(ref?.file);
      bundle[key] = { text: fs.readFileSync(ref.file, "utf8"), sha256: ref.sha256 };
    }
    ownedCouponEvidence = readOwnedCouponLedgerEvidence(bundle);
    ensure(
      ownedCouponEvidence.state.projectId === h.target.projectId,
      "GIFT_COUPON_STATE_PROJECT_MISMATCH",
    );
  }
  const initialCouponId = state.couponId;
  const captureMoneyLedger = () =>
    h.handle.sql.begin("read only", async (sql) => ({
      wallets:
        await sql`SELECT user_id AS "userId",balance FROM private.benefit_wallets WHERE user_id IN (${state.ownerA},${state.ownerB}) ORDER BY user_id`,
      events:
        await sql`SELECT e.id::text,e.actor_id AS "actorId",e.owner_id AS "ownerId",e.kind,e.policy_id AS "policyId",e.coupon_id AS "couponId",e.points,e.balance_after AS "balanceAfter",e.created_at::text AS "createdAt",(e.created_at AT TIME ZONE 'Asia/Seoul')::date::text AS "kstDay",p.attendance_points AS "policyAttendancePoints" FROM private.benefit_events e LEFT JOIN private.benefit_policies p ON p.id=e.policy_id WHERE e.owner_id IN (${state.ownerA},${state.ownerB}) ORDER BY e.id`,
      attendance:
        await sql`SELECT user_id AS "userId",day::text,policy_id AS "policyId",points,created_at::text AS "createdAt" FROM private.benefit_attendance WHERE user_id IN (${state.ownerA},${state.ownerB}) ORDER BY day,user_id`,
      requests: ownedCouponEvidence
        ? await sql`SELECT actor_id AS "actorId",request_id AS "requestId",operation,payload,response,created_at::text AS "createdAt" FROM private.support_requests WHERE actor_id=${state.ownerA} AND request_id IN (${ownedCouponEvidence.steps[0].data.requestId},${ownedCouponEvidence.steps[1].data.requestId}) ORDER BY created_at,request_id`
        : [],
    }));
  const runStartMoneyLedger = await captureMoneyLedger();
  let moneyReconciled = false;
  const reconcileOwnedCheckpoint = (snapshot) => {
    const receipts = {};
    for (const attendance of Object.values(prior.attendance ?? {})) {
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/.test(attendance.runId ?? "")) continue;
      const file = path.join(
        h.config.outputDirectory,
        `benefits-integration-${attendance.runId}.json`,
      );
      if (fs.existsSync(file)) receipts[attendance.runId] = readPrivateJson(file);
    }
    proof.checkpointReconciliation = reconcileGiftCheckpoint({
      snapshot,
      owners,
      checkpoint: state.afterExchange,
      couponId: state.couponId,
      policyId: state.policyId,
      attendanceProofs: prior.attendance ?? {},
      receipts,
      ownedCouponEvidence,
    });
    moneyReconciled = true;
  };
  const allGifts = async (role, scope) => {
    let d = await gifts(role, scope);
    const items = [...d.items];
    for (let p = 2; p <= Math.ceil(d.total / d.size); p++) {
      d = await gifts(role, scope, p);
      items.push(...d.items);
    }
    return items;
  };
  const giftById = async (role, scope, id) =>
    (await allGifts(role, scope)).find((g) => g.id === id);
  const respond = (role, id, action, revision, request = randomUUID()) =>
    rpc(role, "benefit_gift_respond", {
      _id: id,
      _action: action,
      _expected_revision: revision,
      _request_id: request,
    });
  const couponAction = (role, action, revision, request = randomUUID()) =>
    rpc(role, "benefit_coupon_action", {
      _id: state.couponId,
      _action: action,
      _expected_revision: revision,
      _request_id: request,
    });
  const original = {};
  for (const table of [
    "public.bookings",
    "public.consultation_notes",
    "public.profiles",
    "private.inquiry_messages",
    "private.consultation_reviews",
    "private.qna_questions",
    "private.news_reports",
  ])
    original[table] = digest(
      (
        await h.handle.sql.unsafe(
          `SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text),'[]'::jsonb) data FROM ${table} x`,
        )
      )[0].data,
    );
  async function hydrated(locator) {
    await expect
      .poll(() =>
        locator.evaluate((el) => {
          const direct = Object.keys(el).some(
            (k) => k.startsWith("__reactProps$") && typeof el[k].onClick === "function",
          );
          const form = el.closest("form");
          return (
            direct ||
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
    await h.fresh(role, "gift-app:" + label);
    await expect(locator).toBeEnabled();
    await hydrated(locator);
    const page = h.sessions.get(role).page;
    const captured = page.waitForRequest(
      (r) =>
        r.method() === "POST" &&
        new URL(r.url()).origin === h.target.appOrigin &&
        new URL(r.url()).pathname.startsWith("/_server"),
    );
    await locator.click();
    const request = await captured;
    const evidence = {
      label,
      role,
      method: "POST",
      route: "/_server",
      requestBodySha256: digest(request.postDataBuffer() ?? Buffer.alloc(0)),
      runId: h.runId,
      sourceFingerprint: h.proof.sourceFingerprint,
      checkedAt: new Date().toISOString(),
    };
    state.appRequests.push(evidence);
    save();
    const response = await request.response();
    ensure(
      response && response.status() !== 401 && response.status() < 500,
      "GIFT_APP_REQUEST_FAILED",
    );
    evidence.responseStatus = response.status();
    proof.applicationMutations.push(evidence);
    save();
  }
  async function menu(role = "customer_a", scope = "received") {
    const page = await visit(role, "/mypage");
    await page.getByRole("link", { name: "선물함", exact: true }).click();
    await page.waitForURL((u) => u.pathname === "/gifts");
    await expect(page.getByRole("heading", { name: "선물함", exact: true })).toBeVisible();
    const tab = page.getByRole("button", {
      name: scope === "sent" ? "보낸 선물" : "받은 선물",
      exact: true,
    });
    await hydrated(tab);
    await tab.click();
    await expect(page.getByRole("combobox", { name: "보낼 쿠폰", exact: true })).toBeVisible();
    return page;
  }
  async function benefitsMenu(role) {
    const page = await visit(role, "/mypage");
    await page.getByRole("link", { name: "출석·혜택", exact: true }).click();
    await page.waitForURL((u) => u.pathname === "/benefits");
    await expect(page.getByRole("heading", { name: "내 쿠폰", exact: true })).toBeVisible();
    return page;
  }
  async function adminMenu() {
    const page = await visit("admin", "/admin");
    await page.getByRole("link", { name: "선물 이력", exact: true }).click();
    await page.waitForURL((u) => u.pathname === "/admin/benefit-gifts");
    await expect(page.getByRole("heading", { name: "선물 관리", exact: true })).toBeVisible();
    return page;
  }
  async function stageGift(key) {
    let entry = state.stages[key];
    const own = (await allGifts("customer_a", "sent")).filter((g) => g.couponId === state.couponId);
    if (!entry) {
      entry = {};
      state.stages[key] = entry;
      save();
    }
    if (!entry.id) {
      const known = new Set(
        Object.values(state.stages)
          .map((x) => x.id)
          .filter(Boolean),
      );
      const unclaimed = own.filter((g) => !known.has(g.id));
      ensure(unclaimed.length <= 1, "UNOWNED_GIFT_STAGE_AMBIGUOUS");
      if (unclaimed.length) {
        ensure(
          state.appRequests.some((r) => r.label === key + "_send"),
          "GIFT_SEND_WITHOUT_OWNED_APPLICATION_PROOF",
        );
        entry.id = unclaimed[0].id;
        save();
      }
    }
    if (!entry.id) {
      const page = await menu("customer_a", "sent");
      const available = await ownCoupon("customer_a");
      ensure(
        available?.status === "available" && !available.giftPending,
        "SENDABLE_OWNED_COUPON_REQUIRED",
      );
      const formButton = page.getByRole("button", {
        name: "선물 보내기",
        exact: true,
      });
      await hydrated(formButton);
      await page
        .getByRole("combobox", { name: "보낼 쿠폰", exact: true })
        .selectOption(state.couponId);
      await page
        .getByRole("combobox", { name: "받을 회원", exact: true })
        .selectOption(state.ownerB);
      await click("customer_a", formButton, key + "_send");
      await expect
        .poll(
          async () =>
            (await allGifts("customer_a", "sent")).filter(
              (g) => g.couponId === state.couponId && g.status === "pending",
            ).length,
        )
        .toBe(1);
      entry.id = (await allGifts("customer_a", "sent")).find(
        (g) => g.couponId === state.couponId && g.status === "pending",
      ).id;
      receipt(key + "_sent", { giftId: entry.id });
    }
    const g = await giftById("customer_a", "sent", entry.id);
    ensure(g && g.couponId === state.couponId, "OWNED_GIFT_STAGE_REQUIRED");
    return g;
  }
  async function expectNoGiftMoneyChange() {
    ensure(state.afterExchange, "EXCHANGE_BALANCES_REQUIRED");
    ensure(moneyReconciled, "GIFT_OWNED_LEDGER_RECONCILIATION_REQUIRED");
    const after = await captureMoneyLedger();
    proof.currentRunMoney = assertGiftRunMoneyUnchanged({
      before: runStartMoneyLedger,
      after,
      owners,
      allowedExchangeCouponId: proof.additionalCouponsThisRun === 1 ? state.couponId : null,
    });
    sameBalances(
      await balancePair(),
      proof.currentRunMoney.after,
      "GIFT_API_LEDGER_BALANCE_MISMATCH",
    );
  }
  try {
    await step("gift_owned_budget_existing_policy_and_role_guards", "admin", async () => {
      validateGiftLedger(runStartMoneyLedger, owners);
      if (initialCouponId) reconcileOwnedCheckpoint(runStartMoneyLedger);
      const current = await admin(),
        policy = current.policies.find((p) => p.id === state.policyId);
      ensure(
        policy &&
          policy.attendancePoints === 100 &&
          policy.couponCost === 40 &&
          policy.totalStock === 2 &&
          policy.perUserLimit === 2 &&
          policy.validDays === 7,
        "EXISTING_TEST_POLICY_TERMS_REQUIRED",
      );
      for (const role of ["customer_a", "customer_b"])
        ensure((await benefit(role)).available, "SYNTHETIC_PARTICIPANT_REQUIRED");
      for (const role of [
        "customer_a",
        "customer_b",
        "assigned_counselor",
        "unrelated_counselor",
        "ops_viewer",
      ]) {
        reject(
          await rpc(role, "benefit_gift_admin_dashboard", { _page: 1 }),
          "GIFT_ADMIN_ROLE_DENIED",
          "SUPPORT_FORBIDDEN",
        );
        if (!role.startsWith("customer_"))
          reject(
            await rpc(role, "benefit_gift_dashboard", {
              _scope: "received",
              _page: 1,
            }),
            "GIFT_NONPARTICIPANT_DENIED",
            "BENEFIT_UNAVAILABLE",
          );
      }
      const anon = await rpc("anonymous", "benefit_gift_dashboard", {
        _scope: "received",
        _page: 1,
      });
      ensure(!anon.ok && [401, 403].includes(anon.status), "ANON_GIFT_DENIED");
      const ordinary = await visit("customer_a", "/admin/benefit-gifts");
      await expect(ordinary.getByRole("alert")).toContainText("접근 권한");
      if (current.activePolicyId !== state.policyId) {
        ok(
          await rpc("admin", "benefit_select_policy", {
            _policy_id: state.policyId,
            _expected_revision: current.revision,
            _request_id: randomUUID(),
          }),
          "GIFT_TEST_POLICY_SELECT",
        );
      }
      proof.policyId = state.policyId;
    });
    await step(
      "gift_allocate_at_most_one_existing_policy_coupon_through_application",
      "customer_a",
      async () => {
        // Original exchange events keep this ownership trace after acceptance.
        const rows = await h.handle
          .sql`SELECT coupon_id FROM private.benefit_events WHERE kind='exchange' AND owner_id=${state.ownerA} AND policy_id=${state.policyId} AND coupon_id<>${prior.flowCoupon}`;
        ensure(rows.length <= 1, "GIFT_COUPON_ALLOCATION_BUDGET_EXCEEDED");
        if (!state.couponId && rows.length) {
          ensure(
            state.appRequests.some((r) => r.label === "gift_coupon_exchange"),
            "GIFT_EXCHANGE_WITHOUT_OWNED_APPLICATION_PROOF",
          );
          state.couponId = rows[0].coupon_id;
          save();
        }
        if (!state.couponId) {
          const current = await benefit("customer_a");
          if (current.balance < 40 || current.stockRemaining < 1 || current.myPolicyIssued >= 2)
            blocked("GIFT_EXISTING_BALANCE_OR_QUOTA_UNAVAILABLE");
          state.beforeExchange = await balancePair();
          save();
          const page = await benefitsMenu("customer_a");
          await click(
            "customer_a",
            page.getByRole("button", { name: "쿠폰 교환", exact: true }),
            "gift_coupon_exchange",
          );
          await expect
            .poll(
              async () =>
                (await benefit("customer_a")).coupons.filter(
                  (c) => c.title === current.policy.title && c.id !== prior.flowCoupon,
                ).length,
            )
            .toBe(1);
          state.couponId = (await benefit("customer_a")).coupons.find(
            (c) => c.title === current.policy.title && c.id !== prior.flowCoupon,
          ).id;
          state.afterExchange = await balancePair();
          ensure(
            state.afterExchange.customer_a === state.beforeExchange.customer_a - 40 &&
              state.afterExchange.customer_b === state.beforeExchange.customer_b,
            "GIFT_COUPON_EXCHANGE_DEBIT_MISMATCH",
          );
          proof.additionalCouponsThisRun++;
          receipt("coupon_exchange", { couponId: state.couponId });
        } else {
          if (!state.afterExchange && state.beforeExchange) {
            state.afterExchange = {
              customer_a: state.beforeExchange.customer_a - 40,
              customer_b: state.beforeExchange.customer_b,
            };
            save();
          }
          ensure(state.afterExchange, "GIFT_OWNED_BALANCE_EVIDENCE_REQUIRED");
          if (state.completed.coupon_exchange) resumed("coupon_exchange");
        }
        const [ledger] = await h.handle
          .sql`SELECT count(*)::integer count,min(points)::integer points FROM private.benefit_events WHERE kind='exchange' AND owner_id=${state.ownerA} AND coupon_id=${state.couponId}`;
        ensure(ledger.count === 1 && ledger.points === -40, "ONE_GIFT_EXCHANGE_REQUIRED");
        if (!moneyReconciled) reconcileOwnedCheckpoint(await captureMoneyLedger());
        await expectNoGiftMoneyChange();
        proof.couponId = state.couponId;
      },
    );
    await step("gift_send_pending_blocks_use_refund_and_sender_cancels", "customer_a", async () => {
      ensure(state.couponId, "GIFT_COUPON_REQUIRED");
      let g = await stageGift("cancel");
      if (g.status === "pending") {
        const c = await ownCoupon("customer_a");
        ensure(c?.giftPending && !c.canReturn, "PENDING_GIFT_COUPON_LOCK_REQUIRED");
        for (const action of ["use", "return"])
          reject(
            await couponAction("customer_a", action, c.revision),
            "PENDING_GIFT_SPEND_DENIED",
            "GIFT_PENDING",
          );
        reject(
          await respond("customer_a", g.id, "accept", g.revision),
          "SENDER_ACCEPT_DENIED",
          "GIFT_NOT_FOUND",
        );
        reject(
          await respond("customer_b", g.id, "cancel", g.revision),
          "RECIPIENT_CANCEL_DENIED",
          "GIFT_NOT_FOUND",
        );
        reject(
          await rpc("customer_a", "benefit_gift_send", {
            _coupon_id: state.couponId,
            _recipient_id: state.ownerB,
            _expected_revision: c.revision,
            _request_id: randomUUID(),
            _points: 999999,
            _sender_id: state.ownerB,
          }),
          "GIFT_TAMPERED_OWNER_AMOUNT_DENIED",
        );
        const recipientPage = await menu("customer_b");
        await expect(recipientPage.getByTestId("benefit-gift-" + g.id)).toContainText("수령 대기");
        const senderPage = await menu("customer_a", "sent");
        await click(
          "customer_a",
          senderPage
            .getByTestId("benefit-gift-" + g.id)
            .getByRole("button", { name: "보내기 취소", exact: true }),
          "sender_cancel",
        );
        await expect
          .poll(async () => (await giftById("customer_a", "sent", g.id)).status)
          .toBe("cancelled");
        receipt("sender_cancel", { giftId: g.id });
      } else {
        ensure(g.status === "cancelled", "SENDER_CANCEL_STAGE_CHANGED");
        resumed("sender_cancel");
      }
      reject(
        await respond("customer_b", g.id, "accept", 1),
        "CANCELLED_GIFT_ACCEPT_DENIED",
        "GIFT_CONFLICT",
      );
      await expectNoGiftMoneyChange();
    });
    await step("gift_resend_and_recipient_declines_through_application", "customer_b", async () => {
      ensure(state.completed.sender_cancel, "SENDER_CANCEL_PREREQUISITE");
      const g = await stageGift("decline");
      if (g.status === "pending") {
        const page = await menu("customer_b");
        await click(
          "customer_b",
          page
            .getByTestId("benefit-gift-" + g.id)
            .getByRole("button", { name: "수령 거절", exact: true }),
          "recipient_decline",
        );
        await expect
          .poll(async () => (await giftById("customer_b", "received", g.id)).status)
          .toBe("declined");
        receipt("recipient_decline", { giftId: g.id });
      } else {
        ensure(g.status === "declined", "RECIPIENT_DECLINE_STAGE_CHANGED");
        resumed("recipient_decline");
      }
      reject(
        await respond("customer_b", g.id, "accept", 1),
        "DECLINED_GIFT_ACCEPT_DENIED",
        "GIFT_CONFLICT",
      );
      await expectNoGiftMoneyChange();
    });
    await step(
      "gift_real_ui_accept_against_sender_cancel_race_and_permanent_transfer",
      "customer_b",
      async () => {
        ensure(state.completed.recipient_decline, "RECIPIENT_DECLINE_PREREQUISITE");
        let g = await stageGift("accept");
        if (!state.completed.accept_cancel_race) {
          if (g.status === "pending") {
            const page = await menu("customer_b"),
              button = page
                .getByTestId("benefit-gift-" + g.id)
                .getByRole("button", { name: "선물 받기", exact: true });
            await hydrated(button);
            const [, cancelResult] = await Promise.all([
              click("customer_b", button, "recipient_accept_race"),
              respond("customer_a", g.id, "cancel", g.revision, state.raceCancelRequest),
            ]);
            g = await giftById("customer_a", "sent", g.id);
            ensure(["accepted", "cancelled"].includes(g.status), "GIFT_RACE_FINAL_STATE_REQUIRED");
            if (g.status === "accepted")
              reject(cancelResult, "LATE_SENDER_CANCEL_DENIED", "GIFT_CONFLICT");
            else ok(cancelResult, "RACE_SENDER_CANCEL_RESULT");
            receipt("accept_cancel_race", {
              giftId: g.id,
              winner: g.status,
              actualConcurrentRequests: 2,
            });
          } else {
            ensure(
              ["accepted", "cancelled"].includes(g.status) &&
                state.appRequests.some((r) => r.label === "recipient_accept_race"),
              "GIFT_RACE_REPLAY_WITHOUT_OWNED_PROOF",
            );
            // A prior response may have been lost. Recover its immutable event;
            // do not re-run the race or manufacture another coupon.
            const replay = await respond("customer_a", g.id, "cancel", 1, state.raceCancelRequest);
            if (g.status === "accepted")
              reject(replay, "RECOVERED_ACCEPTED_CANCEL_DENIED", "GIFT_CONFLICT");
            else ok(replay, "RECOVERED_RACE_CANCEL");
            receipt("accept_cancel_race", {
              giftId: g.id,
              winner: g.status,
              recoveredPriorApplicationRequest: true,
            });
          }
        } else resumed("accept_cancel_race");
        const [audit] = await h.handle
          .sql`SELECT count(*)::integer count FROM private.benefit_gift_events WHERE gift_id=${g.id} AND action IN('accepted','cancelled')`;
        ensure(audit.count === 1, "GIFT_RACE_MULTIPLE_FINAL_EVENTS");
        proof.acceptCancelRace = {
          winner: state.completed.accept_cancel_race.winner,
          finalEvents: 1,
          newRaceThisRun: state.completed.accept_cancel_race.runId === h.runId,
        };
        if (g.status === "cancelled") {
          g = await stageGift("acceptRecovery");
          if (g.status === "pending") {
            const page = await menu("customer_b");
            await click(
              "customer_b",
              page
                .getByTestId("benefit-gift-" + g.id)
                .getByRole("button", { name: "선물 받기", exact: true }),
              "recipient_accept_after_cancel",
            );
            await expect
              .poll(async () => (await giftById("customer_b", "received", g.id)).status)
              .toBe("accepted");
          }
        }
        const accepted = await giftById("customer_b", "received", g.id);
        ensure(accepted?.status === "accepted", "ACCEPTED_GIFT_REQUIRED");
        state.acceptedGift = g.id;
        save();
        if (!state.completed.gift_accepted)
          receipt("gift_accepted", { giftId: g.id, couponId: state.couponId });
        else resumed("gift_accepted");
        ensure(
          !(await ownCoupon("customer_a")) && (await ownCoupon("customer_b"))?.giftReceived,
          "ATOMIC_OWNER_TRANSFER_REQUIRED",
        );
        reject(
          await respond("customer_a", g.id, "cancel", 1),
          "ACCEPTED_GIFT_CANCEL_DENIED",
          "GIFT_CONFLICT",
        );
        reject(
          await respond("customer_b", g.id, "accept", accepted.revision),
          "DUPLICATE_GIFT_ACCEPT_DENIED",
          "GIFT_CONFLICT",
        );
        await expectNoGiftMoneyChange();
      },
    );
    await step(
      "gift_received_coupon_use_cancel_and_no_points_conversion_or_quota_escape",
      "customer_b",
      async () => {
        ensure(state.acceptedGift, "ACCEPTED_GIFT_PREREQUISITE");
        let c = await ownCoupon("customer_b");
        ensure(c?.giftReceived && !c.canReturn, "RECEIVED_COUPON_REQUIRED");
        reject(
          await couponAction("customer_a", "use", c.revision),
          "OLD_OWNER_USE_DENIED",
          "BENEFIT_NOT_FOUND",
        );
        reject(
          await couponAction("customer_b", "return", c.revision),
          "GIFT_TO_POINTS_DENIED",
          "GIFT_NO_POINT_RETURN",
        );
        reject(
          await rpc("customer_b", "benefit_gift_send", {
            _coupon_id: state.couponId,
            _recipient_id: state.ownerA,
            _expected_revision: c.revision,
            _request_id: randomUUID(),
          }),
          "RECEIVED_GIFT_FORWARD_DENIED",
          "GIFT_NOT_SENDABLE",
        );
        ensure(
          (await benefit("customer_a")).policy?.id === state.policyId &&
            (await benefit("customer_b")).policy?.id === state.policyId,
          "GIFT_ACTIVE_POLICY_PREREQUISITE_REQUIRED",
        );
        const issuanceLedger = await captureMoneyLedger();
        ensure(
          issuanceLedger.events.filter(
            (e) =>
              e.kind === "exchange" && e.policyId === state.policyId && e.ownerId === state.ownerA,
          ).length === 2 &&
            issuanceLedger.events.filter(
              (e) =>
                e.kind === "exchange" &&
                e.policyId === state.policyId &&
                e.ownerId === state.ownerB,
            ).length === 0 &&
            (await benefit("customer_a")).myPolicyIssued === 2 &&
            (await benefit("customer_b")).myPolicyIssued === 0,
          "GIFT_ISSUANCE_OWNERSHIP_MIXED",
        );
        reject(
          await rpc("customer_a", "benefit_exchange", {
            _policy_id: state.policyId,
            _request_id: randomUUID(),
          }),
          "ORIGINAL_ISSUER_EXHAUSTED_QUOTA_DENIED",
          "BENEFIT_SOLD_OUT",
        );
        if (!state.completed.recipient_use) {
          if (c.status === "available") {
            const page = await benefitsMenu("customer_b");
            const card = page.getByTestId("benefit-coupon-" + state.couponId);
            ensure(
              (await card.getByRole("button", { name: /교환 취소/ }).count()) === 0,
              "GIFT_REFUND_BUTTON_HIDDEN",
            );
            await click(
              "customer_b",
              card.getByRole("button", { name: "시험 사용", exact: true }),
              "received_coupon_use",
            );
            await expect.poll(async () => (await ownCoupon("customer_b")).status).toBe("used");
          } else
            ensure(
              c.status === "used" &&
                state.appRequests.some((r) => r.label === "received_coupon_use"),
              "RECEIVED_USE_WITHOUT_APPLICATION_PROOF",
            );
          receipt("recipient_use", { couponId: state.couponId });
        } else resumed("recipient_use");
        c = await ownCoupon("customer_b");
        if (!state.completed.recipient_undo) {
          if (c.status === "used") {
            const page = await benefitsMenu("customer_b");
            await click(
              "customer_b",
              page
                .getByTestId("benefit-coupon-" + state.couponId)
                .getByRole("button", { name: "사용 취소", exact: true }),
              "received_coupon_undo",
            );
            await expect.poll(async () => (await ownCoupon("customer_b")).status).toBe("available");
          } else
            ensure(
              c.status === "available" &&
                state.appRequests.some((r) => r.label === "received_coupon_undo"),
              "RECEIVED_UNDO_WITHOUT_APPLICATION_PROOF",
            );
          receipt("recipient_undo", { couponId: state.couponId });
        } else resumed("recipient_undo");
        await expectNoGiftMoneyChange();
        const [events] = await h.handle
          .sql`SELECT count(*) FILTER(WHERE kind='use')::integer uses,count(*) FILTER(WHERE kind='undo_use')::integer undos,count(*) FILTER(WHERE kind='return')::integer returns,sum(points)::integer net FROM private.benefit_events WHERE coupon_id=${state.couponId}`;
        ensure(
          events.uses === 1 && events.undos === 1 && events.returns === 0 && events.net === -40,
          "GIFT_USE_OWNERSHIP_LEDGER_MISMATCH",
        );
        proof.receivedCoupon = {
          available: true,
          acceptedGiftReturnAllowed: false,
          reGiftAllowed: false,
          useEvents: events.uses,
          undoEvents: events.undos,
          pointRefundEvents: events.returns,
        };
      },
    );
    await step("gift_refresh_relogin_and_admin_subject_audit", "customer_b", async () => {
      ensure(state.completed.recipient_undo, "GIFT_USE_FLOW_PREREQUISITE");
      const before = {
        benefit: await benefit("customer_b"),
        gift: await gifts("customer_b"),
      };
      let page = await menu("customer_b");
      await page.reload();
      await expect(page.getByTestId("benefit-gift-" + state.acceptedGift)).toContainText(
        "수령 완료",
      );
      await h.sessions.get("customer_b").context.close();
      await h.login("customer_b");
      const after = {
        benefit: await benefit("customer_b"),
        gift: await gifts("customer_b"),
      };
      ensure(digest(before) === digest(after), "GIFT_RELOGIN_STATE_CHANGED");
      page = await menu("customer_b");
      await expect(page.getByTestId("benefit-gift-" + state.acceptedGift)).toContainText(
        "수령 완료",
      );
      const sender = await menu("customer_a", "sent");
      await expect(sender.getByTestId("benefit-gift-" + state.acceptedGift)).toContainText(
        "수령 완료",
      );
      let audit = ok(
        await rpc("admin", "benefit_gift_admin_dashboard", { _page: 1 }),
        "GIFT_AUDIT",
      );
      let auditPage = 1;
      const match = (e) =>
        e.giftId === state.acceptedGift &&
        e.couponId === state.couponId &&
        e.action === "accepted" &&
        e.senderId === state.ownerA &&
        e.recipientId === state.ownerB &&
        e.actorId === state.ownerB;
      while (!audit.items.some(match) && auditPage < Math.ceil(audit.total / audit.size))
        audit = ok(
          await rpc("admin", "benefit_gift_admin_dashboard", {
            _page: ++auditPage,
          }),
          "GIFT_AUDIT_NEXT",
        );
      ensure(audit.items.some(match), "GIFT_ADMIN_SUBJECT_AUDIT_REQUIRED");
      const adminPage = await adminMenu();
      for (let n = 2; n <= auditPage; n++) {
        await adminPage.getByRole("button", { name: "다음", exact: true }).click();
        await expect(
          adminPage.getByText(
            `${n} / ${Math.ceil(audit.total / audit.size)} 페이지 · ${audit.total}개`,
            { exact: true },
          ),
        ).toBeVisible();
      }
      await expect(
        adminPage
          .getByText(state.acceptedGift + " / " + state.couponId, {
            exact: true,
          })
          .first(),
      ).toBeVisible();
      proof.persistence = {
        newRealAuthSessionSameGiftAndWallet: true,
        senderAndRecipientMatch: true,
        adminIdentifiesSubject: true,
      };
    });
    await step("gift_mobile_desktop_and_large_text_layout", "customer_b", async () => {
      const page = await menu("customer_b");
      for (const width of [390, 1365]) {
        await page.setViewportSize({ width, height: 900 });
        await h.screenshot("customer_b", "gifts-" + width);
        ensure(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
          "GIFT_HORIZONTAL_OVERFLOW",
        );
      }
      await page.setViewportSize({ width: 390, height: 900 });
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "200%";
      });
      await h.screenshot("customer_b", "gifts-390-font200");
      ensure(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        "GIFT_LARGE_TEXT_OVERFLOW",
      );
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "";
      });
      const adminPage = await adminMenu();
      await adminPage.setViewportSize({ width: 390, height: 900 });
      await h.screenshot("admin", "gifts-admin-390");
      ensure(
        await adminPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        "GIFT_ADMIN_OVERFLOW",
      );
    });
  } finally {
    await step(
      "gift_restore_only_policy_selection_and_preserve_prior_content",
      "admin",
      async () => {
        const current = await admin();
        if (current.activePolicyId !== state.originalActivePolicy) {
          ensure(
            current.activePolicyId === state.policyId,
            "UNOWNED_GIFT_POLICY_SELECTION_CHANGED",
          );
          ok(
            await rpc("admin", "benefit_select_policy", {
              _policy_id: state.originalActivePolicy,
              _expected_revision: current.revision,
              _request_id: randomUUID(),
            }),
            "GIFT_POLICY_RESTORE",
          );
        }
        await expectNoGiftMoneyChange();
        for (const [table, expected] of Object.entries(original)) {
          const data = (
            await h.handle.sql.unsafe(
              `SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text),'[]'::jsonb) data FROM ${table} x`,
            )
          )[0].data;
          ensure(digest(data) === expected, "GIFT_OLD_DATA_CHANGED_" + table);
        }
        proof.originalPolicySelectionRestored = true;
        proof.oldFixtureBodiesPreserved = true;
        proof.acceptedGiftId = state.acceptedGift ?? null;
      },
    );
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  let h;
  try {
    h = await createHarness({
      configPath: process.argv[2],
      label: "benefit-gifts",
      minimumSql: 134,
    });
    await h.ready();
    await runBenefitGifts(h);
  } catch (error) {
    if (h)
      await h.step("gift_unexpected", "admin", async () => {
        throw error;
      });
    else {
      console.log(
        JSON.stringify({
          status: "NOT_RUN",
          code: error.safeCode ?? error.code ?? "HARNESS_PREFLIGHT_FAILED",
          secretsPrinted: false,
        }),
      );
      process.exitCode = 1;
    }
  } finally {
    if (h) {
      const result = await h.finish();
      process.exitCode = result.status === "PASS" ? 0 : 1;
    }
  }
}
