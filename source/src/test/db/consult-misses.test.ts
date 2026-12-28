// @vitest-environment node
import { randomUUID } from "node:crypto";
import { beforeAll, afterAll, beforeEach, it, expect } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";

const { customerA: A, customerB: B, tarotist: T, tarotistId: C, admin: D, ops: O } = IDS;
let db: PGlite;
const lease = randomUUID();
const reason = "실제 수취 내역 확인";
async function run(user: string, query: string) {
  const result = await asUser(db, user, "SELECT " + query + " AS response");
  return (
    result.rows[0] as {
      response: {
        actorId: string;
        hasMore: boolean;
        items: { id: string; bookingId: string; kind: string; status: string; reason?: string }[];
      };
    }
  ).response;
}
const list = (filter = "open", offset = 0) =>
  run(D, `consult_misses('${D}', _filter=>'${filter}',_offset=>${offset})`);
const mine = (user: string, bid: string) =>
  run(user, `consult_misses('${user}','mine',_booking=>'${bid}')`);
const review = (
  id: string,
  action = "approve_refund",
  amount = 30000,
  ack = true,
  note = reason,
  who = D,
) =>
  run(who, `consult_misses('${who}','${action}','${id}','${note}',${amount},_acknowledge=>${ack})`);
const request = (user: string, action: string, id: string = randomUUID()) =>
  run(user, `instant_consult('${user}','${action}','${C}','${id}','${lease}',30000)`);
const join = (user: string, bid: string) => run(user, `consult_room('${user}','${bid}','join')`);
async function accept(paid = true) {
  const id = randomUUID();
  await request(A, "request", id);
  const bid = (await request(T, "accept", id)).items[0].bookingId;
  if (paid) await run(A, `report_booking_deposit('${bid}','합성손님')`);
  return { id, bid };
}
async function guestOnly() {
  const ticket = await accept();
  await join(A, ticket.bid);
  await db.exec("UPDATE private.consult_sessions SET ends_at=now()-interval '1 minute'");
  return ticket;
}
const paymentState = async () =>
  (
    await db.query<{ paid_at: Date }>(
      "SELECT status,payment_status,paid_at,refund_policy_applied,refund_amount,refunded_at,cancel_reason,refund_note FROM public.bookings",
    )
  ).rows[0];
