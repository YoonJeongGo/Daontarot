import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createHarness, digest, readPrivateJson } from "./isolated-harness.mjs";

// Real local Auth, application server functions, REST and PostgreSQL. This never
// credits a wallet directly, clears attendance/stock, changes time or swaps actors.
export async function runBenefits(h) {
  const { ensure, expect, ok, rpc, step, visit } = h;
  const statePath = path.join(h.config.outputDirectory, "benefits-owned-flow.local-secret.json");
  const [clock] = await h.handle.sql`SELECT (now() AT TIME ZONE 'Asia/Seoul')::date::text AS day`;
  const [initialSettings] = await h.handle
    .sql`SELECT active_policy,allow_test FROM private.benefit_settings WHERE singleton`;
  const freshFixture = !fs.existsSync(statePath);
  const state = freshFixture
    ? {
        schemaVersion: 1,
        projectId: h.target.projectId,
        syntheticOnly: true,
        ownerA: h.actorId("customer_a"),
        ownerB: h.actorId("customer_b"),
        marker: "합성 혜택 " + h.runId,
        originalActivePolicy: initialSettings.active_policy,
        flowPolicy: null,
        stockPolicy: null,
        flowCoupon: null,
        competitionCoupon: null,
        attendance: {},
        completed: {},
        requests: {
          exchangeA: randomUUID(),
          exchangeB: randomUUID(),
          use1: randomUUID(),
          use2: randomUUID(),
        },
      }
    : readPrivateJson(statePath);
  ensure(
    state.schemaVersion === 1 &&
      state.projectId === h.target.projectId &&
      state.syntheticOnly === true &&
      state.ownerA === h.actorId("customer_a") &&
      state.ownerB === h.actorId("customer_b"),
    "BENEFIT_OWNED_STATE_MISMATCH",
  );
  const save = () =>
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  save();
  const marker = state.marker;
  const policyValues = (kind) => ({
    title: marker + (kind === "flow" ? " 기본" : " 재고 경합"),
    attendancePoints: 100,
    couponCost: 40,
    totalStock: kind === "flow" ? 2 : 1,
    perUserLimit: kind === "flow" ? 2 : 1,
    validDays: 7,
  });
  h.proof.benefits = {
    syntheticOnly: true,
    testMode: true,
    freshFixture,
    day: clock.day,
    policyCountLimit: 2,
    policiesCreatedThisRun: 0,
    directWalletWrites: 0,
    attendanceRowsDeleted: 0,
    clockChanges: 0,
    accountsReplaced: 0,
    receiptsResumed: [],
    applicationMutations: [],
    currentPolicyValuesAreOperatingDefaults: false,
  };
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
  const get = async (role) =>
    ok(await rpc(role, "benefit_dashboard", { _page: 1 }), "BENEFIT_DASHBOARD");
  const admin = async (page = 1) =>
    ok(await rpc("admin", "benefit_admin_dashboard", { _page: page }), "BENEFIT_ADMIN_DASHBOARD");
  const reject = (result, code, expectedCode) => {
    h.reject(result, code);
    if (expectedCode)
      ensure(JSON.stringify(result.data).includes(expectedCode), code + "_ERROR_KIND");
  };
  const blocked = (code) => {
    throw Object.assign(new Error(code), { safeCode: code, blocked: true });
  };
  const receipt = (key, extra = {}) => {
    state.completed[key] = {
      runId: h.runId,
      sourceFingerprint: h.proof.sourceFingerprint,
      checkedAt: new Date().toISOString(),
      ...extra,
    };
    save();
  };
  const resumed = (key) => {
    const r = state.completed[key];
    ensure(r, "BENEFIT_PRIOR_RECEIPT_REQUIRED");
    h.proof.benefits.receiptsResumed.push({
      key,
      firstRunId: r.runId,
      firstSourceFingerprint: r.sourceFingerprint,
    });
  };
  async function hydrated(locator) {
    await expect
      .poll(() =>
        locator.evaluate((el) => {
          const clickReady = Object.keys(el).some(
            (k) => k.startsWith("__reactProps$") && typeof el[k].onClick === "function",
          );
          const form = el.closest("form");
          return (
            clickReady ||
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
  async function applicationClick(role, locator, label) {
    const page = h.sessions.get(role).page;
    await h.fresh(role, "benefit-app:" + label);
    await expect(locator).toBeEnabled();
    await hydrated(locator);
    const captured = page.waitForRequest(
      (r) =>
        r.method() === "POST" &&
        new URL(r.url()).origin === h.target.appOrigin &&
        new URL(r.url()).pathname.startsWith("/_server"),
    );
    await locator.click();
    const request = await captured;
    const response = await request.response();
    ensure(
      response && response.status() !== 401 && response.status() < 500,
      "BENEFIT_APP_REQUEST_FAILED",
    );
    h.proof.benefits.applicationMutations.push({
      label,
      role,
      method: "POST",
      route: "/_server",
      responseStatus: response.status(),
      requestBodySha256: digest(request.postDataBuffer() ?? Buffer.alloc(0)),
    });
    state.appRequests ??= [];
    state.appRequests.push({
      ...h.proof.benefits.applicationMutations.at(-1),
      runId: h.runId,
      sourceFingerprint: h.proof.sourceFingerprint,
      checkedAt: new Date().toISOString(),
    });
    save();
  }
  async function customerMenu(role = "customer_a") {
    const page = await visit(role, "/mypage");
    await page.getByRole("link", { name: "출석·혜택", exact: true }).click();
    await page.waitForURL((u) => u.pathname === "/benefits");
    await expect(page.getByRole("heading", { name: "내 혜택", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "시험 포인트", exact: true })).toBeVisible();
    return page;
  }
  async function adminMenu() {
    const page = await visit("admin", "/admin");
    await page.getByRole("link", { name: "혜택 관리", exact: true }).click();
    await page.waitForURL((u) => u.pathname === "/admin/benefits");
    await expect(page.getByRole("heading", { name: "혜택 관리", exact: true })).toBeVisible();
    return page;
  }
  async function ensurePolicy(kind) {
    const values = policyValues(kind),
      field = kind + "Policy";
    let current = await admin();
    const matches = current.policies.filter((p) => p.title === values.title);
    ensure(matches.length <= 1, "OWNED_POLICY_DUPLICATED");
    if (!state[field] && matches[0]) {
      state[field] = matches[0].id;
      save();
    }
    if (!state[field]) {
      const page = await adminMenu();
      await hydrated(page.getByRole("button", { name: "정책 저장", exact: true }));
      for (const [label, value] of [
        ["혜택 이름", values.title],
        ["출석 포인트", values.attendancePoints],
        ["쿠폰 교환 포인트", values.couponCost],
        ["총 발급 한도", values.totalStock],
        ["1인 발급 한도", values.perUserLimit],
        ["유효기간(일)", values.validDays],
      ])
        await page.getByLabel(label, { exact: true }).fill(String(value));
      await applicationClick(
        "admin",
        page.getByRole("button", { name: "정책 저장", exact: true }),
        kind + "_policy_create",
      );
      await expect
        .poll(async () => (await admin()).policies.filter((p) => p.title === values.title).length)
        .toBe(1);
      current = await admin();
      state[field] = current.policies.find((p) => p.title === values.title).id;
      h.proof.benefits.policiesCreatedThisRun++;
      receipt(kind + "_policy_ui_create", { policyId: state[field] });
    }
    const policy = (await admin()).policies.find((p) => p.id === state[field]);
    ensure(
      policy && Object.entries(values).every(([k, v]) => policy[k] === v),
      "OWNED_POLICY_TERMS_CHANGED",
    );
    const page = await adminMenu();
    if ((await admin()).activePolicyId !== policy.id) {
      const card = page.getByRole("listitem").filter({ hasText: policy.title });
      await applicationClick(
        "admin",
        card.getByRole("button", { name: "이 정책 시작", exact: true }),
        kind + "_policy_select",
      );
      await expect.poll(async () => (await admin()).activePolicyId).toBe(policy.id);
    }
    return policy;
  }
  async function ownCoupon(role, id) {
    return (await get(role)).coupons.find((c) => c.id === id);
  }
  async function couponCard(role, title) {
    const page = await customerMenu(role);
    return page
      .getByRole("listitem")
      .filter({ has: page.getByRole("heading", { name: title, exact: true }) });
  }
  async function replayUse(role, id, action, revision, requestId) {
    return rpc(role, "benefit_coupon_action", {
      _id: id,
      _action: action,
      _expected_revision: revision,
      _request_id: requestId,
    });
  }
  try {
    await step("benefit_local_configuration_and_owned_write_budget", "admin", async () => {
      ensure(initialSettings.allow_test === true, "ISOLATED_BENEFIT_ENABLEMENT_REQUIRED");
      for (const role of ["customer_a", "customer_b"])
        ensure((await get(role)).available, "EXPLICIT_SYNTHETIC_PARTICIPANTS_REQUIRED");
      ensure(
        state.originalActivePolicy === null || typeof state.originalActivePolicy === "string",
        "ORIGINAL_POLICY_REQUIRED",
      );
      h.proof.benefits.writePlan = {
        maximumOwnedPolicies: 2,
        normalFlowCoupons: 1,
        inventoryCompetitionCoupons: 1,
        attendancePerActorPerKstDay: 1,
        oldFixtureContentWrites: 0,
        externalCalls: 0,
      };
    });
    await step(
      "benefit_role_permissions_and_amount_owner_tamper_denied",
      "customer_b",
      async () => {
        for (const role of [
          "customer_a",
          "customer_b",
          "assigned_counselor",
          "unrelated_counselor",
          "ops_viewer",
        ]) {
          reject(
            await rpc(role, "benefit_admin_dashboard", { _page: 1 }),
            "BENEFIT_ADMIN_DENIED",
            "SUPPORT_FORBIDDEN",
          );
          reject(
            await rpc(role, "benefit_create_policy", {
              _policy: policyValues("flow"),
              _request_id: randomUUID(),
            }),
            "BENEFIT_POLICY_WRITE_DENIED",
            "SUPPORT_FORBIDDEN",
          );
        }
        for (const role of ["assigned_counselor", "unrelated_counselor", "ops_viewer"])
          ensure((await get(role)).available === false, "NONPARTICIPANT_BENEFIT_HIDDEN");
        const anon = await rpc("anonymous", "benefit_dashboard", { _page: 1 });
        ensure(!anon.ok && [401, 403].includes(anon.status), "ANONYMOUS_BENEFIT_DENIED");
        reject(
          await rpc("customer_a", "benefit_attend", {
            _request_id: randomUUID(),
            _amount: 999999,
            _owner_id: h.actorId("customer_b"),
          }),
          "EXTRA_AMOUNT_OWNER_DENIED",
        );
        const page = await visit("customer_b", "/admin/benefits");
        await expect(page.getByRole("alert")).toContainText("접근 권한");
      },
    );
    await step("benefit_admin_menu_create_and_activate_versioned_policy", "admin", async () => {
      await ensurePolicy("flow");
      const current = await admin();
      const stale = current.revision - 1;
      if (stale > 0)
        reject(
          await rpc("admin", "benefit_select_policy", {
            _policy_id: state.flowPolicy,
            _expected_revision: stale,
            _request_id: randomUUID(),
          }),
          "STALE_ADMIN_SELECTION_DENIED",
          "BENEFIT_CONFLICT",
        );
      h.proof.benefits.policyIds = { flow: state.flowPolicy, stock: state.stockPolicy };
    });
    await step(
      "benefit_customer_menu_attendance_application_credit_or_owned_resume",
      "customer_a",
      async () => {
        ensure(state.flowPolicy, "FLOW_POLICY_REQUIRED");
        const page = await customerMenu(),
          before = await get("customer_a");
        const dayKey = clock.day + ":customer_a";
        if (before.attendedToday) {
          if (!state.attendance[dayKey]) blocked("TODAY_ATTENDANCE_HAS_NO_OWNED_UI_PROOF");
          ensure(state.attendance[dayKey].day === clock.day, "OWNED_ATTENDANCE_DAY_MISMATCH");
          h.proof.benefits.receiptsResumed.push({ key: dayKey, ...state.attendance[dayKey] });
        } else {
          await applicationClick(
            "customer_a",
            page.getByRole("button", { name: "출석하기", exact: true }),
            "customer_attend",
          );
          await expect.poll(async () => (await get("customer_a")).attendedToday).toBe(true);
          const after = await get("customer_a");
          ensure(after.balance === before.balance + 100, "ATTENDANCE_SERVER_CREDIT_MISMATCH");
          state.attendance[dayKey] = {
            day: clock.day,
            runId: h.runId,
            sourceFingerprint: h.proof.sourceFingerprint,
            viaApplication: true,
          };
          save();
        }
        await expect(
          page.getByRole("button", { name: "오늘 출석 완료", exact: true }),
        ).toBeDisabled();
        reject(
          await rpc("customer_a", "benefit_attend", { _request_id: randomUUID() }),
          "DAILY_DUPLICATE_DENIED",
          "BENEFIT_ALREADY_ATTENDED",
        );
      },
    );
    await step("benefit_coupon_application_exchange_use_cancel_restore", "customer_a", async () => {
      ensure(state.flowPolicy, "FLOW_POLICY_REQUIRED");
      const title = policyValues("flow").title;
      let data = await get("customer_a");
      let matches = data.coupons.filter((c) =>
        state.flowCoupon ? c.id === state.flowCoupon : c.title === title,
      );
      ensure(matches.length <= 1, "FLOW_COUPON_DUPLICATED");
      if (!state.flowCoupon && matches[0]) {
        state.flowCoupon = matches[0].id;
        save();
      }
      if (state.flowCoupon && state.flowOriginalBalance === undefined) {
        const [exchangeEvent] = await h.handle
          .sql`SELECT balance_after-points AS original_balance FROM private.benefit_events WHERE coupon_id=${state.flowCoupon} AND kind='exchange' AND owner_id=${h.actorId("customer_a")}`;
        ensure(exchangeEvent, "OWNED_FLOW_EXCHANGE_EVENT_REQUIRED");
        state.flowOriginalBalance = exchangeEvent.original_balance;
        save();
      }
      if (!state.flowCoupon) {
        ensure(data.balance >= 40, "FLOW_BALANCE_PREREQUISITE");
        const before = data.balance,
          page = await customerMenu();
        await applicationClick(
          "customer_a",
          page.getByRole("button", { name: "쿠폰 교환", exact: true }),
          "customer_exchange",
        );
        await expect
          .poll(
            async () => (await get("customer_a")).coupons.filter((c) => c.title === title).length,
          )
          .toBe(1);
        data = await get("customer_a");
        matches = data.coupons.filter((c) => c.title === title);
        ensure(data.balance === before - 40, "EXCHANGE_SERVER_DEBIT_MISMATCH");
        state.flowCoupon = matches[0].id;
        state.flowOriginalBalance = before;
        receipt("flow_ui_exchange", { couponId: state.flowCoupon });
      }
      let coupon = await ownCoupon("customer_a", state.flowCoupon);
      ensure(coupon && coupon.cost === 40, "OWNED_FLOW_COUPON_REQUIRED");
      if (coupon.status === "returned") {
        resumed("flow_ui_return");
        const [ledger] = await h.handle
          .sql`SELECT count(*) FILTER(WHERE kind='exchange')::integer exchanges,count(*) FILTER(WHERE kind='return')::integer returns,COALESCE(sum(points),0)::integer net_points FROM private.benefit_events WHERE coupon_id=${state.flowCoupon} AND owner_id=${h.actorId("customer_a")}`;
        ensure(
          ledger.exchanges === 1 && ledger.returns === 1 && ledger.net_points === 0,
          "OWNED_FLOW_RETURN_LEDGER_MISMATCH",
        );
      } else {
        if (coupon.status === "available" && !state.completed.flow_ui_use) {
          const card = await couponCard("customer_a", title);
          await applicationClick(
            "customer_a",
            card.getByRole("button", { name: "시험 사용", exact: true }),
            "customer_use",
          );
          await expect
            .poll(async () => (await ownCoupon("customer_a", state.flowCoupon)).status)
            .toBe("used");
          receipt("flow_ui_use");
        }
        coupon = await ownCoupon("customer_a", state.flowCoupon);
        if (coupon.status === "used") {
          const card = await couponCard("customer_a", title);
          await applicationClick(
            "customer_a",
            card.getByRole("button", { name: "사용 취소", exact: true }),
            "customer_undo_use",
          );
          await expect
            .poll(async () => (await ownCoupon("customer_a", state.flowCoupon)).status)
            .toBe("available");
          receipt("flow_ui_undo_use");
        }
        coupon = await ownCoupon("customer_a", state.flowCoupon);
        ensure(coupon.status === "available", "FLOW_RETURN_PREREQUISITE");
        const before = (await get("customer_a")).balance,
          card = await couponCard("customer_a", title);
        await applicationClick(
          "customer_a",
          card.getByRole("button", { name: "교환 취소 · 40 P 복원", exact: true }),
          "customer_return",
        );
        await expect
          .poll(async () => (await ownCoupon("customer_a", state.flowCoupon)).status)
          .toBe("returned");
        ensure((await get("customer_a")).balance === before + 40, "RETURN_SERVER_CREDIT_MISMATCH");
        receipt("flow_ui_return", { couponId: state.flowCoupon, restoredPoints: 40 });
      }
      reject(
        await replayUse("customer_b", state.flowCoupon, "use", 1, randomUUID()),
        "FOREIGN_COUPON_DENIED",
        "BENEFIT_NOT_FOUND",
      );
      const finalCoupon = await ownCoupon("customer_a", state.flowCoupon);
      reject(
        await replayUse(
          "customer_a",
          state.flowCoupon,
          "return",
          finalCoupon.revision,
          randomUUID(),
        ),
        "DOUBLE_RETURN_DENIED",
        "BENEFIT_NOT_USABLE",
      );
    });
    await step(
      "benefit_first_attendance_concurrent_requests_or_owned_same_day_replay",
      "customer_b",
      async () => {
        const dayKey = clock.day + ":customer_b";
        let entry = state.attendance[dayKey];
        const before = await get("customer_b");
        if (before.attendedToday && !entry)
          blocked("TODAY_ATTENDANCE_HAS_NO_OWNED_CONCURRENCY_PROOF");
        entry ??= {
          day: clock.day,
          request1: randomUUID(),
          request2: randomUUID(),
          baselineBalance: before.balance,
        };
        state.attendance[dayKey] = entry;
        save();
        const requests = entry.winnerRequest
          ? [entry.winnerRequest, randomUUID()]
          : [entry.request1, entry.request2];
        const results = await Promise.all(
          requests.map((_request_id) => rpc("customer_b", "benefit_attend", { _request_id })),
        );
        ensure(
          results.filter((r) => r.ok).length === 1,
          "CONCURRENT_ATTENDANCE_ONE_SUCCESS_REQUIRED",
        );
        reject(
          results.find((r) => !r.ok),
          "CONCURRENT_ATTENDANCE_REJECT",
          "BENEFIT_ALREADY_ATTENDED",
        );
        ensure(
          (await get("customer_b")).balance ===
            (before.attendedToday ? before.balance : entry.baselineBalance + 100),
          "CONCURRENT_ATTENDANCE_DOUBLE_CREDIT",
        );
        if (!entry.winnerRequest) {
          entry.winnerRequest = requests[results.findIndex((r) => r.ok)];
          entry.runId = h.runId;
          entry.sourceFingerprint = h.proof.sourceFingerprint;
          save();
        } else
          h.proof.benefits.receiptsResumed.push({
            key: dayKey,
            firstRunId: entry.runId,
            firstSourceFingerprint: entry.sourceFingerprint,
          });
        h.proof.benefits.attendanceConcurrency = {
          newCreditThisRun: !before.attendedToday,
          success: 1,
          denied: 1,
          day: clock.day,
        };
      },
    );
    await step("benefit_global_single_stock_competition_and_private_owner", "admin", async () => {
      await ensurePolicy("stock");
      const beforeA = await get("customer_a"),
        beforeB = await get("customer_b");
      const existing = [beforeA, beforeB]
        .flatMap((d) => d.coupons)
        .filter((c) => c.title === policyValues("stock").title);
      ensure(existing.length <= 1, "STOCK_ALREADY_OVERISSUED");
      if (existing.length && !state.competitionCoupon && !state.competitionBalances)
        blocked("EXISTING_STOCK_WITHOUT_OWNED_PROOF");
      let results;
      const resumedCompetition = Boolean(state.competitionCoupon);
      if (!state.competitionCoupon) {
        if (!existing.length)
          ensure(beforeA.balance >= 40 && beforeB.balance >= 40, "STOCK_BALANCE_PREREQUISITE");
        state.competitionBalances ??= { customer_a: beforeA.balance, customer_b: beforeB.balance };
        save();
        results = await Promise.all([
          rpc("customer_a", "benefit_exchange", {
            _policy_id: state.stockPolicy,
            _request_id: state.requests.exchangeA,
          }),
          rpc("customer_b", "benefit_exchange", {
            _policy_id: state.stockPolicy,
            _request_id: state.requests.exchangeB,
          }),
        ]);
        ensure(results.filter((r) => r.ok).length === 1, "SINGLE_STOCK_ONE_SUCCESS_REQUIRED");
        reject(
          results.find((r) => !r.ok),
          "SINGLE_STOCK_REJECT",
          "BENEFIT_SOLD_OUT",
        );
        state.competitionOwner = results[0].ok ? "customer_a" : "customer_b";
        state.competitionCoupon = results.find((r) => r.ok).data.id;
        receipt("stock_initial_competition", {
          couponId: state.competitionCoupon,
          owner: state.competitionOwner,
        });
      } else {
        resumed("stock_initial_competition");
        const winner = state.competitionOwner,
          loser = winner === "customer_a" ? "customer_b" : "customer_a";
        results = await Promise.all([
          rpc(winner, "benefit_exchange", {
            _policy_id: state.stockPolicy,
            _request_id:
              winner === "customer_a" ? state.requests.exchangeA : state.requests.exchangeB,
          }),
          rpc(loser, "benefit_exchange", {
            _policy_id: state.stockPolicy,
            _request_id: randomUUID(),
          }),
        ]);
        ensure(
          results[0].ok && results[0].data.id === state.competitionCoupon,
          "STOCK_SUCCESS_REPLAY_CHANGED",
        );
        reject(results[1], "EXHAUSTED_STOCK_RETRY_DENIED", "BENEFIT_SOLD_OUT");
      }
      const afterA = await get("customer_a"),
        afterB = await get("customer_b");
      const issued = [afterA, afterB]
        .flatMap((d) => d.coupons)
        .filter((c) => c.title === policyValues("stock").title);
      ensure(
        issued.length === 1 && issued[0].id === state.competitionCoupon,
        "STOCK_COUPON_COUNT_MISMATCH",
      );
      const winner = state.competitionOwner,
        loser = winner === "customer_a" ? "customer_b" : "customer_a";
      if (resumedCompetition) {
        ensure(
          afterA.balance === beforeA.balance && afterB.balance === beforeB.balance,
          "STOCK_REPLAY_BALANCE_CHANGED",
        );
      } else {
        ensure(
          (await get(winner)).balance === state.competitionBalances[winner] - 40 &&
            (await get(loser)).balance === state.competitionBalances[loser],
          "STOCK_BALANCE_MISMATCH",
        );
      }
      const [exchangeAudit] = await h.handle
        .sql`SELECT count(*)::integer count,min(points)::integer points FROM private.benefit_events WHERE coupon_id=${state.competitionCoupon} AND kind='exchange' AND owner_id=${h.actorId(winner)}`;
      ensure(
        exchangeAudit.count === 1 && exchangeAudit.points === -40,
        "STOCK_EXCHANGE_LEDGER_MISMATCH",
      );
      reject(
        await replayUse(loser, state.competitionCoupon, "use", issued[0].revision, randomUUID()),
        "COMPETITION_FOREIGN_COUPON_DENIED",
        "BENEFIT_NOT_FOUND",
      );
      h.proof.benefits.stockConcurrency = {
        newCouponThisRun: existing.length === 0,
        success: 1,
        denied: 1,
        totalCoupons: issued.length,
      };
    });
    await step(
      "benefit_coupon_use_concurrency_cancel_and_idempotent_refund",
      "customer_a",
      async () => {
        ensure(state.competitionCoupon && state.competitionOwner, "STOCK_COUPON_PREREQUISITE");
        const role = state.competitionOwner,
          id = state.competitionCoupon;
        let coupon = await ownCoupon(role, id);
        if (!state.completed.stock_use_competition) {
          ensure(
            coupon.status === "available" || state.useInitialRevision,
            "STOCK_USE_PREREQUISITE",
          );
          state.useInitialRevision ??= coupon.revision;
          save();
          const results = await Promise.all(
            [state.requests.use1, state.requests.use2].map((request) =>
              replayUse(role, id, "use", state.useInitialRevision, request),
            ),
          );
          ensure(results.filter((r) => r.ok).length === 1, "COUPON_USE_ONE_SUCCESS_REQUIRED");
          reject(
            results.find((r) => !r.ok),
            "COUPON_CONCURRENT_USE_DENIED",
            "BENEFIT_CONFLICT",
          );
          state.useWinnerRequest = results[0].ok ? state.requests.use1 : state.requests.use2;
          receipt("stock_use_competition", {
            couponId: id,
            initialRevision: state.useInitialRevision,
            newUseThisRun: coupon.status === "available",
          });
        } else resumed("stock_use_competition");
        coupon = await ownCoupon(role, id);
        if (coupon.status === "used")
          ok(
            await replayUse(role, id, "undo_use", coupon.revision, randomUUID()),
            "COMPETITION_UNDO_USE",
          );
        coupon = await ownCoupon(role, id);
        if (coupon.status === "available") {
          state.refundRequest ??= randomUUID();
          state.refundRevision = coupon.revision;
          save();
          ok(
            await replayUse(role, id, "return", coupon.revision, state.refundRequest),
            "COMPETITION_REFUND",
          );
          receipt("stock_return");
        }
        ensure(state.refundRequest && state.refundRevision, "OWNED_REFUND_REQUEST_REQUIRED");
        const before = (await get(role)).balance;
        const replays = await Promise.all(
          [1, 2].map(() =>
            replayUse(role, id, "return", state.refundRevision, state.refundRequest),
          ),
        );
        ensure(
          replays.every((r) => r.ok && r.data.status === "returned" && r.data.id === id),
          "REFUND_REPLAY_FAILED",
        );
        ensure((await get(role)).balance === before, "REFUND_REPLAY_DOUBLE_CREDIT");
        const [audit] = await h.handle
          .sql`SELECT count(*)::integer count,min(points)::integer points,min(balance_after)::integer original_balance_after FROM private.benefit_events WHERE coupon_id=${id} AND kind='return'`;
        ensure(
          audit.count === 1 &&
            audit.points === 40 &&
            audit.original_balance_after === state.competitionBalances[role],
          "ONE_ORIGINAL_REFUND_EVENT_REQUIRED",
        );
        h.proof.benefits.couponUseAndRefund = {
          oneUseAccepted: true,
          staleUseDenied: true,
          sameRefundReplays: 2,
          refundEvents: audit.count,
        };
      },
    );
    await step("benefit_refresh_relogin_history_and_admin_followup", "customer_a", async () => {
      const before = await get("customer_a"),
        page = await customerMenu();
      await page.reload();
      await expect(page.getByRole("heading", { name: "내 쿠폰", exact: true })).toBeVisible();
      await h.sessions.get("customer_a").context.close();
      await h.login("customer_a");
      const after = await get("customer_a");
      ensure(digest(before) === digest(after), "BENEFIT_RELOGIN_STATE_CHANGED");
      await customerMenu();
      let summary = await admin();
      let auditPage = 1;
      const isRefund = (e) =>
        e.couponId === state.competitionCoupon &&
        e.kind === "return" &&
        e.actorId === h.actorId(state.competitionOwner) &&
        e.ownerId === h.actorId(state.competitionOwner);
      while (!summary.events.some(isRefund) && auditPage < Math.ceil(summary.total / summary.size))
        summary = await admin(++auditPage);
      ensure(summary.events.some(isRefund), "ADMIN_REFUND_AUDIT_TARGET_REQUIRED");
      const adminPage = await adminMenu();
      for (let pageNumber = 2; pageNumber <= auditPage; pageNumber++) {
        await adminPage.getByRole("button", { name: "다음", exact: true }).click();
        await expect(
          adminPage.getByText(
            `${pageNumber} / ${Math.ceil(summary.total / summary.size)} 페이지 · ${summary.total}개`,
            { exact: true },
          ),
        ).toBeVisible();
      }
      await expect(
        adminPage.getByText(state.competitionCoupon, { exact: true }).first(),
      ).toBeVisible();
      h.proof.benefits.persistence = {
        sameStateAfterReloadAndNewAuthSession: true,
        adminAuditIdentifiesSubjectAndCoupon: true,
      };
    });
    await step("benefit_mobile_desktop_large_text_captures", "customer_a", async () => {
      const page = await customerMenu();
      for (const width of [390, 1365]) {
        await page.setViewportSize({ width, height: 900 });
        await h.screenshot("customer_a", "benefits-" + width);
        ensure(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
          "BENEFIT_HORIZONTAL_OVERFLOW",
        );
      }
      await page.setViewportSize({ width: 390, height: 900 });
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "200%";
      });
      await h.screenshot("customer_a", "benefits-390-font200");
      ensure(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        "BENEFIT_LARGE_TEXT_OVERFLOW",
      );
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "";
      });
      const adminPage = await adminMenu();
      await adminPage.setViewportSize({ width: 390, height: 900 });
      await h.screenshot("admin", "benefits-admin-390");
      ensure(
        await adminPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        "BENEFIT_ADMIN_OVERFLOW",
      );
    });
  } finally {
    await step(
      "benefit_restore_owned_policy_selection_and_preserve_old_data",
      "admin",
      async () => {
        const current = await admin();
        if (current.activePolicyId !== state.originalActivePolicy) {
          ensure(
            [state.flowPolicy, state.stockPolicy].includes(current.activePolicyId),
            "UNOWNED_POLICY_SELECTION_CHANGED",
          );
          ok(
            await rpc("admin", "benefit_select_policy", {
              _policy_id: state.originalActivePolicy,
              _expected_revision: current.revision,
              _request_id: randomUUID(),
            }),
            "BENEFIT_ORIGINAL_POLICY_RESTORE",
          );
        }
        for (const [table, expected] of Object.entries(original)) {
          const after = (
            await h.handle.sql.unsafe(
              `SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text),'[]'::jsonb) data FROM ${table} x`,
            )
          )[0].data;
          ensure(digest(after) === expected, "BENEFIT_OLD_DATA_CHANGED_" + table);
        }
        h.proof.benefits.oldFixtureBodiesPreserved = true;
        h.proof.benefits.originalPolicySelectionRestored = true;
        h.proof.benefits.recordsDeletedForQuota = false;
        h.proof.benefits.policyIds = { flow: state.flowPolicy, stock: state.stockPolicy };
      },
    );
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  let h;
  try {
    h = await createHarness({ configPath: process.argv[2], label: "benefits", minimumSql: 131 });
    await h.ready();
    await runBenefits(h);
  } catch (error) {
    if (h)
      await h.step("benefits_unexpected", "admin", async () => {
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
