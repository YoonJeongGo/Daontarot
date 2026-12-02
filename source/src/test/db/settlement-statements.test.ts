// In-memory SQL fixtures; synthetic payment attributes here are not provider evidence.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, functionSql, IDS, migrationSql, seedBooking } from "./booking-db";
import type { StatementResult, StatementDashboard } from "@/lib/settlement-statements";
let db: PGlite;
let originalFunctionContract: unknown;
const functionContract = () =>
  db.query(`SELECT p.oid,p.proname,p.proowner,p.proacl,p.prosecdef,p.proconfig,
 CASE WHEN p.proname='statement_calculate' THEN NULL ELSE pg_get_functiondef(p.oid) END definition
 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname IN('public','private') AND p.prokind='f' ORDER BY p.oid`);
const q = (s: string) => "'" + s.replaceAll("'", "''") + "'";
const id = () => q(randomUUID());
async function rpc<T>(actor: string | null, name: string, args: string): Promise<T> {
  return ((await asUser(db, actor, `SELECT public.${name}(${args}) value`)).rows[0] as { value: T })
    .value;
}
const policy = (actor = IDS.admin, request = id(), bps = 1250) =>
  rpc<{ policyId: string }>(
    actor,
    "statement_policy_create",
    `'합성 규칙',${bps},'합성 시험 계산 규칙',${request}`,
  );
const calculate = (pid: string, actor = IDS.tarotist, request = id(), counselor = IDS.tarotistId) =>
  rpc<StatementResult>(
    actor,
    "statement_calculate",
    `${q(counselor)},'2099-01',${q(pid)},${request}`,
  );
const get = (sid: string, actor = IDS.tarotist) =>
  rpc<StatementResult>(actor, "statement_get", q(sid));