beforeAll(async () => {
  db = await createBookingDb();
  for (const file of [
    "20261026010000_payment_sandbox.sql",
    "20261026020000_availability_customer_blocks.sql",
    "20261026030000_reviews_presence_rankings.sql",
    "20261026050000_booking_policy_requests.sql",
    "20261027010000_rank_cache_safeupdate.sql",
    "20261027030000_reference_support.sql",
    "20261027040000_reference_support_guards.sql",
  ])
    await db.exec(migrationSql(file));
  const n = migrationSql("20261028020000_reference_replies_notifications.sql");
  await db.exec(
    n.slice(
      n.indexOf("ALTER TABLE public.notifications ADD COLUMN event_key"),
      n.indexOf("-- Closed vocabulary"),
    ),
  );
  for (const file of [
    "20261027090000_reference_inquiry_chat.sql",
    "20261029050000_reference_inquiry_inbox.sql",
    "20261029060000_reference_inquiry_purposes.sql",
    "20261029070000_reference_counselor_subscriptions.sql",
    "20261029090000_reference_settlement_statements.sql",
    "20261029110000_statement_refund_evidence.sql",
    "20261130010000_counselor_booking_option.sql",
    "20261224010000_consultation_rooms.sql",
    "20261224020000_consult_calls.sql",
    "20261224040000_teacher_inbox.sql",
    "20261225010000_teacher_discipline.sql",
    "20261225020000_consult_misses.sql",
    "20261225030000_moderation_directory.sql",
  ])
    await db.exec(migrationSql(file));
  await db.exec("UPDATE public.profiles SET phone='010-0000-0000'");
}, 60000);
afterAll(async () => {
  await db?.close();
});
beforeEach(async () => {
  await db.exec(
    "TRUNCATE private.instant_desks,private.instant_requests,public.bookings,public.notifications CASCADE",
  );
  await request(T, "open");
});
it("limits review actions, evidence and raw notes to their proper audiences", async () => {
  const { id, bid } = await guestOnly();
  for (const who of [A, B, T, O]) {
    await expect(run(who, `consult_misses('${who}')`)).rejects.toThrow(/AUTH/);
    await expect(review(id, "close", 0, false, "내부 검토 기록입니다", who)).rejects.toThrow(
      /AUTH/,
    );
    await expect(asUser(db, who, "SELECT * FROM private.consult_miss_cases")).rejects.toThrow(
      /permission/,
    );
  }
  await expect(asUser(db, null, `SELECT consult_misses('${D}')`)).rejects.toThrow(/permission/);
  await expect(run(A, `consult_misses('${D}')`)).rejects.toThrow(/AUTH/);
  await expect(asUser(db, D, "SELECT * FROM private.consult_miss_reviews")).rejects.toThrow(
    /permission/,
  );
  await expect(run(A, `consult_misses('${A}','mine')`)).rejects.toThrow(/INVALID/);
  expect((await mine(B, bid)).items).toEqual([]);
  await review(id, "close", 0, false, "내부 검토 기록입니다");
  for (const actor of [A, T]) {
    const info = await mine(actor, bid);
    expect(info.items).toEqual([
      {
        bookingId: bid,
        kind: "teacher_absent",
        status: "closed",
        amount: 30000,
        guestJoined: true,
        teacherJoined: false,
        occurredAt: expect.any(String),
      },
    ]);
  }
  expect((await list("closed")).items).toMatchObject([
    { id, reviewerId: D, reason: "내부 검토 기록입니다" },
  ]);
  await expect(review(id)).rejects.toThrow(/CHANGED/);
  expect(await paymentState()).toMatchObject({ status: "confirmed", refund_amount: null });
});
it("uses the real extended deadline, ignores withdrawals and declines, and never refunds a queue ticket", async () => {
  const withdrawn = randomUUID(),
    declined = randomUUID(),
    missed = randomUUID();
  await request(A, "request", withdrawn);
  await request(A, "withdraw", withdrawn);
  await request(A, "request", declined);
  await request(T, "decline", declined);
  await request(A, "request", missed);
  await db.exec("UPDATE private.instant_requests SET created_at=now()-interval '20 minutes'");
  expect((await list()).items).toEqual([]);
  await db.exec("UPDATE private.instant_requests SET expires_at=now()-interval '1 minute'");
  expect((await list()).items).toMatchObject([
    { id: missed, bookingId: null, kind: "unanswered", amount: 0, status: "open" },
  ]);
  await expect(review(missed)).rejects.toThrow(/AMOUNT_CHANGED/);
  await review(missed, "close", 0, false, "접수 기한 만료 기록");
  expect((await list()).items).toEqual([]);
  expect((await list("closed")).items).toMatchObject([{ id: missed, status: "closed" }]);
  expect((await db.query("SELECT * FROM public.bookings")).rows).toEqual([]);
});
it("never infers a no-show from a current room or a teacher waiting alone", async () => {
  const { bid, id } = await accept();
  expect((await list()).items).toEqual([]);
  await expect(review(id)).rejects.toThrow(/CHANGED/);
  await join(T, bid);
  await db.exec("UPDATE private.consult_sessions SET ends_at=now()-interval '1 minute'");
  expect((await list("all")).items).toEqual([]);
  await expect(review(id)).rejects.toThrow(/CHANGED/);
});
it("keeps normal two-person room completion available", async () => {
  const { bid } = await accept();
  await join(A, bid);
  expect((await list()).items).toEqual([]);
  await join(T, bid);
  await db.exec(
    "UPDATE private.consult_sessions SET ends_at=now()-interval '1 minute'; SELECT private.consult_sweep()",
  );
  expect(await paymentState()).toMatchObject({ status: "completed" });
  expect((await list("all")).items).toEqual([]);
});
it("differentiates a sessionless paid booking from a guest waiting alone", async () => {
  const { bid, id } = await accept();
  await db.exec(
    // Only shift the synthetic reservation into the past, retaining all new review guards.
    `ALTER TABLE public.bookings DISABLE TRIGGER consult_hold_guard;
     ALTER TABLE public.bookings DISABLE TRIGGER enforce_booking_slot_trg;
     UPDATE public.bookings SET booking_date=booking_date-1;
     ALTER TABLE public.bookings ENABLE TRIGGER enforce_booking_slot_trg;
     ALTER TABLE public.bookings ENABLE TRIGGER consult_hold_guard;`,
  );
  expect((await list()).items).toMatchObject([
    { id, bookingId: bid, kind: "both_absent", guestJoined: false, teacherJoined: false },
  ]);
  expect((await mine(A, bid)).items).toMatchObject([{ status: "open", kind: "both_absent" }]);
  expect((await db.query("SELECT * FROM private.teacher_discipline_events")).rows).toEqual([]);
  expect(await paymentState()).toMatchObject({ status: "confirmed", refund_amount: null });
});
it("ignores payment timeouts for accepted but unpaid tickets", async () => {
  const { bid } = await accept(false);
  await db.exec(
    "ALTER TABLE public.bookings DISABLE TRIGGER consult_hold_guard; UPDATE public.bookings SET payment_due_at=now()-interval '1 minute'; ALTER TABLE public.bookings ENABLE TRIGGER consult_hold_guard; SELECT private.consult_sweep()",
  );
  expect((await list("all")).items).toEqual([]);
  expect((await mine(A, bid)).items).toEqual([]);
});
it("prevents generic termination and refund actions from bypassing the review or transferring an incorrect amount", async () => {
  const { bid, id } = await guestOnly();
  await expect(
    asUser(db, D, `SELECT * FROM set_booking_payment_status('${bid}','refunded',30000,'기타')`),
  ).rejects.toThrow(/미입장/);
  await expect(
    asUser(db, D, `UPDATE public.bookings SET status='completed' WHERE id='${bid}'`),
  ).rejects.toThrow();
  await expect(review(id, "record_refund")).rejects.toThrow(/CHANGED/);
  await expect(
    run(
      D,
      `consult_misses('${D}','approve_refund','${id}','${reason}',30000,_booking=>'${randomUUID()}',_acknowledge=>true)`,
    ),
  ).rejects.toThrow(/CHANGED/);
  await expect(review(id, "approve_refund", 30000, false)).rejects.toThrow(/ACK_REQUIRED/);
  await expect(review(id, "approve_refund", 30001)).rejects.toThrow(/AMOUNT_CHANGED/);
  await expect(review(id, "approve_refund", 30000, true, "   짧음    ")).rejects.toThrow(/INVALID/);
  expect((await list()).items).toMatchObject([{ id, status: "open" }]);
  expect(await paymentState()).toMatchObject({ status: "confirmed", refund_amount: null });
});
it("preserves deposit evidence and settlement hold until separate manual payout confirmation, masks notes and retries safely", async () => {
  const { bid, id } = await guestOnly();
  const old = await paymentState();
  const result = await review(id);
  expect(result.items).toMatchObject([
    {
      id,
      bookingId: bid,
      kind: "teacher_absent",
      status: "refund_pending",
      amount: 30000,
      reviewerId: D,
      reason,
    },
  ]);
  expect((await list()).items).toEqual([]);
  expect((await list("refund_pending")).items).toEqual(result.items);
  expect((await mine(A, bid)).items).toMatchObject([{ status: "refund_pending" }]);
  expect((await review(id)).items).toEqual(result.items);
  await expect(review(id, "approve_refund", 30000, true, "다른 입금자의 증빙")).rejects.toThrow(
    /CHANGED/,
  );
  await expect(review(id, "close")).rejects.toThrow(/CHANGED/);
  await expect(review(id, "record_refund", 30000, false)).rejects.toThrow(/ACK_REQUIRED/);
  await expect(review(id, "record_refund", 100)).rejects.toThrow(/AMOUNT_CHANGED/);
  await expect(
    asUser(db, D, `SELECT * FROM set_booking_payment_status('${bid}','refunded',30000,'기타')`),
  ).rejects.toThrow(/미입장/);
  expect(await paymentState()).toMatchObject({
    status: "cancelled",
    payment_status: "paid",
    paid_at: old.paid_at,
    refunded_at: null,
    refund_amount: 30000,
    refund_policy_applied: "full",
  });
  const record = () => review(id, "record_refund", 30000, true, "환불 송금 내역 확인");
  expect((await record()).items).toMatchObject([{ id, status: "refunded" }]);
  expect((await record()).items).toHaveLength(1);
  expect((await mine(T, bid)).items).toMatchObject([{ status: "refunded" }]);
  expect((await list("refunded")).items).toHaveLength(1);
  expect((await list("all")).items).toHaveLength(1);
  const paid = await paymentState();
  expect(paid).toMatchObject({
    status: "cancelled",
    payment_status: "refunded",
    paid_at: old.paid_at,
    refunded_at: expect.any(Date),
    refund_amount: 30000,
  });
  expect(JSON.stringify(paid)).not.toContain("송금 내역 확인");
  const audit = await db.query("SELECT action FROM private.consult_miss_reviews ORDER BY step");
  expect(audit.rows).toEqual([{ action: "approve_refund" }, { action: "record_refund" }]);
  const notifications = await db.query(
    `SELECT title,body,destination FROM public.notifications WHERE user_id='${A}' AND (event_key='consult:cancel:${bid}' OR event_key LIKE 'consult:miss:%')`,
  );
  expect(notifications.rows).toHaveLength(2);
  expect(JSON.stringify(notifications.rows)).not.toContain("이미 이체하셨다면");
  expect(JSON.stringify(notifications.rows)).not.toContain("송금 내역 확인");
  await expect(
    asUser(db, D, `SELECT * FROM set_booking_payment_status('${bid}','unpaid')`),
  ).rejects.toThrow(/미입장/);
});
it("returns stable pages and supports filtering by booking id", async () => {
  const { bid, id } = await guestOnly();
  await db.exec(`INSERT INTO private.instant_requests(id,customer,counselor,owner_id,state,quoted,expires_at)
 SELECT gen_random_uuid(),'${A}','${C}','${T}','expired',30000,now()-interval '1 hour' FROM generate_series(1,31)`);
  const first = await list(),
    next = await list("open", 30);
  expect(first.hasMore).toBe(true);
  expect(next.hasMore).toBe(false);
  expect(first.items).toHaveLength(30);
  expect(next.items).toHaveLength(2);
  expect(new Set([...first.items, ...next.items].map((r) => r.id)).size).toBe(32);
  expect((await run(D, `consult_misses('${D}', _booking=>'${bid}')`)).items).toMatchObject([
    { id },
  ]);
  await expect(list("wrong")).rejects.toThrow(/INVALID/);
});

