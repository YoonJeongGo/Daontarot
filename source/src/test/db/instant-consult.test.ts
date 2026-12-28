// @vitest-environment node
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { beforeAll, afterAll, beforeEach, it, expect } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";
const { customerA: A, customerB: B, tarotist: T, tarotistId: C, unrelatedTarotist: X } = IDS;
let db: PGlite;
const lease = randomUUID();
const quote = (v: unknown) => (v == null ? "NULL" : "'" + String(v).replaceAll("'", "''") + "'");
async function exec(user: string, query: string) {
  return (await asUser(db, user, "SELECT " + query + " AS r")).rows.map(
    (x) => (x as { r: Record<string, unknown> }).r,
  )[0];
}
type State = {
  offers: { id: string; online: boolean; free: boolean; waiting: number }[];
  items: { id: string; state: string; position: number; bookingId: string }[];
};
function queue(
  who: string,
  cmd: string,
  id: string | null = null,
  c: string | null = C,
  price = 30000,
) {
  return exec(
    who,
    `instant_consult('${who}','${cmd}',${quote(c)},${quote(id)},'${lease}',${price})`,
  ) as unknown as Promise<State>;
}
const room = (a: string, b: string, mode: string, body?: string, nonce?: string) =>
  exec(a, `consult_room('${a}','${b}','${mode}',${quote(body)},${quote(nonce)})`);
