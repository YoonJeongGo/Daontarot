// @vitest-environment node
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { beforeAll, it, expect } from "vitest";
import { createDisciplineFixture } from "./discipline-fixture";
import { asUser, IDS, migrationSql, seedBooking } from "./booking-db";
import type { TimeReview } from "@/lib/time-protection";

const {
  customerA: A,
  customerB: B,
  tarotist: T,
  tarotistId: C,
  admin: D,
  ops: O,
  booking: I,
} = IDS;
const f = createDisciplineFixture("full");
async function call(actor: string | null, sql: string) {
  const result = await asUser(f.db, actor, "SELECT public." + sql + " result");
  return (result.rows[0] as { result: { items: TimeReview[] } }).result;
}
const time = (actor: string, action: string, bid = I, opts = "") =>
  call(actor, `consult_time_protection('${actor}','${action}','${bid}' ${opts})`);
const request = (remedy = "refund", issue = "late", bid = I) =>
  time(A, "request", bid, `,_issue=>'${issue}',_remedy=>'${remedy}'`);
const review = (
  id: string,
  action = "approve",
  amount = 30000,
  ack = true,
  bid = I,
  remedy = "refund",
  response = "null",
) =>
  time(
    D,
    action,
    bid,
    `,_case=>'${id}',_remedy=>'${remedy}',_issue=>${response},_amount=>${amount},_ack=>${ack},_note=>'내부 기록 검증'`,
  );
const money = (action: string, bid = I) =>
  call(D, `review_cash_booking('${D}','${bid}','${action}',30000,'TEST-${action}',true)`);
const room = (actor: string, action: string, bid = I) =>
  call(actor, `consult_room('${actor}','${bid}','${action}','비공개 메시지',gen_random_uuid())`);