it("shows an unpaid refund on existing statements, clears it on recorded payout, and never pays the teacher", async () => {
  const { id } = await guestOnly();
  await db.exec(`UPDATE private.statement_settings SET enabled=true;
 INSERT INTO private.statement_test_users(user_id) VALUES('${D}'),('${T}')`);
  const rule = await asUser(
    db,
    D,
    `SELECT statement_policy_create('합성 정책',1250,'합성 시험 계산 규칙','${randomUUID()}')->>'policyId' AS id`,
  );
  const policyId = (rule.rows[0] as { id: string }).id;
  const totals = async () =>
    (
      await asUser(
        db,
        D,
        `SELECT statement_calculate('${C}',to_char(booking_date,'YYYY-MM'),'${policyId}','${randomUUID()}')->'statement'->'totals' AS totals FROM public.bookings`,
      )
    ).rows[0];
  await review(id);
  expect(await totals()).toMatchObject({
    totals: {
      plannedAmount: 0,
      pendingRefundAmount: 30000,
      completedRefundAmount: 0,
      refundReviewCount: 1,
    },
  });
  await review(id, "record_refund", 30000, true, "환불 송금 내역 확인");
  expect(await totals()).toMatchObject({
    totals: {
      plannedAmount: 0,
      pendingRefundAmount: 0,
      completedRefundAmount: 30000,
      refundReviewCount: 0,
    },
  });
});

