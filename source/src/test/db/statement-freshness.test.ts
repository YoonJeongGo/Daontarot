// In-memory synthetic arithmetic fixtures only. Never payment-provider or bank evidence.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, functionSql, IDS, migrationSql, seedBooking } from "./booking-db";
import {
  statementCsv,
  statementMonthlyCsv,
  type StatementResult,
  type Statement,
  type StatementMonthly,
} from "@/lib/settlement-statements";
let db: PGlite;
const q = (s: string) => "'" + s.replaceAll("'", "''") + "'";
const req = () => q(randomUUID());
async function rpc<T>(actor: string | null, name: string, args: string): Promise<T> {
  return ((await asUser(db, actor, `SELECT public.${name}(${args}) value`)).rows[0] as { value: T })
    .value;
}
const policy = (bps = 1250) =>
  rpc<{ policyId: string }>(
    IDS.admin,
    "statement_policy_create",
    `'명시 합성 계산',${bps},'입금 증거가 아닌 산술 시험',${req()}`,
  );
const calculate = (pid: string, period = "2099-01") =>
  rpc<StatementResult>(
    IDS.tarotist,
    "statement_calculate",
    `${q(IDS.tarotistId)},${q(period)},${q(pid)},${req()}`,
  );
const get = (id: string, actor = IDS.tarotist) =>
  rpc<StatementResult>(actor, "statement_get", q(id));
const monthly = (pid: string, actor = IDS.tarotist, from = "2099-01", to = "2099-02") =>
  rpc<StatementMonthly>(
    actor,
    "statement_monthly",
    `${q(IDS.tarotistId)},${q(pid)},${q(from)},${q(to)}`,
  );
const reviewArgs = (s: Statement, state = "reviewed", request = req()) =>
  `${q(s.id)},${q(state)},${s.revision},'합성 검토 원자료 확인',${request},${q(s.sourceHash)},${s.calculationVersion},${s.policySnapshotVersion ?? "NULL"}`;
