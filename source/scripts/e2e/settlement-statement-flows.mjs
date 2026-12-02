import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createHarness, readPrivateJson, digest } from "./isolated-harness.mjs";

export async function runSettlementStatements(h) {
  const { ensure, expect, step, ok, rpc, visit } = h;
  const file = path.join(h.config.outputDirectory, "statements-owned-flow.local-secret.json");
  const state = fs.existsSync(file)
    ? readPrivateJson(file)
    : { projectId: h.target.projectId, marker: "합성 명세 " + h.runId };
  ensure(state.projectId === h.target.projectId, "STATEMENT_STATE_TARGET");
  const save = () => fs.writeFileSync(file, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  const [clock] = await h.handle
    .sql`SELECT to_char(now() AT TIME ZONE 'Asia/Seoul','YYYY-MM') period`;
  const period = state.period ?? clock.period;
  state.period = period;
  const before = await h.handle.sql`SELECT to_jsonb(b) data FROM public.bookings b ORDER BY id`;
  const sourceHash = digest(before);
  h.proof.statements = {
    originalIds: ["CM-0199-02", "CM-0209", "CM-0210", "CM-0211-03", "CM-0214-02"],
    period,
    payments: 0,
    transfers: 0,
    realPolicyApproval: false,
    firstWrite: {},
    nonzeroProviderVerifiedReceiptInActualDB: "NOT_ASSUMED",
    physicalDevice: "NOT_RUN",
  };
  const get = async (role = "assigned_counselor") =>
    ok(await rpc(role, "statement_get", { _id: state.statementId }), "STATEMENT_GET").statement;
  const openDetail = async (role, manage = false) => {
    const page = await visit(
      role,
      (manage ? "/admin/settlements" : "/settlements") + "?period=" + period,
    );
    await page
      .locator(`[data-testid="statement-row"][data-statement-id="${state.statementId}"]`)
      .getByRole("button", { name: "명세 보기", exact: true })
      .click();
    await expect(page.getByRole("region", { name: "명세 상세", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "CSV 저장", exact: true })).toBeVisible();
    await expect(page.getByTestId("statement-total-bookingAmount").last()).toBeVisible();
    return page;
  };
  const expectLayout = async (page) => {
    const measure = () =>
      page.evaluate(() => {
        const heading = document.querySelector('[data-testid="statement-detail-heading"]');
        const selectsWithinLabels = [...document.querySelectorAll("main select")].every(
          (select) => {
            const box = select.getBoundingClientRect(),
              label = select.closest("label")?.getBoundingClientRect();
            return label && box.left >= label.left - 1 && box.right <= label.right + 1;
          },
        );
        return {
          viewport: innerWidth,
          documentWidth: document.documentElement.scrollWidth,
          headingFits: !!heading && heading.scrollWidth <= heading.clientWidth + 1,
          selectsWithinLabels,
        };
      });
    await expect
      .poll(async () => {
        const measured = await measure();
        return (
          measured.documentWidth <= measured.viewport + 1 &&
          measured.headingFits &&
          measured.selectsWithinLabels
        );
      })
      .toBe(true);
    h.proof.statements.layout ??= [];
    h.proof.statements.layout.push(await measure());
  };
  await step("statement_test_gate_and_unchanged_booking_baseline", "admin", async () => {
    const [gate] = await h.handle
      .sql`SELECT enabled FROM private.statement_settings WHERE singleton`;
    ensure(gate?.enabled, "EXPLICIT_LOCAL_STATEMENT_ENABLEMENT_REQUIRED");
    const dashboard = ok(
      await rpc("admin", "statement_dashboard", { _period: period }),
      "ADMIN_DASHBOARD",
    );
    ensure(dashboard.admin, "ACTUAL_ADMIN_REQUIRED");
    if (state.policyId) {
      const p = dashboard.policies.find((p) => p.id === state.policyId);
      ensure(p?.name === state.marker && p.commissionBps === 1250, "ORIGINAL_TEST_POLICY_MATCH");
    }
  });
  await step("statement_admin_creates_versioned_test_policy_in_UI", "admin", async () => {
    if (state.policyId) {
      h.proof.statements.firstWrite.policy = {
        status: "EXISTING_POLICY_REQUERY",
        firstRunId: state.firstRunId,
      };
      return;
    }
    const page = await visit("admin", "/admin/settlements?period=" + period);
    await page.getByText("시험 규칙 등록", { exact: true }).click();
    await page.getByRole("textbox", { name: "규칙 이름", exact: true }).fill(state.marker);
    await page.getByRole("spinbutton", { name: /공제율/ }).fill("12.5");
    await page
      .getByRole("textbox", { name: "등록 사유", exact: true })
      .fill("격리 합성 명세의 공제 계산 확인");
    await h.fresh("admin", "statement_policy_UI_submit");
    await page.getByRole("button", { name: "등록", exact: true }).click();
    await expect(page.getByText("시험 규칙을 등록했어요.", { exact: true })).toBeVisible();
    const rows = await h.handle
      .sql`SELECT id FROM private.statement_policies WHERE name=${state.marker} AND created_by=${h.actorId("admin")}`;
    ensure(rows.length === 1, "ONE_VERSIONED_POLICY");
    state.policyId = rows[0].id;
    state.firstRunId = h.runId;
    save();
    h.proof.statements.firstWrite.policy = "FRESH_UI_CREATION";
  });
  await step(
    "statement_counselor_monthly_calculation_and_actual_fund_evidence",
    "assigned_counselor",
    async () => {
      ensure(state.policyId, "TEST_POLICY_REQUIRED");
      const page = await visit("assigned_counselor", "/settlements?period=" + period);
      await page
        .getByRole("combobox", { name: "상담사", exact: true })
        .selectOption(h.fixture.assignedCounselorId);
      await page
        .getByRole("combobox", { name: "시험 규칙", exact: true })
        .selectOption(state.policyId);
      await h.fresh("assigned_counselor", "statement_UI_calculate");
      await page.getByRole("button", { name: "명세 계산", exact: true }).click();
      await expect(page.getByRole("region", { name: "명세 상세", exact: true })).toBeVisible();
      const rows = await h.handle
        .sql`SELECT id FROM private.settlement_statements WHERE counselor_id=${h.fixture.assignedCounselorId} AND period=(${period}||'-01')::date AND policy_id=${state.policyId} ORDER BY created_at DESC`;
      ensure(rows.length > 0, "ACTUAL_SNAPSHOT_SAVED");
      const old = state.statementId;
      state.statementId = rows[0].id;
      save();
      h.proof.statements.firstWrite.statement =
        old === state.statementId ? "UNCHANGED_SNAPSHOT_REQUERY" : "FRESH_UI_SNAPSHOT";
      const statement = await get();
      let verified = 0,
        reported = 0,
        test = 0,
        planned = 0,
        recordedRefunds = 0,
        completedRefunds = 0,
        pendingRefunds = 0,
        refundReviewCount = 0;
      ensure(
        statement.totals.refundEvidenceVersion === 1,
        "CURRENT_REFUND_EVIDENCE_CALCULATION_REQUIRED",
      );
      for (const r of statement.rows) {
        const [b] = await h.handle
          .sql`SELECT price,refund_amount,refunded_at,payment_status,paid_at,confirmation_basis,payment_environment,status FROM public.bookings WHERE id=${r.bookingId}`;
        const gross = Math.max(b.price, 0),
          recorded = b.refund_amount ?? 0;
        let completed = 0;
        if (b.payment_status === "refunded" && b.refunded_at)
          completed = Math.min(gross, Math.max(0, b.refund_amount ?? b.price));
        const pending = Math.max(0, recorded - completed);
        const held =
          pending > 0 || (b.payment_status === "refunded" && !b.refunded_at) || recorded < 0;
        const v =
          b.payment_environment === "live" &&
          b.confirmation_basis === "provider_verified" &&
          b.paid_at &&
          ["paid", "refunded"].includes(b.payment_status)
            ? gross
            : 0;
        const s = b.confirmation_basis === "self_report" && b.paid_at ? gross : 0;
        const t =
          b.payment_environment !== "live" &&
          ["provider_verified", "simulator_verified"].includes(b.confirmation_basis) &&
          b.paid_at &&
          ["paid", "refunded"].includes(b.payment_status)
            ? gross
            : 0;
        const expected =
          b.status === "completed" && !held
            ? Math.floor((Math.max(v - completed, 0) * 8750) / 10000)
            : 0;
        ensure(
          r.verifiedReceiptAmount === v &&
            r.reportedAmount === s &&
            r.testReceiptAmount === t &&
            r.refundEvidenceVersion === 1 &&
            r.refundAmount === recorded &&
            r.completedRefundAmount === completed &&
            r.pendingRefundAmount === pending &&
            r.refundReviewRequired === held &&
            (r.refundedAt ? new Date(r.refundedAt).getTime() : null) ===
              (b.refunded_at ? new Date(b.refunded_at).getTime() : null) &&
            r.plannedAmount === expected,
          "GROSS_RECEIPTS_AND_REFUND_COMPLETION_EVIDENCE_REQUIRED",
        );
        verified += v;
        reported += s;
        test += t;
        planned += expected;
        recordedRefunds += recorded;
        completedRefunds += completed;
        pendingRefunds += pending;
        refundReviewCount += held ? 1 : 0;
        const card = page.locator(
          `[data-testid="statement-booking-row"][data-booking-id="${r.bookingId}"]`,
        );
        for (const [field, amount] of Object.entries({
          verifiedReceiptAmount: v,
          completedRefundAmount: completed,
          pendingRefundAmount: pending,
          plannedAmount: expected,
        }))
          await expect(card.getByTestId("statement-row-" + field)).toHaveText(
            amount.toLocaleString("ko-KR") + "원",
          );
        await expect(card.getByTestId("statement-row-refund-review")).toHaveCount(held ? 1 : 0);
      }
      ensure(
        statement.totals.verifiedReceiptAmount === verified &&
          statement.totals.reportedAmount === reported &&
          statement.totals.testReceiptAmount === test &&
          statement.totals.refundAmount === recordedRefunds &&
          statement.totals.completedRefundAmount === completedRefunds &&
          statement.totals.pendingRefundAmount === pendingRefunds &&
          statement.totals.refundReviewCount === refundReviewCount &&
          statement.totals.plannedAmount === planned,
        "TOTALS_MATCH_LIVE_ROWS",
      );
      await expect(page.getByTestId("statement-total-plannedAmount")).toHaveText(
        planned.toLocaleString("ko-KR") + "원",
      );
      h.proof.statements.actualAmounts = {
        rowCount: statement.rows.length,
        verified,
        reported,
        test,
        planned,
        recordedRefunds,
        completedRefunds,
        pendingRefunds,
        refundReviewCount,
      };
      h.proof.statements.refundEvidence = {
        version: 1,
        refundCompletionMeaning:
          "recorded refunded payment status and timestamp, not an independent provider refund confirmation",
        pendingAmountObserved: pendingRefunds > 0,
        completedAmountObserved: completedRefunds > 0,
        missingActualCases: [
          ...(pendingRefunds ? [] : ["NO_PENDING_REFUND_AMOUNT_IN_EXISTING_SYNTHETIC_ROWS"]),
          ...(completedRefunds ? [] : ["NO_COMPLETED_REFUND_AMOUNT_IN_EXISTING_SYNTHETIC_ROWS"]),
        ],
      };
      h.proof.statements.nonzeroProviderVerifiedReceiptInActualDB =
        verified > 0 ? "OBSERVED_EXISTING_SYNTHETIC_ROWS" : "NOT_PRESENT_ZERO_CORRECTLY_PRESERVED";
    },
  );
  await step(
    "statement_same_snapshot_concurrent_retry_does_not_duplicate",
    "assigned_counselor",
    async () => {
      ensure(state.statementId, "STATEMENT_REQUIRED");
      const [old] = await h.handle.sql`SELECT count(*)::int n FROM private.settlement_statements`;
      const requestId = randomUUID(),
        args = {
          _counselor_id: h.fixture.assignedCounselorId,
          _period: period,
          _policy_id: state.policyId,
          _request_id: requestId,
        };
      const results = await Promise.all([
        rpc("assigned_counselor", "statement_calculate", args),
        rpc("assigned_counselor", "statement_calculate", args),
      ]);
      for (const result of results)
        ensure(
          ok(result, "SAME_REQUEST_RETRY").statement.id === state.statementId,
          "SNAPSHOT_REUSED",
        );
      const [next] = await h.handle.sql`SELECT count(*)::int n FROM private.settlement_statements`;
      ensure(next.n === old.n, "NO_DUPLICATE_SNAPSHOT");
      h.proof.statements.retryKind = "EXISTING_SNAPSHOT_TWO_CONCURRENT_IDENTICAL_REQUESTS";
    },
  );
  await step("statement_valid_auth_nonowners_and_customer_ops_denied", "customer_b", async () => {
    ensure(state.statementId, "STATEMENT_REQUIRED");
    for (const role of ["customer_a", "customer_b", "unrelated_counselor", "ops_viewer"]) {
      const result = await rpc(role, "statement_get", { _id: state.statementId });
      h.reject(result, "PRIVATE_STATEMENT_DENIED");
      ensure(
        /STATEMENT_FORBIDDEN/.test(result.data?.message ?? ""),
        "DOMAIN_STATEMENT_PERMISSION_REQUIRED",
      );
      const exported = await rpc(role, "statement_export", {
        _id: state.statementId,
        _request_id: randomUUID(),
      });
      h.reject(exported, "PRIVATE_EXPORT_DENIED");
      ensure(
        /STATEMENT_FORBIDDEN/.test(exported.data?.message ?? ""),
        "DOMAIN_EXPORT_PERMISSION_REQUIRED",
      );
    }
    const page = await visit("customer_b", "/settlements?period=" + period);
    await expect(page.getByText("명세를 확인할 권한이 없습니다.", { exact: true })).toBeVisible();
    await expect(page.getByTestId("statement-booking-row")).toHaveCount(0);
  });
  await step("statement_actual_admin_review_and_conflicting_revision", "admin", async () => {
    ensure(state.statementId, "STATEMENT_REQUIRED");
    const page = await openDetail("admin", true);
    const input = page.getByRole("textbox", { name: "검토 사유", exact: true });
    await input.fill("합성 예약과 수납 구분 검토");
    await page.getByRole("button", { name: "검토 완료", exact: true }).click();
    await expect(page.getByText("검토 상태를 저장했어요.", { exact: true })).toBeVisible();
    const before = await get("admin"),
      [count] = await h.handle
        .sql`SELECT count(*)::int n FROM private.statement_audit WHERE statement_id=${state.statementId}`;
    const results = await Promise.all(
      [1, 2].map((i) =>
        rpc("admin", "statement_review", {
          _id: state.statementId,
          _state: "needs_review",
          _revision: before.revision,
          _reason: "합성 경합 검토 " + i,
          _request_id: randomUUID(),
        }),
      ),
    );
    ensure(results.filter((r) => r.ok).length === 1, "ONE_REVIEW_WINS");
    const denied = results.find((r) => !r.ok);
    h.reject(denied, "STALE_REVIEW_REJECTED");
    ensure(/STATEMENT_CONFLICT/.test(denied.data?.message ?? ""), "EXPECTED_REVISION_CONFLICT");
    const after = await get("admin"),
      [next] = await h.handle
        .sql`SELECT count(*)::int n FROM private.statement_audit WHERE statement_id=${state.statementId}`;
    ensure(
      next.n === count.n + 1 && after.revision === before.revision + 1,
      "ONE_FRESH_REVIEW_AUDIT",
    );
    ok(
      await rpc("admin", "statement_review", {
        _id: state.statementId,
        _state: "reviewed",
        _revision: after.revision,
        _reason: "합성 명세 재검토 완료",
        _request_id: randomUUID(),
      }),
      "REVIEW_FINAL",
    );
    h.proof.statements.freshReviewRace = { winners: 1, conflicts: 1, newAudit: 1 };
  });
  await step(
    "statement_counselor_exports_download_and_relogin_persists",
    "assigned_counselor",
    async () => {
      const page = await openDetail("assigned_counselor");
      const downloadWait = page.waitForEvent("download");
      await page.getByRole("button", { name: "CSV 저장", exact: true }).click();
      const download = await downloadWait;
      ensure(
        download.suggestedFilename().startsWith("statement-" + period),
        "CSV_DOWNLOAD_FILENAME",
      );
      const downloaded = await download.path();
      ensure(downloaded, "ACTUAL_DOWNLOAD_REQUIRED");
      const bytes = fs.readFileSync(downloaded),
        csv = bytes.toString("utf8");
      ensure(
        csv.includes("시험 명세 · 송금 없음") &&
          csv.includes("고객 입금보고") &&
          csv.includes("검증된 총수납") &&
          csv.includes("환불 처리완료") &&
          csv.includes("환불 미완료") &&
          csv.includes("환불 시각 기록") &&
          csv.includes("환불 검토"),
        "CSV_ACCOUNTING_COLUMNS",
      );
      h.proof.statements.download = {
        bytes: bytes.length,
        sha256: digest(bytes),
        actualBrowserDownload: true,
      };
      await h.login("assigned_counselor");
      await openDetail("assigned_counselor");
      ensure((await get()).state === "reviewed", "RELOGIN_PRESERVES_REVIEW");
    },
  );
  await step(
    "statement_month_navigation_preserves_or_discards_review_draft_explicitly",
    "admin",
    async () => {
      const page = await openDetail("admin", true);
      const input = page.getByRole("textbox", { name: "검토 사유", exact: true });
      const draft = "저장 전 합성 검토 메모 보존";
      await input.fill(draft);
      page.once("dialog", (dialog) => dialog.dismiss());
      await page.getByRole("button", { name: "다음 달", exact: true }).click();
      await expect(input).toHaveValue(draft);
      await expect(page).toHaveURL(new RegExp("period=" + period));
      page.once("dialog", (dialog) => dialog.accept());
      await page.getByRole("button", { name: "다음 달", exact: true }).click();
      await expect(page).not.toHaveURL(new RegExp("period=" + period));
      await expect(page.getByTestId("statement-booking-row")).toHaveCount(0);
      await openDetail("admin", true);
      await expect(page.getByRole("textbox", { name: "검토 사유", exact: true })).toHaveValue("");
      await page.getByText("시험 규칙 등록", { exact: true }).click();
      await page.setViewportSize({ width: 390, height: 844 });
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "200%";
      });
      await expectLayout(page);
      await expect(page.getByRole("spinbutton", { name: /공제율/ })).toBeVisible();
      await h.screenshot("admin", "statement-admin-390-font200");
    },
  );
  await step(
    "statement_actual_account_switch_masks_previous_private_report",
    "assigned_counselor",
    async () => {
      const session = h.sessions.get("assigned_counselor"),
        page = await openDetail("assigned_counselor");
      await h.fresh("customer_b", "statement_account_switch");
      const tokens = await h.sessions.get("customer_b").page.evaluate(async () => {
        const { supabase } = await import("/src/integrations/supabase/client.ts");
        const { data } = await supabase.auth.getSession();
        return data.session
          ? { access_token: data.session.access_token, refresh_token: data.session.refresh_token }
          : null;
      });
      ensure(tokens, "EXISTING_AUTH_SESSION_REQUIRED");
      try {
        const switched = await page.evaluate(async (value) => {
          const { supabase } = await import("/src/integrations/supabase/client.ts");
          const result = await supabase.auth.setSession(value);
          return result.error ? null : (await supabase.auth.getUser()).data.user?.id;
        }, tokens);
        ensure(switched === h.actorId("customer_b"), "REAL_ACCOUNT_SWITCH_REQUIRED");
        await expect(page.getByTestId("statement-booking-row")).toHaveCount(0);
        await expect(page.getByTestId("statement-row")).toHaveCount(0);
        await expect(
          page.getByText("명세를 확인할 권한이 없습니다.", { exact: true }),
        ).toBeVisible();
      } finally {
        await h.login("assigned_counselor", session);
      }
    },
  );
  await step(
    "statement_viewport_layout_and_original_booking_data_preserved",
    "assigned_counselor",
    async () => {
      const page = await openDetail("assigned_counselor");
      for (const width of [360, 390, 768, 1365]) {
        await page.setViewportSize({ width, height: 900 });
        await expectLayout(page);
        await h.screenshot("assigned_counselor", "statements-" + width);
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "200%";
      });
      await expectLayout(page);
      await h.screenshot("assigned_counselor", "statements-390-font200");
      const after = await h.handle.sql`SELECT to_jsonb(b) data FROM public.bookings b ORDER BY id`;
      ensure(digest(after) === sourceHash, "BOOKING_PAYMENT_AND_ACCOUNT_ROWS_UNCHANGED");
    },
  );
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  let h;
  try {
    h = await createHarness({
      configPath: process.argv[process.argv.indexOf("--config") + 1],
      label: "statements",
      minimumSql: 141,
    });
    await h.ready();
    await runSettlementStatements(h);
  } catch (error) {
    if (h)
      await h.step("statements_unexpected", "admin", async () => {
        throw error;
      });
    else {
      console.log(
        JSON.stringify({
          status: "FAIL",
          code: error.safeCode ?? error.code ?? "PREFLIGHT_FAILED",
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
