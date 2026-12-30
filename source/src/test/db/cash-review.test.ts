// @vitest-environment node
import { randomUUID } from "node:crypto";
import { beforeAll, it, expect } from "vitest";
import { asUser, IDS, migrationSql, seedBooking } from "./booking-db";
import { createDisciplineFixture } from "./discipline-fixture";
const { customerA: A, customerB: B, admin: D, ops: O, tarotist: T, booking: bid } = IDS;
const f = createDisciplineFixture("full");
beforeAll(async () => {
  await f.db.exec(migrationSql("20261230010000_cash_review.sql"));
});
const query = (a: string, sql: string) => asUser(f.db, a, sql);
const pay = (id = bid, a = A) =>
  query(a, `SELECT * FROM report_booking_deposit('${id}','고객')`).then((r) => r.rows[0]);
const act = (cmd: string, ref = "BANK-23456", amount = 60000, id = bid, a = D, ack = true) =>
  f.exec(a, `review_cash_booking('${a}','${id}','${cmd}',${amount},'${ref}',${ack})`);
const queue = () =>
  f.exec<{ items: { step: string; id: string }[] }>(D, `cash_review_queue('${D}')`);
const fresh = async () => {
  await seedBooking(f.db);
  await pay();
};
it("보고만으로 입장할 수 없고 운영자 확인 전에는 미입금으로 유지한다", async () => {
  await fresh();
  expect(await pay()).toMatchObject({
    already_reported: true,
    status: "pending_payment",
    paid_at: null,
    payment_status: "unpaid",
  });
  expect(await f.room(A, bid, "join")).toMatchObject({ stage: "unpaid" });
  expect((await queue()).items[0].step).toBe("verify");
  for (const u of [A, B, T, O]) {
    await expect(act("verify", "BANK-123", 60000, bid, u)).rejects.toThrow("AUTH");
    await expect(f.exec(u, `cash_review_queue('${D}')`)).rejects.toThrow();
  }
  await expect(pay(bid, B)).rejects.toThrow();
  await expect(act("verify", "BANK-345", 30000)).rejects.toThrow();
  await expect(act("verify", "")).rejects.toThrow();
  await expect(act("verify", "BANK-345", 60000, bid, D, false)).rejects.toThrow();
  await expect(
    query(D, `select * from set_booking_payment_status('${bid}','paid')`),
  ).rejects.toThrow();
  await expect(
    query(D, `update bookings set paid_at=now(),status='confirmed' where id='${bid}'`),
  ).rejects.toThrow();
  await expect(
    query(A, `update bookings set depositor_name='다른이름' where id='${bid}'`),
  ).rejects.toThrow();
  await act("flag", "");
  await act("verify");
  expect(await act("verify")).toMatchObject({ duplicate: true });
  expect(await pay()).toMatchObject({
    already_reported: true,
    status: "confirmed",
    payment_status: "paid",
  });
  expect(await f.room(A, bid, "join")).toMatchObject({ stage: "upcoming" });
  expect((await queue()).items).toHaveLength(0);
});
it("실수취 → 일반 취소 → 담당자 선점 → 송금 거래번호 대조, 중복 처리 방지", async () => {
  await fresh();
  await act("verify");
  await query(A, `SELECT * FROM cancel_booking('${bid}')`);
  expect((await queue()).items[0].step).toBe("claim");
  await expect(act("payout", "OUT-2345")).rejects.toThrow("CLAIM_REQUIRED");
  await act("claim", "");
  await expect(act("claim", "")).rejects.toThrow("ALREADY_CLAIMED");
  await expect(act("payout", "BANK-23456")).rejects.toThrow("DUPLICATE_REFERENCE");
  await expect(act("payout", "OUT-2345", 100)).rejects.toThrow("AMOUNT_CHANGED");
  await act("payout", "OUT-2345");
  expect(await act("payout", "OUT-2345")).toMatchObject({ duplicate: true });
  expect((await queue()).items[0].step).toBe("done");
  await expect(query(A, "SELECT * FROM private.cash_evidence")).rejects.toThrow();
  const next = randomUUID();
  await seedBooking(f.db, { id: next });
  await pay(next);
  await expect(act("verify", "bank-23456", 60000, next)).rejects.toThrow("DUPLICATE_REFERENCE");
});
it("보고 후 취소가 먼저 끝났다면 예약을 복원하지 않고 전액 송금 대기로 이동", async () => {
  await fresh();
  await query(A, `SELECT * FROM cancel_booking('${bid}')`);
  await expect(act("verify")).rejects.toThrow("SLOT_EXPIRED");
  await act("return");
  expect((await queue()).items[0].step).toBe("claim");
});
it("실시간 보고 후 양쪽에 확인 중 표시, 고객 철회 차단 및 미입장 환불 기록 연계", async () => {
  const rid = randomUUID();
  await f.queue(A, "request", rid);
  const id = (await f.queue(T, "accept", rid)).items[0].bookingId;
  await pay(id);
  expect((await f.queue(A, "list")).items[0]).toMatchObject({
    reportedAt: expect.any(String),
    state: "pending_payment",
  });
  await expect(f.queue(A, "withdraw", rid)).rejects.toThrow();
  await act("verify", "BANK-654321", 30000, id);
  await f.room(A, id, "join");
  await f.db.exec("UPDATE private.consult_sessions SET ends_at=now()-interval '1 minute'");
  const miss = (cmd: string) =>
    f.exec(
      D,
      `consult_misses('${D}','${cmd}','${rid}','실제 입금 확인 및 대조',30000,_acknowledge=>true)`,
    );
  await miss("approve_refund");
  await expect(miss("record_refund")).rejects.toThrow("PAYOUT_REQUIRED");
  await act("claim", "", 30000, id);
  await act("payout", "OUT-123456", 30000, id);
  expect(await f.exec(A, `consult_misses('${A}','mine',_booking=>'${id}')`)).toMatchObject({
    items: [{ status: "refunded" }],
  });
});
it("실시간 5분 이내 보고는 운영자 확인 시간을 별도 확보하고 만료 시 새 입장을 막는다", async () => {
  const rid = randomUUID();
  await f.queue(A, "request", rid);
  const id = (await f.queue(T, "accept", rid)).items[0].bookingId;
  await pay(id);
  const response = await f.exec<{ items: { deadline: string; verifyBy: string }[] }>(
    A,
    `instant_consult('${A}','list')`,
  );
  expect(
    Date.parse(response.items[0].verifyBy) - Date.parse(response.items[0].deadline),
  ).toBeGreaterThanOrEqual(300000);
  const move = async (expr: string) =>
    f.db.exec(
      `ALTER TABLE bookings DISABLE TRIGGER USER; UPDATE bookings SET ${expr} WHERE id='${id}'; ALTER TABLE bookings ENABLE TRIGGER USER; SELECT private.consult_sweep()`,
    );
  await move("payment_due_at=now()-interval '1 minute'");
  expect((await queue()).items[0].step).toBe("verify");
  await move("booking_date=booking_date-1");
  expect((await queue()).items[0].step).toBe("return");
  await expect(act("verify", "BANK-12345", 30000, id)).rejects.toThrow("SLOT_EXPIRED");
  await act("return", "BANK-12345", 30000, id);
  await expect(act("verify", "BANK-12345", 30000, id)).rejects.toThrow("CHANGED");
  expect((await queue()).items[0].step).toBe("claim");
});
it("긴 상담 내용은 그대로 두고 입금 메모만 대조 목록에 표시", async () => {
  const secret = "상담".repeat(300);
  await seedBooking(f.db, { memo: secret });
  await query(A, `SELECT * FROM report_booking_deposit('${bid}','고객','오후 입금')`);
  expect(
    (await query(A, `SELECT memo,deposit_note FROM bookings WHERE id='${bid}'`)).rows[0],
  ).toEqual({ memo: secret, deposit_note: "오후 입금" });
  const list = await queue();
  expect(list.items[0]).toMatchObject({ note: "오후 입금" });
  expect(JSON.stringify(list)).not.toContain(secret);
});
it("입금 신고를 못한 채 취소된 건의 사후 입금도 반환으로만 처리", async () => {
  await seedBooking(f.db);
  await expect(act("return")).rejects.toThrow("CHANGED");
  await query(A, `SELECT * FROM cancel_booking('${bid}')`);
  await expect(act("verify")).rejects.toThrow("SLOT_EXPIRED");
  await act("return");
  expect((await queue()).items[0].step).toBe("claim");
  await act("claim", "");
  await act("payout", "LATE-OUT");
  expect((await queue()).items[0].step).toBe("done");
});