beforeAll(async () => {
  db = await createBookingDb();
  for (const file of [
    "20261026010000_payment_sandbox.sql",
    "20261027030000_reference_support.sql",
    "20261027040000_reference_support_guards.sql",
    "20261029090000_reference_settlement_statements.sql",
  ])
    await db.exec(migrationSql(file));
  originalFunctionContract = (await functionContract()).rows;
  await db.exec(migrationSql("20261029110000_statement_refund_evidence.sql"));
}, 60000);
beforeEach(async () => {
  await db.exec(
    "TRUNCATE private.statement_policies,private.settlement_statements,private.statement_audit,private.support_requests,public.bookings,private.statement_test_users CASCADE; UPDATE private.statement_settings SET enabled=true",
  );
  await db.query("UPDATE public.tarotists SET user_id=$1 WHERE id=$2", [
    IDS.tarotist,
    IDS.tarotistId,
  ]);
  for (const actor of [
    IDS.customerA,
    IDS.customerB,
    IDS.tarotist,
    IDS.unrelatedTarotist,
    IDS.admin,
    IDS.ops,
  ])
    await db.query("INSERT INTO private.statement_test_users(user_id) VALUES($1)", [actor]);
});
afterAll(async () => {
  await db?.close();
});
async function paymentFixture(overrides: Record<string, unknown> = {}) {
  // This transaction creates payment attribute test substitutes only in PGlite.
  await db.exec(
    "BEGIN; INSERT INTO private.payment_sandbox_write_context(backend,transaction_id) VALUES(pg_backend_pid(),txid_current())",
  );
  try {
    const { payment_environment: environment, payment_route: route, ...initial } = overrides;
    const booking = await seedBooking(db, {
      id: randomUUID(),
      price: 30000,
      party_size: 1,
      status: "completed",
      payment_status: "paid",
      paid_at: new Date().toISOString(),
      confirmation_basis: "provider_verified",
      ...initial,
    });
    if (environment === "provider_test") {
      const orderId = "tst_" + randomUUID();
      await db.query(
        "INSERT INTO public.payment_sandbox_orders(order_id,booking_id,user_id,environment,provider,expected_amount,merchant_id) VALUES($1,$2,$3,'provider_test','toss',30000,'synthetic-fixture-only')",
        [orderId, booking, IDS.customerA],
      );
      await db.query(
        "UPDATE public.bookings SET payment_environment=$1,payment_route=$2,payment_order_id=$3 WHERE id=$4",
        [environment, route, orderId, booking],
      );
    }
    await db.exec(
      "DELETE FROM private.payment_sandbox_write_context WHERE backend=pg_backend_pid() AND transaction_id=txid_current(); COMMIT",
    );
    return booking;
  } catch (error) {
    await db.exec("ROLLBACK");
    throw error;
  }
}
describe("test statement accounting and participant authorization", () => {
  it("changes only the calculation body and preserves every function identity, grant and security setting", async () => {
    expect((await functionContract()).rows).toEqual(originalFunctionContract);
  });
  it("requires explicit test enablement and blocks customer, ops, anonymous and direct writes", async () => {
    for (const actor of [IDS.customerA, IDS.customerB, IDS.ops])
      await expect(rpc(actor, "statement_dashboard", "'2099-01'")).rejects.toThrow(/FORBIDDEN/);
    await expect(rpc(null, "statement_dashboard", "'2099-01'")).rejects.toThrow(
      /permission denied/,
    );
    for (const actor of [IDS.tarotist, IDS.customerA, IDS.ops])
      await expect(policy(actor)).rejects.toThrow(/FORBIDDEN/);
    for (const table of [
      "statement_settings",
      "statement_test_users",
      "statement_policies",
      "settlement_statements",
      "statement_audit",
    ])
      await expect(asUser(db, IDS.admin, `DELETE FROM private.${table}`)).rejects.toThrow(
        /permission denied/,
      );
    await db.exec("UPDATE private.statement_settings SET enabled=false");
    await expect(policy()).rejects.toThrow(/DISABLED/);
  });
  it("stores immutable policy versions and makes identical request retries one write", async () => {
    const request = id(),
      a = await policy(IDS.admin, request),
      b = await policy(IDS.admin, request),
      c = await policy();
    expect(a.policyId).toBe(b.policyId);
    expect(c.policyId).not.toBe(a.policyId);
    await expect(policy(IDS.admin, request, 1300)).rejects.toThrow(/REQUEST_CONFLICT/);
    const rows = await db.query(
      "SELECT count(*)::int n,count(DISTINCT version)::int versions FROM private.statement_policies",
    );
    expect(rows.rows[0]).toEqual({ n: 2, versions: 2 });
  });
  it("separates self report, verified receipt and test money and computes only completed verified live funds", async () => {
    await paymentFixture({
      confirmation_basis: "self_report",
      booking_time: "09:00",
      party_size: 2,
      price: 60000,
    });
    const live = await paymentFixture({ booking_time: "10:00", refund_amount: 5000 });
    await paymentFixture({
      booking_time: "11:00",
      payment_environment: "provider_test",
      payment_route: "toss",
    });
    await paymentFixture({ booking_time: "12:00", status: "confirmed" });
    const p = await policy();
    const r = (await calculate(p.policyId)).statement;
    expect(r.totals).toMatchObject({
      bookings: 4,
      bookingAmount: 150000,
      reportedAmount: 60000,
      verifiedReceiptAmount: 60000,
      testReceiptAmount: 30000,
      refundAmount: 5000,
      completedRefundAmount: 0,
      pendingRefundAmount: 5000,
      refundReviewCount: 1,
      refundEvidenceVersion: 1,
      plannedAmount: 0,
    });
    expect(r.rows.find((x) => x.bookingId === live)).toMatchObject({
      plannedAmount: 0,
      verifiedReceiptAmount: 30000,
      completedRefundAmount: 0,
      pendingRefundAmount: 5000,
      refundedAt: null,
      refundReviewRequired: true,
    });
    expect(r.rows.filter((x) => x.bookingId !== live).every((x) => x.plannedAmount === 0)).toBe(
      true,
    );
  });
  it("does not turn the normal cancellation policy estimate into completed refund evidence", async () => {
    const booking = await paymentFixture({ status: "confirmed" });
    await rpc(IDS.customerA, "cancel_booking", q(booking));
    const [source] = (
      await db.query(
        "SELECT status,payment_status,refund_amount,refunded_at FROM public.bookings WHERE id=$1",
        [booking],
      )
    ).rows;
    expect(source).toMatchObject({
      status: "cancelled",
      payment_status: "paid",
      refund_amount: 30000,
      refunded_at: null,
    });
    const p = await policy(),
      result = (await calculate(p.policyId)).statement;
    expect(result.rows[0]).toMatchObject({
      verifiedReceiptAmount: 30000,
      refundAmount: 30000,
      completedRefundAmount: 0,
      pendingRefundAmount: 30000,
      refundReviewRequired: true,
      plannedAmount: 0,
    });
    expect(
      (
        await db.query(
          "SELECT status,payment_status,refund_amount,refunded_at FROM public.bookings WHERE id=$1",
          [booking],
        )
      ).rows[0],
    ).toEqual(source);
  });
  it.each([
    { amount: 5000, completed: 5000, pending: 0, planned: 21875, held: false },
    { amount: null, completed: 30000, pending: 0, planned: 0, held: false },
    { amount: 50000, completed: 30000, pending: 20000, planned: 0, held: true },
    { amount: -1, completed: 0, pending: 0, planned: 0, held: true },
  ])(
    "uses recorded completion separately from gross receipts for refund $amount",
    async ({ amount, completed, pending, planned, held }) => {
      await paymentFixture({ payment_status: "refunded", refund_amount: amount });
      const p = await policy(),
        result = (await calculate(p.policyId)).statement;
      expect(result.rows[0]).toMatchObject({
        verifiedReceiptAmount: 30000,
        refundAmount: amount ?? 0,
        completedRefundAmount: completed,
        pendingRefundAmount: pending,
        plannedAmount: planned,
        refundReviewRequired: held,
      });
      expect(result.rows[0].refundedAt).toBeTruthy();
    },
  );
  it.each([5000, null])(
    "holds a legacy refunded status without timestamp even when its recorded amount is %s",
    async (amount) => {
      const booking = await paymentFixture({ payment_status: "refunded", refund_amount: amount });
      // Deliberately inconsistent historical record in this in-memory fixture only.
      // Normal live writes stamp refunded_at; no native DB or payment guard is changed.
      await db.exec("ALTER TABLE public.bookings DISABLE TRIGGER sync_booking_payment_status_trg");
      try {
        await db.query("UPDATE public.bookings SET refunded_at=NULL WHERE id=$1", [booking]);
      } finally {
        await db.exec("ALTER TABLE public.bookings ENABLE TRIGGER sync_booking_payment_status_trg");
      }
      const p = await policy(),
        result = (await calculate(p.policyId)).statement;
      expect(result.rows[0]).toMatchObject({
        verifiedReceiptAmount: 30000,
        refundAmount: amount ?? 0,
        completedRefundAmount: 0,
        pendingRefundAmount: amount ?? 0,
        refundedAt: null,
        refundReviewRequired: true,
        plannedAmount: 0,
      });
    },
  );
  it("keeps customer reports and test gross receipts separate after completed refunds", async () => {
    await paymentFixture({
      booking_time: "09:00",
      confirmation_basis: "self_report",
      payment_status: "refunded",
      refund_amount: 5000,
    });
    await paymentFixture({
      booking_time: "10:00",
      payment_environment: "provider_test",
      payment_route: "toss",
      payment_status: "refunded",
      refund_amount: 10000,
    });
    const p = await policy(),
      result = (await calculate(p.policyId)).statement;
    expect(result.totals).toMatchObject({
      reportedAmount: 30000,
      testReceiptAmount: 30000,
      verifiedReceiptAmount: 0,
      completedRefundAmount: 15000,
      pendingRefundAmount: 0,
      plannedAmount: 0,
    });
  });
  it("full refund and unverified legacy paid rows never create planned funds", async () => {
    await paymentFixture({
      booking_time: "09:00",
      payment_status: "refunded",
      refund_amount: null,
    });
    await paymentFixture({ booking_time: "10:00", confirmation_basis: "unverified_legacy" });
    const p = await policy();
    expect((await calculate(p.policyId)).statement.totals.plannedAmount).toBe(0);
  });
  it("unchanged recalculation and retry reuse the same immutable snapshot and preserve old snapshots", async () => {
    const b = await paymentFixture();
    const p = await policy(),
      request = id();
    const a = await calculate(p.policyId, IDS.tarotist, request),
      retry = await calculate(p.policyId, IDS.tarotist, request),
      again = await calculate(p.policyId);
    expect(retry.statement.id).toBe(a.statement.id);
    expect(retry.replayed).toBe(true);
    expect(again.statement.id).toBe(a.statement.id);
    expect(again.reused).toBe(true);
    await db.query("UPDATE public.bookings SET memo='합성 변경' WHERE id=$1", [b]);
    const changed = await calculate(p.policyId);
    expect(changed.statement.id).not.toBe(a.statement.id);
    expect((await get(a.statement.id)).statement.sourceHash).toBe(a.statement.sourceHash);
    const count = (
      await db.query(
        "SELECT count(*)::int n FROM private.statement_audit WHERE action='calculated'",
      )
    ).rows[0];
    expect(count).toEqual({ n: 2 });
  });
  it("preserves historical snapshots and replay IDs while a fresh calculation uses refund evidence", async () => {
    await paymentFixture({ refund_amount: 5000 });
    const before = (await db.query("SELECT to_jsonb(b) body FROM public.bookings b ORDER BY id"))
      .rows;
    const p = await policy(),
      request = id();
    const oldDefinition = functionSql(
      "20261029090000_reference_settlement_statements.sql",
      "public.statement_calculate",
    ).replace("CREATE FUNCTION", "CREATE OR REPLACE FUNCTION");
    let old: StatementResult;
    await db.exec(oldDefinition);
    try {
      old = await calculate(p.policyId, IDS.tarotist, request);
    } finally {
      await db.exec(migrationSql("20261029110000_statement_refund_evidence.sql"));
    }
    expect(old.statement.totals.refundEvidenceVersion).toBeUndefined();
    expect(old.statement.totals.verifiedReceiptAmount).toBe(25000);
    const current = await calculate(p.policyId),
      replay = await calculate(p.policyId, IDS.tarotist, request);
    expect(current.statement.id).not.toBe(old.statement.id);
    expect(current.statement.totals).toMatchObject({
      refundEvidenceVersion: 1,
      verifiedReceiptAmount: 30000,
      pendingRefundAmount: 5000,
      plannedAmount: 0,
    });
    expect(replay.statement).toEqual(old.statement);
    expect((await get(old.statement.id)).statement).toEqual(old.statement);
    expect(
      (await db.query("SELECT to_jsonb(b) body FROM public.bookings b ORDER BY id")).rows,
    ).toEqual(before);
    expect((await functionContract()).rows).toEqual(originalFunctionContract);
  });
  it("limits every snapshot, export, recalculation and cached retry to current counselor ownership", async () => {
    const p = await policy(),
      request = id(),
      a = await calculate(p.policyId, IDS.tarotist, request);
    for (const actor of [IDS.customerA, IDS.customerB, IDS.unrelatedTarotist, IDS.ops]) {
      await expect(get(a.statement.id, actor)).rejects.toThrow(/FORBIDDEN/);
      await expect(rpc(actor, "statement_export", `${q(a.statement.id)},${id()}`)).rejects.toThrow(
        /FORBIDDEN/,
      );
    }
    await db.query("UPDATE public.tarotists SET user_id=$1 WHERE id=$2", [
      IDS.unrelatedTarotist,
      IDS.tarotistId,
    ]);
    await expect(get(a.statement.id)).rejects.toThrow(/FORBIDDEN/);
    await expect(calculate(p.policyId, IDS.tarotist, request)).rejects.toThrow(/FORBIDDEN/);
    expect((await get(a.statement.id, IDS.unrelatedTarotist)).statement.id).toBe(a.statement.id);
  });
  it("uses revision for administrator review and rejects payout states without writing payments", async () => {
    const p = await policy(),
      a = await calculate(p.policyId),
      request = id(),
      args = `${q(a.statement.id)},'reviewed',1,'합성 명세 검토 완료',${request}`;
    await expect(rpc(IDS.tarotist, "statement_review", args)).rejects.toThrow(/FORBIDDEN/);
    const reviewed = await rpc<StatementResult>(IDS.admin, "statement_review", args);
    expect(reviewed.statement).toMatchObject({ state: "reviewed", revision: 2 });
    expect(
      (await rpc<StatementResult>(IDS.admin, "statement_review", args)).statement.revision,
    ).toBe(2);
    await expect(
      rpc(
        IDS.admin,
        "statement_review",
        `${q(a.statement.id)},'needs_review',1,'합성 변경 충돌 검사',${id()}`,
      ),
    ).rejects.toThrow(/CONFLICT/);
    await expect(
      rpc(
        IDS.admin,
        "statement_review",
        `${q(a.statement.id)},'paid',2,'지급 완료 상태 차단',${id()}`,
      ),
    ).rejects.toThrow(/INVALID/);
    expect((await db.query("SELECT count(*)::int n FROM public.bookings")).rows[0]).toEqual({
      n: 0,
    });
  });
  it("records exports once and keeps counselor monthly lists isolated", async () => {
    const p = await policy(),
      a = await calculate(p.policyId),
      request = id(),
      args = `${q(a.statement.id)},${request}`;
    await rpc(IDS.tarotist, "statement_export", args);
    await rpc(IDS.tarotist, "statement_export", args);
    expect(
      (await get(a.statement.id)).statement.history.filter((x) => x.action === "exported"),
    ).toHaveLength(1);
    const other = await rpc<StatementDashboard>(
      IDS.unrelatedTarotist,
      "statement_dashboard",
      "'2099-01'",
    );
    expect(other.statements).toHaveLength(0);
    expect(other.counselors.map((x) => x.id)).not.toContain(IDS.tarotistId);
    const next = await rpc<StatementDashboard>(IDS.tarotist, "statement_dashboard", "'2099-02'");
    expect(next.statements).toHaveLength(0);
  });
});