beforeAll(async () => {
  db = await createBookingDb();
  for (const file of [
    "20261026010000_payment_sandbox.sql",
    "20261026020000_availability_customer_blocks.sql",
    "20261026030000_reviews_presence_rankings.sql",
    "20261027010000_rank_cache_safeupdate.sql",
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
    "20261130010000_counselor_booking_option.sql",
    "20261224010000_consultation_rooms.sql",
    "20261224020000_consult_calls.sql",
    "20261224040000_teacher_inbox.sql",
  ])
    await db.exec(migrationSql(file));
  await db.exec("UPDATE public.profiles SET phone='010-0000-0000'");
}, 60000);
afterAll(async () => {
  await db?.close();
});
beforeEach(async () => {
  await db.exec(
    "TRUNCATE private.inquiry_rooms,private.instant_desks,private.instant_requests,public.bookings, public.tarotist_customer_blocks CASCADE",
  );
  await queue(T, "open");
});
it("keeps the queue private, rejects spoofing, enforces FIFO and honors decline/withdraw", async () => {
  const first = randomUUID(),
    next = randomUUID();
  await expect(queue(B, "desk")).rejects.toThrow(/AUTH/);
  await expect(exec(B, `instant_consult('${T}','desk','${C}')`)).rejects.toThrow(/AUTH/);
  await expect(asUser(db, null, `SELECT instant_consult('${T}','desk','${C}')`)).rejects.toThrow(
    /permission/,
  );
  await expect(asUser(db, A, "SELECT * FROM private.instant_requests")).rejects.toThrow(
    /permission/,
  );
  expect((await queue(A, "list", null, null)).offers[0]).toMatchObject({ id: C, free: true });
  await queue(A, "request", first);
  expect((await queue(A, "request", first)).items).toHaveLength(1);
  await expect(queue(A, "request", randomUUID())).rejects.toThrow(/DUPLICATE/);
  expect((await queue(B, "request", next)).items).toMatchObject([{ id: next, position: 2 }]);
  expect((await queue(T, "desk")).items).toMatchObject([{ id: first }, { id: next }]);
  await expect(queue(T, "accept", next)).rejects.toThrow(/ORDER/);
  await expect(queue(X, "accept", first)).rejects.toThrow(/AUTH/);
  await expect(queue(B, "withdraw", first)).rejects.toThrow(/AUTH/);
  await queue(T, "decline", first);
  expect((await queue(B, "list")).items[0].position).toBe(1);
  await queue(B, "withdraw", next);
  expect((await queue(A, "list")).items[0].state).toBe("declined");
  expect((await queue(T, "desk")).offers[0].waiting).toBe(0);
});
async function accepted() {
  const id = randomUUID();
  await queue(A, "request", id);
  const bid = (await queue(T, "accept", id)).items[0].bookingId;
  return { bid, id };
}
async function active() {
  const { bid } = await accepted();
  await exec(A, `report_booking_deposit('${bid}','합성손님')`);
  expect(await room(T, bid, "join")).toMatchObject({ stage: "waiting", joined: true });
  expect(await room(A, bid, "join")).toMatchObject({
    stage: "active",
    peerJoined: true,
    mode: "instant",
  });
  return bid;
}
it("creates one protected booking; immediate joint chat after the existing deposit report, then completion", async () => {
  const { bid, id } = await accepted();
  expect((await queue(T, "accept", id)).items[0].bookingId).toBe(bid);
  expect((await queue(A, "list")).items[0]).toMatchObject({
    bookingId: bid,
    state: "pending_payment",
  });
  expect((await queue(T, "desk")).offers[0].free).toBe(false);
  await expect(queue(B, "request", randomUUID())).rejects.toThrow(/UNAVAILABLE/);
  expect(await room(A, bid, "join")).toMatchObject({ stage: "unpaid", joined: false });
  await expect(room(B, bid, "read")).rejects.toThrow(/AUTH/);
  await expect(
    asUser(db, A, `UPDATE public.bookings SET booking_date=current_date+7 WHERE id='${bid}'`),
  ).rejects.toThrow();
  await exec(A, `report_booking_deposit('${bid}','합성손님')`);
  await expect(queue(A, "withdraw", id)).rejects.toThrow(/CHANGED/);
  expect(await room(T, bid, "join")).toMatchObject({ stage: "waiting", joined: true });
  expect(await room(A, bid, "join")).toMatchObject({
    stage: "active",
    peerJoined: true,
    mode: "instant",
  });
  await room(A, bid, "send", "안녕하세요", randomUUID());
  expect(await room(T, bid, "read")).toMatchObject({
    messages: [{ body: "안녕하세요", mine: false }],
  });
  expect(await room(T, bid, "finish")).toMatchObject({ stage: "ended" });
  expect((await queue(A, "list")).items[0].state).toBe("completed");
});
it("enforces contact, price, blocks, stale leases and close rather than accepting based on online status", async () => {
  await expect(queue(A, "request", randomUUID(), C, 1)).rejects.toThrow(/PRICE/);
  await db.exec(
    `INSERT INTO public.tarotist_customer_blocks(tarotist_id,customer_id,reason_code,internal_note,updated_by) VALUES('${C}','${A}','other','합성','${T}')`,
  );
  await expect(queue(A, "request", randomUUID())).rejects.toThrow(/UNAVAILABLE/);
  await db.exec("UPDATE private.instant_desks SET alive_until=now()-interval '1 minute'");
  expect((await queue(T, "pulse")).offers[0].online).toBe(false);
  await queue(T, "open");
  await queue(B, "request", randomUUID());
  await queue(T, "close");
  expect((await queue(B, "list")).items[0].state).toBe("declined");
});
it("expires an unpaid hold and refuses all late reports", async () => {
  const { bid } = await accepted();
  await db.exec(
    "ALTER TABLE public.bookings DISABLE TRIGGER consult_hold_guard; UPDATE public.bookings SET payment_due_at=now()-interval '1 minute'; ALTER TABLE public.bookings ENABLE TRIGGER consult_hold_guard;",
  );
  await expect(exec(A, `report_booking_deposit('${bid}','합성손님')`)).rejects.toThrow(/기한/);
  expect((await queue(T, "desk")).items[0].state).toBe("cancelled");
  expect((await queue(A, "list")).offers[0].free).toBe(true);
});
it("authenticates call signaling, waits for consent, scopes candidates, and deletes signaling on hangup / consultation end", async () => {
  const bid = await active(),
    id = randomUUID();
  const call = (actor: string, action: string, callId = id) =>
    exec(
      actor,
      `consult_call('${actor}','${bid}','${action}','${callId}','video','{"description":{"type":"offer","sdp":"test"}}',0)`,
    );
  await expect(call(X, "read")).rejects.toThrow(/AUTH/);
  expect(await call(T, "invite")).toMatchObject({ stage: "ringing", mine: true });
  await expect(call(T, "accept")).rejects.toThrow(/NOT_CALLEE/);
  await expect(call(T, "signal")).rejects.toThrow(/INVALID/);
  await expect(call(A, "invite", randomUUID())).rejects.toThrow(/BUSY/);
  expect(await call(A, "accept")).toMatchObject({ stage: "connected", mine: false });
  expect(await call(T, "signal")).toMatchObject({ signals: [] });
  expect(await call(A, "read")).toMatchObject({ signals: [{ seq: 1 }] });
  await expect(call(A, "hangup", randomUUID())).rejects.toThrow(/STALE/);
  expect(await call(A, "hangup")).toMatchObject({ callId: null, stage: "idle" });
  expect((await db.query("select * from private.consult_ice")).rows).toHaveLength(0);
  await call(T, "invite", randomUUID());
  await room(T, bid, "finish");
  expect((await db.query("select * from private.consult_calls")).rows).toHaveLength(0);
  await expect(call(A, "read")).rejects.toThrow(/AUTH/);
});
it("keeps the second request until after the hold, then releases on a withdrawal before deposit", async () => {
  const id = randomUUID(),
    second = randomUUID();
  await queue(A, "request", id);
  await queue(B, "request", second);
  const bid = (await queue(T, "accept", id)).items[0].bookingId;
  expect(
    (await db.query("SELECT is_instant FROM public.bookings WHERE id=$1", [bid])).rows,
  ).toEqual([{ is_instant: true }]);
  expect(
    (
      await db.query(
        "SELECT expires_at > now()+interval '45 minutes' AS extended FROM private.instant_requests WHERE id=$1",
        [second],
      )
    ).rows,
  ).toEqual([{ extended: true }]);
  await expect(queue(T, "accept", second)).rejects.toThrow(/UNAVAILABLE/);
  await queue(A, "withdraw", id);
  expect((await queue(T, "accept", second)).items[0].state).toBe("pending_payment");
});
it("rechecks conflicts when a regular booking arrives between request and acceptance", async () => {
  const id = randomUUID();
  await queue(A, "request", id);
  await db.exec(`ALTER TABLE public.bookings DISABLE TRIGGER USER;
 WITH s AS (SELECT (now() AT TIME ZONE 'Asia/Seoul')+interval '24 minutes' spot)
 INSERT INTO public.bookings(user_id,tarotist_id,booking_date,booking_time,price,duration_min,party_size,status)
 SELECT '${B}','${C}',spot::date,spot::time,30000,30,1,'pending_payment' FROM s;
 ALTER TABLE public.bookings ENABLE TRIGGER USER`);
  expect((await queue(T, "desk")).offers[0].free).toBe(false);
  await expect(queue(T, "accept", id)).rejects.toThrow(/UNAVAILABLE/);
  expect((await db.query("SELECT is_instant FROM public.bookings")).rows).toEqual([
    { is_instant: false },
  ]);
});
it("verifies deployed grants in the rollback-only role script and separates booking inquiry and paid chat", async () => {
  const sql = readFileSync("scripts/verify-admin-rpc-permissions.sql", "utf8");
  await db.exec("BEGIN;" + sql.slice(sql.indexOf("-- Consultation permissions.")));
  const { bid } = await accepted();
  const q = await exec(T, `teacher_open_booking_inquiry('${T}','${bid}')`);
  expect(q).toMatchObject({ actorId: T, bookingId: bid });
  await expect(exec(X, `teacher_open_booking_inquiry('${X}','${bid}')`)).rejects.toThrow(
    /FORBIDDEN/,
  );
  expect(await exec(T, `teacher_inbox_overview('${C}',ARRAY['${bid}'::uuid])`)).toMatchObject({
    linked: [{ bookingId: bid, roomId: q.roomId }],
  });
  expect(await room(A, bid, "join")).toMatchObject({
    stage: "unpaid",
    joined: false,
    messages: [],
  });
  expect((await db.query("SELECT * FROM private.consult_sessions")).rows).toHaveLength(0);
});

it("checks an explicit next-day booking across KST midnight including an exact touching boundary", async () => {
  const free = async () =>
    (
      await db.query(
        `SELECT private.instant_free('${C}',timestamptz '2099-01-04 23:39:00+09') AS touching,private.instant_free('${C}',timestamptz '2099-01-04 23:40:00+09') AS overlaps`,
      )
    ).rows;
  expect(await free()).toEqual([{ touching: true, overlaps: true }]);
  await db.exec(`ALTER TABLE public.bookings DISABLE TRIGGER USER;
 INSERT INTO public.bookings(user_id,tarotist_id,booking_date,booking_time,price,duration_min,party_size,status)
 VALUES('${B}','${C}','2099-01-05','00:15',30000,30,1,'confirmed');
 ALTER TABLE public.bookings ENABLE TRIGGER USER`);
  expect(await free()).toEqual([{ touching: true, overlaps: false }]);
});