async function past(offset = -3) {
  await f.db.exec("ALTER TABLE public.bookings DISABLE TRIGGER USER");
  try {
    await f.db.query(
      `WITH fixture AS (SELECT (clock_timestamp() AT TIME ZONE 'Asia/Seoul') + make_interval(mins=>$1) at_time)
       INSERT INTO public.bookings(id,user_id,tarotist_id,booking_date,booking_time,price,duration_min,party_size,status,payment_environment,payment_status,paid_at)
       SELECT $2,$3,$4,at_time::date,at_time::time,30000,30,1,'confirmed','live','paid',now()-interval '1 hour' FROM fixture`,
      [offset, I, A, C],
    );
  } finally {
    await f.db.exec("ALTER TABLE public.bookings ENABLE TRIGGER USER");
  }
}
beforeAll(async () => {
  for (const name of [
    "20261230010000_cash_review.sql",
    "20261230020000_time_protection.sql",
    "20261230030000_voice_samples.sql",
  ])
    await f.db.exec(migrationSql(name));
}, 60000);
it("only accepts paid sessions from the customer, with matching identity and valid options", async () => {
  await seedBooking(f.db, { id: I, price: 30000, party_size: 1 });
  await expect(request()).rejects.toThrow("UNAVAILABLE");
  await call(A, `report_booking_deposit('${I}','입금보고')`);
  await expect(request()).rejects.toThrow("UNAVAILABLE");
  await money("verify");
  await expect(request()).rejects.toThrow("UNAVAILABLE");
  await expect(call(null, `consult_time_protection('${A}','mine','${I}')`)).rejects.toThrow(
    /permission/i,
  );
  await expect(call(B, `consult_time_protection('${A}','mine','${I}')`)).rejects.toThrow("AUTH");
  for (const other of [A, B, T, O]) {
    await expect(time(other, "list")).rejects.toThrow("AUTH");
    await expect(asUser(f.db, other, "select * from private.consult_time_status")).rejects.toThrow(
      /permission/i,
    );
  }
  for (const other of [B, O, D]) await expect(time(other, "mine")).rejects.toThrow("AUTH");
  await expect(time(T, "request")).rejects.toThrow("AUTH");
  await expect(request("fake")).rejects.toThrow("INVALID");
});
it("records scheduled help with both perspectives without disclosing chat or changing the schedule", async () => {
  await past();
  await money("reconcile");
  await room(A, "join");
  const ticket = (await request("alternative")).items[0];
  expect(ticket).toMatchObject({ status: "open", remedy: "alternative" });
  expect((await request("alternative")).items[0].id).toBe(ticket.id);
  await expect(request()).rejects.toThrow("CHANGED");
  const reply = `,_case=>'${ticket.id}',_issue=>'delayed'`;
  await expect(time(A, "respond", I, reply)).rejects.toThrow("AUTH");
  await time(T, "respond", I, reply);
  await time(T, "respond", I, reply);
  await room(T, "join");
  await room(T, "send");
  const queue = await time(D, "list");
  expect(queue.items[0]).toMatchObject({
    guestJoinedAt: expect.any(String),
    teacherJoinedAt: expect.any(String),
    guestFirstAt: null,
    teacherFirstAt: expect.any(String),
    response: "delayed",
  });
  expect(JSON.stringify(queue)).not.toContain("비공개 메시지");
  await expect(review(ticket.id)).rejects.toThrow("CHANGED");
  await expect(review(ticket.id, "assisted", 30000, true, I, "alternative")).rejects.toThrow(
    "CHANGED",
  );
  await review(ticket.id, "assisted", 30000, true, I, "alternative", "'delayed'");
  expect((await time(D, "list")).items).toEqual([]);
  const mine = (await time(A, "mine")).items[0];
  expect(mine).toMatchObject({ status: "assisted", response: null, responded: true });
  expect(mine).not.toHaveProperty("note");
  expect(mine).not.toHaveProperty("reviewer");
  expect(mine).not.toHaveProperty("teacherFirstAt");
  expect((await time(T, "mine")).items[0].response).toBe("delayed");
  expect(
    (await f.db.query("select status,refund_amount,pending_reschedule_date from public.bookings"))
      .rows[0],
  ).toMatchObject({ status: "confirmed", refund_amount: null, pending_reschedule_date: null });
});
it.each(["silent", "disconnected"])(
  "requires an explicit human decision after %s and tracks actual payout separately",
  async (issue) => {
    await past();
    await money("reconcile");
    await room(A, "join");
    await room(T, "join");
    await room(A, "send");
    await room(T, "finish");
    const ticket = (await request("refund", issue)).items[0];
    await expect(review(ticket.id, "approve", 30000, false)).rejects.toThrow("INVALID");
    await expect(review(ticket.id, "approve", 20000)).rejects.toThrow("CHANGED");
    await expect(review(randomUUID())).rejects.toThrow("CHANGED");
    await review(ticket.id);
    await review(ticket.id);
    await expect(review(ticket.id, "close")).rejects.toThrow("CHANGED");
    expect((await time(A, "mine")).items[0].status).toBe("pending");
    expect((await time(T, "mine")).items[0].status).toBe("pending");
    expect(
      (
        await f.db.query(
          "select status,payment_status,refund_amount,refunded_at from public.bookings",
        )
      ).rows[0],
    ).toMatchObject({
      status: "cancelled",
      payment_status: "paid",
      refund_amount: 30000,
      refunded_at: null,
    });
    await money("claim");
    await money("payout");
    expect((await time(A, "mine")).items[0].status).toBe("refunded");
  },
);
it("routes expired instant absences to the existing approval flow exactly once", async () => {
  const id = randomUUID();
  await f.queue(A, "request", id);
  const bid = (await f.queue(T, "accept", id)).items[0].bookingId;
  await call(A, `report_booking_deposit('${bid}','입금고객')`);
  await money("verify", bid);
  await room(A, "join", bid);
  const ticket = (await request("refund", "late", bid)).items[0];
  await f.db.exec("update private.consult_sessions set ends_at=now()-interval '2 minutes'");
  expect((await time(D, "list")).items[0].automaticMiss).toBe(true);
  await expect(review(ticket.id, "approve", 30000, true, bid)).rejects.toThrow("MISS");
  await call(
    D,
    `consult_misses('${D}','approve_refund','${id}','입금 대조와 미입장 확인',30000,_booking=>'${bid}',_acknowledge=>true)`,
  );
  expect((await time(D, "list")).items).toEqual([]);
  expect((await time(A, "mine", bid)).items[0].status).toBe("pending");
  await money("claim", bid);
  await money("payout", bid);
  expect((await time(T, "mine", bid)).items[0].status).toBe("refunded");
});

it("checks previous and current grants and verifies bank approval inside a rollback-only fixture", async () => {
  await seedBooking(f.db);
  const sql = readFileSync("scripts/verify-admin-rpc-permissions.sql", "utf8");
  await f.db.exec(
    sql.slice(0, sql.indexOf("-- SQL152")) + sql.slice(sql.indexOf("-- Consultation permissions.")),
  );
  expect((await f.db.query("select status,deposit_reported_at from public.bookings")).rows).toEqual(
    [{ status: "pending_payment", deposit_reported_at: null }],
  );
});

it("lets a customer escalate an unresolved request without changing the ticket or making a payment", async () => {
  await past(-45);
  await money("reconcile");
  const first = (await request("help")).items[0];
  const opts = `,_case=>'${first.id}',_ack=>true`;
  await expect(time(T, "escalate", I, opts)).rejects.toThrow("AUTH");
  await time(A, "escalate", I, opts);
  await time(A, "escalate", I, opts);
  expect((await time(A, "mine")).items).toMatchObject([
    { id: first.id, originalRemedy: "help", remedy: "refund", status: "open" },
  ]);
  await expect(review(first.id, "assisted", 30000, true, I, "help")).rejects.toThrow("CHANGED");
  expect(
    (
      await f.db.query(
        "select count(*)::int as n from public.notifications where user_id=$1 and title='상담 시간 보호 요청'",
        [D],
      )
    ).rows,
  ).toEqual([{ n: 2 }]);
  expect((await f.db.query("select status,refund_amount from public.bookings")).rows).toEqual([
    { status: "confirmed", refund_amount: null },
  ]);
  await review(first.id);
  expect((await time(A, "mine")).items[0].status).toBe("pending");
});