beforeAll(async () => {
  db = await createBookingDb();
  for (const file of [
    "20261026010000_payment_sandbox.sql",
    "20261027030000_reference_support.sql",
    "20261027040000_reference_support_guards.sql",
    "20261029090000_reference_settlement_statements.sql",
    "20261029110000_statement_refund_evidence.sql",
    "20261029140000_reference_statement_review_freshness.sql",
  ])
    await db.exec(migrationSql(file));
  // Isolate the cash schema. The full consultation, reporting and refund RPCs run in cash-review.test.
  const cash = migrationSql("20261230010000_cash_review.sql");
  await db.exec(
    cash.slice(
      cash.indexOf("ALTER TABLE public.bookings"),
      cash.indexOf("CREATE TABLE private.cash_claims"),
    ),
  );
  await db.exec(migrationSql("20261230040000_verified_statement.sql"));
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
describe("monthly statement source freshness and review boundaries", () => {
  it("uses exactly one latest monthly snapshot for one counselor and policy; missing is not zero", async () => {
    const b = await paymentFixture();
    const p = await policy();
    const a = (await calculate(p.policyId)).statement;
    await db.query("UPDATE public.bookings SET memo='별도 합성 변경' WHERE id=$1", [b]);
    const b2 = (await calculate(p.policyId)).statement;
    await calculate((await policy(2000)).policyId);
    const months = await monthly(p.policyId);
    expect(months.months).toHaveLength(2);
    expect(months.months[0].statement?.id).toBe(b2.id);
    expect(months.months[0].statement?.totals.bookingAmount).toBe(30000);
    expect(months.months[1]).toEqual({ period: "2099-02", statement: null });
    expect((await get(a.id)).statement).toMatchObject({
      sourceHash: a.sourceHash,
      rows: a.rows,
      freshness: { current: false, reasons: ["source_changed"] },
    });
    const csv = statementMonthlyCsv(months);
    expect(csv).toContain(b2.id);
    expect(csv).not.toContain(a.id);
    expect(csv).toContain("명세 없음");
  });
  it("keeps positive, partial/full/planned refund, zero, reports, tests and rounding separate across detail/month/CSV", async () => {
    await db.query("UPDATE public.tarotists SET price_30min=10001 WHERE id=$1", [IDS.tarotistId]);
    await paymentFixture({ price: 10001, booking_time: "14:00" });
    await db.query("UPDATE public.tarotists SET price_30min=30000 WHERE id=$1", [IDS.tarotistId]);
    await paymentFixture({
      booking_time: "09:00",
      payment_status: "refunded",
      refund_amount: 5000,
    });
    await paymentFixture({
      booking_time: "10:00",
      payment_status: "refunded",
      refund_amount: null,
    });
    await paymentFixture({ booking_time: "11:00", refund_amount: 5000 });
    await paymentFixture({ booking_time: "12:00", confirmation_basis: "self_report" });
    await paymentFixture({
      booking_time: "13:00",
      payment_environment: "provider_test",
      payment_route: "toss",
    });
    const p = await policy(3333),
      s = (await calculate(p.policyId)).statement;
    expect(s.totals).toMatchObject({
      bookingAmount: 160001,
      reportedAmount: 30000,
      verifiedReceiptAmount: 100001,
      testReceiptAmount: 30000,
      completedRefundAmount: 35000,
      pendingRefundAmount: 5000,
      plannedAmount: 23334,
      refundReviewCount: 1,
    });
    expect(s.rows.find((r) => r.bookingAmount === 10001)?.plannedAmount).toBe(6667);
    expect(s.rows.find((r) => r.pendingRefundAmount === 5000)?.plannedAmount).toBe(0);
    const m = await monthly(p.policyId);
    expect(m.months[0].statement?.totals).toEqual(s.totals);
    expect(statementMonthlyCsv(m)).toContain('"23334"');
    expect(statementCsv(s)).toContain('"6667"');
    const empty = (await calculate(p.policyId, "2099-02")).statement;
    expect(empty.totals.plannedAmount).toBe(0);
    expect(empty.rows).toEqual([]);
  });
  it("only counts matched live transfer receipts and never pays out an unresolved or cancelled booking", async () => {
    const bank = async (time: string, amount: number | null, changes = {}) => {
      const id = await paymentFixture({
        booking_time: time,
        confirmation_basis: "bank_verified",
        ...changes,
      });
      if (amount !== null) {
        await db.query(
          `INSERT INTO private.cash_evidence(booking,kind,action,bank_ref,amount,actor)
           VALUES($1,'receipt','verify',$2,$3,$4)`,
          [id, "SYNTH-" + time.replace(":", ""), amount, IDS.admin],
        );
      }
      return id;
    };
    const completed = await bank("09:00", 30000);
    await bank("10:00", 30000, { status: "confirmed" });
    await bank("11:00", 30000, { status: "cancelled", refund_amount: 30000 });
    await bank("12:00", 30000, {
      status: "cancelled",
      payment_status: "refunded",
      refund_amount: 30000,
    });
    await bank("13:00", null);
    await bank("14:00", 29999);
    await paymentFixture({ booking_time: "15:00", confirmation_basis: "self_report" });
    const p = await policy();
    const s = (await calculate(p.policyId)).statement;
    expect(s.totals).toMatchObject({
      reportedAmount: 30000,
      verifiedReceiptAmount: 120000,
      testReceiptAmount: 0,
      pendingRefundAmount: 30000,
      completedRefundAmount: 30000,
      refundReviewCount: 1,
      plannedAmount: 26250,
    });
    expect(s.rows.filter((r) => r.plannedAmount > 0).map((r) => r.bookingId)).toEqual([completed]);
    expect((await monthly(p.policyId)).months[0].statement?.totals).toEqual(s.totals);
    expect(statementCsv(s)).toContain('"26250"');
    expect(JSON.stringify(s)).not.toContain("SYNTH-");
  });
  it("rejects a stale source approval in both new and legacy entry points while retaining its history", async () => {
    const booking = await paymentFixture();
    const p = await policy(),
      s = (await calculate(p.policyId)).statement;
    const reviewed = await rpc<StatementResult>(
      IDS.admin,
      "statement_review_current",
      reviewArgs(s),
    );
    await db.query("UPDATE public.bookings SET memo='원자료 변경 시험' WHERE id=$1", [booking]);
    await expect(
      rpc(IDS.admin, "statement_review_current", reviewArgs(reviewed.statement)),
    ).rejects.toThrow("STATEMENT_STALE");
    await expect(
      rpc(IDS.admin, "statement_review", `${q(s.id)},'reviewed',2,'이전 호출 경계 확인',${req()}`),
    ).rejects.toThrow("STATEMENT_STALE");
    const current = (await get(s.id)).statement;
    expect(current.state).toBe("reviewed");
    expect(current.freshness?.current).toBe(false);
    expect(current.history.filter((a) => a.action === "reviewed")).toHaveLength(1);
    const marked = await rpc<StatementResult>(
      IDS.admin,
      "statement_review_current",
      reviewArgs(current, "needs_review"),
    );
    expect(marked.statement.state).toBe("needs_review");
    const fresh = (await calculate(p.policyId)).statement;
    expect(fresh.id).not.toBe(s.id);
    expect(fresh.state).toBe("unreviewed");
    expect(fresh.freshness?.current).toBe(true);
  });
  it("uses CAS for two old-screen reviews and preserves one original request replay", async () => {
    const s = (await calculate((await policy()).policyId)).statement;
    const args = reviewArgs(s);
    const first = await rpc<StatementResult>(IDS.admin, "statement_review_current", args);
    await expect(
      rpc(IDS.admin, "statement_review_current", reviewArgs(s, "needs_review")),
    ).rejects.toThrow("STATEMENT_CONFLICT");
    const retry = await rpc<StatementResult>(IDS.admin, "statement_review_current", args);
    expect(retry.replayed).toBe(true);
    expect(retry.statement.revision).toBe(first.statement.revision);
    await expect(
      rpc(
        IDS.admin,
        "statement_review_current",
        reviewArgs({ ...first.statement, sourceHash: "0".repeat(64) }),
      ),
    ).rejects.toThrow("STATEMENT_CONFLICT");
    await expect(
      rpc(
        IDS.admin,
        "statement_review_current",
        reviewArgs({ ...first.statement, policySnapshotVersion: 999 }),
      ),
    ).rejects.toThrow("STATEMENT_CONFLICT");
    expect(first.statement.history.filter((a) => a.action === "reviewed")).toHaveLength(1);
  });
  it("preserves pre-144 snapshots and cached requests but blocks their old calculation approval", async () => {
    const p = await policy();
    const request = req();
    let legacy: StatementResult;
    await db.exec(
      functionSql("20261029110000_statement_refund_evidence.sql", "public.statement_calculate"),
    );
    try {
      legacy = await rpc<StatementResult>(
        IDS.tarotist,
        "statement_calculate",
        `${q(IDS.tarotistId)},'2099-01',${q(p.policyId)},${request}`,
      );
    } finally {
      await db.exec(
        functionSql(
          "20261029140000_reference_statement_review_freshness.sql",
          "public.statement_calculate",
        ),
      );
    }
    const old = legacy!.statement;
    expect(old.calculationVersion).toBe(1);
    expect(old.freshness?.current).toBe(false);
    await expect(rpc(IDS.admin, "statement_review_current", reviewArgs(old))).rejects.toThrow(
      "STATEMENT_STALE",
    );
    const replay = await rpc<StatementResult>(
      IDS.tarotist,
      "statement_calculate",
      `${q(IDS.tarotistId)},'2099-01',${q(p.policyId)},${request}`,
    );
    expect(replay.statement).toEqual(old);
    expect((await calculate(p.policyId)).statement.id).not.toBe(old.id);
  });
  it("checks permissions, 24-month bounds, owner relink and no direct grant to source helpers", async () => {
    const p = await policy(),
      s = (await calculate(p.policyId)).statement;
    for (const actor of [IDS.customerA, IDS.customerB, IDS.unrelatedTarotist, IDS.ops])
      await expect(monthly(p.policyId, actor)).rejects.toThrow("FORBIDDEN");
    await expect(
      rpc(null, "statement_monthly", `${q(IDS.tarotistId)},${q(p.policyId)},'2099-01','2099-02'`),
    ).rejects.toThrow("permission denied");
    await expect(monthly(p.policyId, IDS.tarotist, "2099-01", "2098-12")).rejects.toThrow(
      "INVALID",
    );
    await expect(monthly(p.policyId, IDS.tarotist, "2097-01", "2099-01")).rejects.toThrow(
      "INVALID",
    );
    for (const actor of [IDS.admin, IDS.tarotist])
      await expect(
        asUser(
          db,
          actor,
          `SELECT private.statement_source('${IDS.tarotistId}','2099-01-01','${p.policyId}')`,
        ),
      ).rejects.toThrow("permission denied");
    await db.query("UPDATE public.tarotists SET user_id=$1 WHERE id=$2", [
      IDS.unrelatedTarotist,
      IDS.tarotistId,
    ]);
    await expect(get(s.id)).rejects.toThrow("FORBIDDEN");
    expect((await get(s.id, IDS.unrelatedTarotist)).statement.id).toBe(s.id);
  });
  it("installs statement-level source locks before row writes and only gates them on test enablement", async () => {
    const r = await db.query<{ relname: string; type: number }>(
      `SELECT c.relname,t.tgtype::int type FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid WHERE t.tgname IN('statement_source_bookings','statement_source_profiles','statement_source_counselors') ORDER BY c.relname`,
    );
    expect(r.rows).toHaveLength(3);
    expect(
      r.rows.every((r) => ((r.type as number) & 1) === 0 && ((r.type as number) & 2) === 2),
    ).toBe(true);
  });
});
