import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createHarness, readPrivateJson, digest } from "./isolated-harness.mjs";

/** Root executes against its explicit official-local fixture; never seeds payment evidence. */
export async function runStatementMonthly(h) {
  const { ensure, expect, ok, rpc, step, visit } = h;
  const file = path.join(h.config.outputDirectory, "statement-monthly-owned.local-secret.json");
  const state = fs.existsSync(file)
    ? readPrivateJson(file)
    : { projectId: h.target.projectId, marker: "합성 월별 명세 " + h.runId };
  ensure(state.projectId === h.target.projectId, "MONTHLY_TARGET_CHANGED");
  const save = () => fs.writeFileSync(file, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  const counselorId = h.config.statementCounselorId ?? h.fixture.assignedCounselorId;
  const sourceBookingId = h.config.statementSourceBookingId;
  const [clock] = await h.handle
    .sql`SELECT to_char(now() AT TIME ZONE 'Asia/Seoul','YYYY-MM') period`;
  state.period ??= clock.period;
  ensure(state.period === clock.period, "OWNED_FLOW_MONTH_CHANGED_REVIEW_REQUIRED");
  const period = state.period,
    from = period.slice(0, 4) + "-01";
  const otherBefore = await h.handle
    .sql`SELECT id,to_jsonb(b) body FROM public.bookings b WHERE id IS DISTINCT FROM ${sourceBookingId ?? null}::uuid ORDER BY id`;
  const evidence = (h.proof.monthlyStatements = {
    originalIds: ["CM-0209", "CM-0210"],
    period,
    firstWrites: {},
    actualMoney: 0,
    payments: 0,
    bankReceiptVerification: "NOT_RUN",
    syntheticArithmetic: "SEPARATE_PGLITE_EVIDENCE",
    layout: [],
    physicalDevice: "NOT_RUN",
  });
  let preflight = false;
  let recalculationVerified = false;
  const get = async (id = state.statementId, role = "assigned_counselor") =>
    ok(await rpc(role, "statement_get", { _id: id }), "MONTHLY_GET").statement;
  const series = async (role = "assigned_counselor") =>
    ok(
      await rpc(role, "statement_monthly", {
        _counselor_id: counselorId,
        _policy_id: state.policyId,
        _from: from,
        _to: period,
      }),
      "MONTHLY_SERIES",
    );
  const pageFor = async (role = "assigned_counselor", id) => {
    const page = await visit(
      role,
      (role === "admin" ? "/admin/settlements" : "/settlements") + "?period=" + period,
    );
    await page.getByRole("combobox", { name: "상담사", exact: true }).selectOption(counselorId);
    await page
      .getByRole("combobox", { name: "시험 규칙", exact: true })
      .selectOption(state.policyId);
    await expect(page.getByTestId("statement-monthly-table")).toBeVisible();
    if (id) {
      await page
        .locator(`[data-testid="statement-row"][data-statement-id="${id}"]`)
        .getByRole("button", { name: "명세 보기", exact: true })
        .click();
      await expect(page.getByTestId("statement-calculation-basis")).toBeVisible();
    }
    return page;
  };
  const reviewArgs = (s, status, requestId = randomUUID()) => ({
    _id: s.id,
    _state: status,
    _revision: s.revision,
    _reason: "합성 월별 명세 현재 근거 검토",
    _request_id: requestId,
    _source_hash: s.sourceHash,
    _calculation_version: s.calculationVersion,
    _policy_version: s.policySnapshotVersion,
  });
  const denied = async (value, code) => {
    h.reject(value, code);
    ensure(JSON.stringify(value.data).includes(code), "EXPECTED_DOMAIN_ERROR_" + code);
  };
  await step("monthly_gate_and_owned_unpaid_source_booking_preflight", "admin", async () => {
    const [gate] = await h.handle
      .sql`SELECT enabled FROM private.statement_settings WHERE singleton`;
    ensure(gate?.enabled, "STATEMENT_GATE_REQUIRED");
    if (state.policyId) {
      const [policy] = await h.handle
        .sql`SELECT name,commission_bps,created_by FROM private.statement_policies WHERE id=${state.policyId}`;
      ensure(
        policy?.name === state.marker &&
          policy.commission_bps === 1250 &&
          policy.created_by === h.actorId("admin"),
        "OWNED_POLICY_MATCH",
      );
    }
    ensure(sourceBookingId, "OWNED_STATEMENT_SOURCE_BOOKING_REQUIRED");
    const [b] = await h.handle
      .sql`SELECT id,user_id,tarotist_id,to_char(booking_date,'YYYY-MM') period,status,payment_status,paid_at,refunded_at,confirmation_basis,payment_environment,memo FROM public.bookings WHERE id=${sourceBookingId}`;
    ensure(
      b?.user_id === h.actorId("customer_a") &&
        b.tarotist_id === counselorId &&
        b.period === period,
      "OWNED_STATEMENT_BOOKING_RELATION",
    );
    ensure(
      b.paid_at === null &&
        b.refunded_at === null &&
        b.payment_status === "unpaid" &&
        !["provider_verified", "simulator_verified"].includes(b.confirmation_basis),
      "UNPAID_SOURCE_ONLY",
    );
    ensure(
      b.status === "pending_payment" || (state.cancelled && b.status === "cancelled"),
      "UNTOUCHED_OR_OWN_CANCELLED_SOURCE",
    );
    ensure(
      state.sourceBookingId === undefined || state.sourceBookingId === sourceBookingId,
      "SOURCE_BOOKING_CHANGED",
    );
    state.sourceBookingId = sourceBookingId;
    save();
    preflight = true;
    evidence.sourcePayment = {
      paidAt: null,
      refundedAt: null,
      paymentStatus: b.payment_status,
      basis: b.confirmation_basis,
      environment: b.payment_environment,
    };
  });
  await step(
    "monthly_policy_and_snapshot_created_through_actual_application",
    "admin",
    async () => {
      ensure(preflight, "OWNED_PREFLIGHT_REQUIRED");
      if (!state.policyId) {
        const page = await visit("admin", "/admin/settlements?period=" + period);
        await page.getByText("시험 규칙 등록", { exact: true }).click();
        await page.getByRole("textbox", { name: "규칙 이름", exact: true }).fill(state.marker);
        await page.getByRole("spinbutton", { name: /공제율/ }).fill("12.5");
        await page
          .getByRole("textbox", { name: "등록 사유", exact: true })
          .fill("격리 월별 합성 명세 계산 확인");
        await page.getByRole("button", { name: "등록", exact: true }).click();
        await expect(page.getByText("시험 규칙을 등록했어요.", { exact: true })).toBeVisible();
        const rows = await h.handle
          .sql`SELECT id FROM private.statement_policies WHERE name=${state.marker} AND created_by=${h.actorId("admin")}`;
        ensure(rows.length === 1, "ONE_OWNED_POLICY");
        state.policyId = rows[0].id;
        evidence.firstWrites.policy = "NEW_UI_POLICY";
        save();
      } else evidence.firstWrites.policy = "EXISTING_OWNED_POLICY";
      const page = await pageFor();
      const beforeSnapshots = await h.handle
        .sql`SELECT id FROM private.settlement_statements WHERE counselor_id=${counselorId} AND policy_id=${state.policyId} AND period=(${period}||'-01')::date`;
      await page.getByRole("button", { name: "명세 계산", exact: true }).click();
      await expect(page.getByTestId("statement-calculation-basis")).toContainText("계산 v2");
      const rows = await h.handle
        .sql`SELECT id FROM private.settlement_statements WHERE counselor_id=${counselorId} AND policy_id=${state.policyId} AND period=(${period}||'-01')::date ORDER BY created_at DESC,id DESC`;
      ensure(rows.length > 0, "UI_CALCULATED_SNAPSHOT");
      state.statementId = rows[0].id;
      evidence.firstWrites.snapshot = beforeSnapshots.some((row) => row.id === state.statementId)
        ? "EXISTING_SNAPSHOT_REQUERY"
        : "NEW_UI_SNAPSHOT";
      state.beforeChangeId ??= state.statementId;
      save();
      const s = await get();
      ensure(
        s.freshness.current &&
          s.calculationVersion === 2 &&
          s.policySnapshotVersion === s.policy.version,
        "CURRENT_SOURCE_VERSIONS",
      );
      evidence.initialSnapshot = {
        id: s.id,
        sourceHash: s.sourceHash,
        totals: s.totals,
        calculationVersion: s.calculationVersion,
        policyVersion: s.policySnapshotVersion,
      };
    },
  );
  await step(
    "monthly_actual_simultaneous_review_CAS_and_old_screen_rejection",
    "admin",
    async () => {
      ensure(preflight && state.statementId, "SNAPSHOT_REQUIRED");
      const s = await get();
      const target = s.state === "reviewed" ? "needs_review" : "reviewed";
      await h.fresh("admin", "concurrent_statement_reviews");
      const calls = [reviewArgs(s, target), reviewArgs(s, target)];
      const responses = await Promise.all(
        calls.map((args) => rpc("admin", "statement_review_current", args)),
      );
      const successes = responses.filter((r) => r.status >= 200 && r.status < 300),
        conflicts = responses.filter((r) => r.status >= 400);
      ensure(successes.length === 1 && conflicts.length === 1, "ONE_REVIEW_WINS_ONE_CONFLICT");
      await denied(conflicts[0], "STATEMENT_CONFLICT");
      const saved = await get();
      ensure(saved.revision === s.revision + 1 && saved.state === target, "ONE_REVISION_INCREMENT");
      await denied(
        await rpc("admin", "statement_review_current", reviewArgs(s, target)),
        "STATEMENT_CONFLICT",
      );
      evidence.reviewConcurrency = {
        statuses: responses.map((r) => r.status),
        beforeRevision: s.revision,
        afterRevision: saved.revision,
        freshConcurrentRequests: 2,
      };
    },
  );
  await step(
    "monthly_changed_source_blocks_approval_then_recalculation_preserves_history",
    "customer_a",
    async () => {
      ensure(preflight && state.beforeChangeId, "SOURCE_PREFLIGHT_REQUIRED");
      const [before] = await h.handle
        .sql`SELECT to_jsonb(b) body FROM public.bookings b WHERE id=${sourceBookingId}`;
      ensure(before?.body.status === "pending_payment", "OWNED_SOURCE_STILL_PENDING");
      const cancellation = await rpc("customer_a", "cancel_booking", {
        _booking_id: sourceBookingId,
      });
      h.reject(cancellation, "CUSTOMER_DEADLINE_CANCELLATION_REQUIRED");
      ensure(
        cancellation.data?.message === "상담 시작 24시간 이내 예약은 취소할 수 없습니다.",
        "EXACT_CUSTOMER_CANCELLATION_DEADLINE",
      );
      const [afterDenial] = await h.handle
        .sql`SELECT to_jsonb(b) body FROM public.bookings b WHERE id=${sourceBookingId}`;
      ensure(
        digest(before.body) === digest(afterDenial?.body),
        "CANCELLATION_DENIAL_PRESERVES_BOOKING",
      );
      evidence.customerCancellation = {
        status: cancellation.status,
        domain: "상담 시작 24시간 이내 예약은 취소할 수 없습니다.",
        actualAuth: true,
        bookingUnchanged: true,
      };
      const protectedFields = (row) => {
        const { memo: _memo, updated_at: _updatedAt, ...fields } = row;
        return digest(fields);
      };
      state.memoChange ??= {
        bookingId: sourceBookingId,
        originalMemo: before.body.memo,
        originalUpdatedAt: before.body.updated_at,
        protectedFieldsHash: protectedFields(before.body),
        memo: state.marker + " / 원자료 갱신 확인. 실수납 및 예약 조건 변경 없음.",
      };
      save();
      const plan = state.memoChange;
      ensure(
        plan.bookingId === sourceBookingId &&
          protectedFields(before.body) === plan.protectedFieldsHash,
        "OWNED_MEMO_PLAN_PROTECTED_FIELDS",
      );
      if (before.body.memo !== plan.memo) {
        ensure(
          before.body.memo === plan.originalMemo &&
            before.body.updated_at === plan.originalUpdatedAt,
          "OWNED_MEMO_SOURCE_CHANGED_REVIEW_REQUIRED",
        );
        const changed = ok(
          await h.api(
            "customer_a",
            "/rest/v1/bookings?id=eq." +
              sourceBookingId +
              "&updated_at=eq." +
              encodeURIComponent(plan.originalUpdatedAt) +
              "&select=id,memo,updated_at",
            { memo: plan.memo },
            "PATCH",
          ),
          "UPDATE_OWN_SYNTHETIC_BOOKING_MEMO",
        );
        ensure(
          changed.length === 1 && changed[0].id === sourceBookingId,
          "EXACT_ONE_OWNED_MEMO_UPDATE",
        );
        evidence.firstWrites.sourceChange = "OWNED_CUSTOMER_MEMO_ONLY_UPDATE";
      } else evidence.firstWrites.sourceChange = "EXISTING_OWNED_MEMO_REQUERY_NO_WRITE";
      const [afterMemo] = await h.handle
        .sql`SELECT to_jsonb(b) body FROM public.bookings b WHERE id=${sourceBookingId}`;
      ensure(
        afterMemo?.body.memo === plan.memo &&
          afterMemo.body.updated_at !== plan.originalUpdatedAt &&
          protectedFields(afterMemo.body) === plan.protectedFieldsHash,
        "ONLY_MEMO_AND_SERVER_UPDATED_AT_CHANGED",
      );
      plan.changedUpdatedAt = afterMemo.body.updated_at;
      plan.verified = true;
      save();
      const bookingPage = await visit("customer_a", "/booking/" + sourceBookingId);
      await expect(bookingPage.getByText(plan.memo, { exact: true })).toBeVisible();
      await bookingPage.reload();
      await expect(bookingPage.getByText(plan.memo, { exact: true })).toBeVisible();
      evidence.sourceChange = {
        workflow: "CUSTOMER_OWN_SYNTHETIC_BOOKING_MEMO_ONLY",
        bookingId: sourceBookingId,
        oldUpdatedAt: plan.originalUpdatedAt,
        serverUpdatedAt: plan.changedUpdatedAt,
        protectedFieldsHash: plan.protectedFieldsHash,
        memoHash: digest(plan.memo),
        bookingPageReload: true,
        additionalBookings: 0,
        adminOverrides: 0,
      };
      const old = await get(state.beforeChangeId);
      ensure(
        !old.freshness.current && old.freshness.reasons.includes("source_changed"),
        "OLD_SNAPSHOT_STALE",
      );
      await denied(
        await rpc("admin", "statement_review_current", reviewArgs(old, "reviewed")),
        "STATEMENT_STALE",
      );
      const oldPage = await pageFor("admin", old.id);
      await oldPage
        .getByRole("textbox", { name: "검토 사유", exact: true })
        .fill("변경 원자료 검토 시도");
      await expect(oldPage.getByRole("button", { name: "검토 완료", exact: true })).toBeDisabled();
      await expect(oldPage.getByTestId("statement-stale-warning")).toBeVisible();
      // This harness owns the unsaved reason above; discard it explicitly through the UI.
      await oldPage.getByRole("textbox", { name: "검토 사유", exact: true }).fill("");
      await oldPage.getByRole("button", { name: "명세 계산", exact: true }).click();
      await expect(oldPage.getByTestId("statement-stale-warning")).toHaveCount(0);
      const data = await series();
      const selected = data.months.find((m) => m.period === period)?.statement;
      ensure(
        selected && selected.id !== old.id && selected.freshness.current,
        "NEW_CURRENT_SNAPSHOT",
      );
      const previousCurrent = state.statementId;
      state.statementId = selected.id;
      save();
      const preserved = await get(old.id);
      ensure(
        preserved.sourceHash === old.sourceHash &&
          digest(preserved.rows) === digest(old.rows) &&
          digest(preserved.history) === digest(old.history),
        "OLD_SNAPSHOT_AND_HISTORY_PRESERVED",
      );
      evidence.recalculated = {
        oldId: old.id,
        newId: selected.id,
        reusedOnRerun: previousCurrent === selected.id,
      };
      recalculationVerified = true;
    },
  );
  await step(
    "monthly_graph_table_detail_and_CSV_use_one_snapshot_per_month",
    "assigned_counselor",
    async () => {
      if (!recalculationVerified || state.statementId === state.beforeChangeId) {
        throw Object.assign(new Error("A distinct current snapshot must first be verified."), {
          blocked: true,
          safeCode: "RECALCULATED_SNAPSHOT_PREREQUISITE_NOT_VERIFIED",
        });
      }
      const s = await get(),
        data = await series(),
        selected = data.months.find((m) => m.period === period)?.statement;
      ensure(
        selected?.id === s.id && digest(selected.totals) === digest(s.totals),
        "ONE_MONTH_ONE_SNAPSHOT",
      );
      const page = await pageFor("assigned_counselor", s.id);
      for (const key of [
        "bookingAmount",
        "reportedAmount",
        "verifiedReceiptAmount",
        "testReceiptAmount",
        "refundAmount",
        "completedRefundAmount",
        "pendingRefundAmount",
        "plannedAmount",
      ]) {
        await page.getByRole("combobox", { name: "표시 금액", exact: true }).selectOption(key);
        const chart = page
          .getByTestId("statement-monthly-chart")
          .locator(`[data-period="${period}"]`);
        await expect(chart).toHaveAttribute("data-statement-id", s.id);
        await expect(chart).toHaveAttribute("data-value", String(s.totals[key]));
        await expect(
          page.getByTestId("statement-monthly-table").locator(`tr[data-period="${period}"]`),
        ).toContainText(s.totals[key].toLocaleString("ko-KR") + "원");
        await expect(page.getByTestId("statement-total-" + key)).toHaveText(
          s.totals[key].toLocaleString("ko-KR") + "원",
        );
      }
      const download = page.waitForEvent("download");
      await page.getByRole("button", { name: "기간 CSV 저장", exact: true }).click();
      const artifact = await download,
        temp = await artifact.path();
      ensure(temp, "CSV_DOWNLOAD_REQUIRED");
      const csv = fs.readFileSync(temp, "utf8");
      ensure(
        csv.includes(s.id) &&
          csv.includes(s.sourceHash) &&
          csv.includes('"' + s.totals.plannedAmount + '"'),
        "CSV_SAME_SNAPSHOT",
      );
      ensure(
        csv.split(s.id).length === 2 && !csv.includes(state.beforeChangeId),
        "CSV_NO_OLD_SNAPSHOT_DUPLICATE",
      );
      evidence.monthlyCsv = {
        sha256: digest(csv),
        bytes: Buffer.byteLength(csv),
        rows: data.months.length,
        selectedSnapshotId: s.id,
      };
    },
  );
  await step(
    "monthly_period_navigation_auth_persistence_and_four_role_denial",
    "assigned_counselor",
    async () => {
      const page = await pageFor();
      await page.getByRole("button", { name: "이전 달", exact: true }).click();
      await expect(page.getByLabel("조회 월", { exact: true })).not.toHaveValue(period);
      await page.getByRole("button", { name: "다음 달", exact: true }).click();
      await expect(page.getByLabel("조회 월", { exact: true })).toHaveValue(period);
      await h.login("assigned_counselor");
      await pageFor("assigned_counselor", state.statementId);
      await page.reload();
      ensure((await get()).id === state.statementId, "AUTH_PERSISTED_SNAPSHOT");
      for (const role of ["customer_a", "customer_b", "unrelated_counselor", "ops_viewer"]) {
        await h.fresh(role, "monthly_denied_current_auth");
        await denied(
          await rpc(role, "statement_monthly", {
            _counselor_id: counselorId,
            _policy_id: state.policyId,
            _from: from,
            _to: period,
          }),
          "STATEMENT_FORBIDDEN",
        );
      }
    },
  );
  await step(
    "monthly_layout_keyboard_hit_targets_and_unchanged_payment_evidence",
    "assigned_counselor",
    async () => {
      const page = await pageFor("assigned_counselor", state.statementId);
      for (const [width, font] of [
        [360, 100],
        [390, 100],
        [768, 100],
        [1365, 100],
        [390, 200],
      ]) {
        await page.setViewportSize({ width, height: 844 });
        await page.evaluate((f) => {
          document.documentElement.style.fontSize = f + "%";
        }, font);
        const controls = [
          page.getByRole("button", { name: "기간 조회", exact: true }),
          page.getByRole("combobox", { name: "표시 금액", exact: true }),
          page.getByRole("button", { name: "기간 CSV 저장", exact: true }),
        ];
        for (const control of controls) {
          await control.scrollIntoViewIfNeeded();
          await control.evaluate((el) => el.scrollIntoView({ block: "center" }));
          const box = await control.evaluate((el) => {
            const r = el.getBoundingClientRect();
            const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return {
              fits:
                r.left >= 0 &&
                r.right <= innerWidth + 1 &&
                r.top >= 0 &&
                r.bottom <= innerHeight + 1,
              hit: top === el || el.contains(top),
              documentWidth: document.documentElement.scrollWidth,
              viewport: innerWidth,
            };
          });
          ensure(
            box.fits && box.hit && box.documentWidth <= box.viewport + 1,
            "MONTHLY_CONTROL_GEOMETRY",
          );
        }
        await page.getByTestId("statement-monthly-chart").scrollIntoViewIfNeeded();
        await h.screenshot("assigned_counselor", `monthly-${width}-${font}`);
        evidence.layout.push({ width, font, hitTargets: 3 });
      }
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "100%";
      });
      const select = page.getByRole("combobox", { name: "표시 금액", exact: true });
      await select.focus();
      await expect(select).toBeFocused();
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Tab");
      const [b] = await h.handle
        .sql`SELECT payment_status,paid_at,refunded_at,confirmation_basis,payment_environment FROM public.bookings WHERE id=${sourceBookingId}`;
      ensure(
        b.payment_status === evidence.sourcePayment.paymentStatus &&
          b.paid_at === null &&
          b.refunded_at === null &&
          b.confirmation_basis === evidence.sourcePayment.basis &&
          b.payment_environment === evidence.sourcePayment.environment,
        "NO_RECEIPT_PROMOTION_OR_MONEY_MOVEMENT",
      );
      const after = await h.handle
        .sql`SELECT id,to_jsonb(b) body FROM public.bookings b WHERE id IS DISTINCT FROM ${sourceBookingId}::uuid ORDER BY id`;
      ensure(digest(otherBefore) === digest(after), "OTHER_BOOKINGS_UNCHANGED");
    },
  );
}
export async function main(configPath) {
  let h;
  try {
    h = await createHarness({ configPath, label: "statement-monthly", minimumSql: 144 });
    await h.ready();
    await runStatementMonthly(h);
  } catch (error) {
    if (h)
      await h.step("statement_monthly_unexpected", "admin", async () => {
        throw error;
      });
    else throw error;
  } finally {
    if (h) return await h.finish();
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename))
  main(process.argv[process.argv.indexOf("--config") + 1])
    .then((r) => {
      process.exitCode = r.status === "PASS" ? 0 : 1;
    })
    .catch((error) => {
      console.log(
        JSON.stringify({
          status: "FAIL",
          code: error.safeCode ?? error.code ?? "PREFLIGHT_FAILED",
        }),
      );
      process.exitCode = 1;
    });