it("separates paid review priority, pending transfers and recent cases by original teacher", async () => {
  const { id, bid } = await guestOnly();
  await db.exec(`INSERT INTO private.instant_requests(id,customer,counselor,owner_id,state,quoted,expires_at)
 VALUES(gen_random_uuid(),'${B}','${C}','${T}','expired',30000,now()-interval '1 second'),
 (gen_random_uuid(),'${B}','${C}','${T}','expired',30000,now()-interval '35 days')`);
  const home = () => run(D, `consult_review_summary('${D}')`);
  const personal = () => run(D, `consult_review_summary('${D}','${C}','${T}')`);
  expect(await home()).toMatchObject({
    unanswered: 2,
    teacherAbsent: 1,
    bothAbsent: 0,
    pending: 0,
  });
  expect(await personal()).toMatchObject({ unanswered: 1, teacherAbsent: 1, bothAbsent: 0 });
  await expect(run(O, `consult_review_summary('${O}')`)).rejects.toThrow(/AUTH/);
  await expect(run(D, `consult_review_summary('${D}','${C}','${O}')`)).rejects.toThrow(/CHANGED/);
  expect((await list()).items[0]).toMatchObject({
    id,
    bookingId: bid,
    reportedAt: expect.any(String),
    depositor: "합성손님",
    history: [],
  });
  await review(id);
  expect(await home()).toMatchObject({ teacherAbsent: 0, pending: 1 });
  await review(id, "record_refund");
  expect(await home()).toMatchObject({ teacherAbsent: 0, pending: 0 });
  expect(await personal()).toMatchObject({ teacherAbsent: 1 });
  expect((await list("refunded")).items[0]).toMatchObject({
    history: [{ action: "approve_refund" }, { action: "record_refund" }],
  });
  expect((await mine(A, bid)).items[0]).not.toHaveProperty("history");
  expect((await mine(T, bid)).items[0]).not.toHaveProperty("depositor");
});
