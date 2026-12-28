// @vitest-environment node
// Isolated synthetic users. Exercises the actual SQL through restricted PostgreSQL roles.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql, seedBooking } from "./booking-db";
import { appendRoomPage } from "@/lib/consult-room";

let db: PGlite;
const guest = IDS.customerA;
const teacher = IDS.tarotist;
let id: string;
const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'";
const room = async (
  actor: string | null,
  action = "read",
  o: { as?: string; body?: string; nonce?: string; seen?: number; after?: number } = {},
) => {
  const result = await asUser(
    db,
    actor,
    `SELECT public.consult_room('${o.as ?? actor ?? guest}','${id}',${quote(action)},
     ${o.body !== undefined ? quote(o.body) : "null"},'${o.nonce ?? randomUUID()}',${o.after ?? 0},${o.seen ?? 0}) result`,
  );
  return appendRoomPage(id, null, (result.rows[0] as { result: unknown }).result);
};
const booking = async () =>
  (
    await db.query<{ status: string; completed_at: Date | null }>(
      "select status,completed_at from public.bookings where id=$1",
      [id],
    )
  ).rows[0];
const oldFinish = (who: string) =>
  asUser(db, who, `SELECT public.complete_booking_consultation('${id}')`);
async function fixture(offset = -3, environment = "live") {
  // The ordinary reservation RPC prevents dates in the past. Seed a just-started historical
  // row only in this isolated db; enable every trigger before exercising room operations.
  await db.exec("ALTER TABLE public.bookings DISABLE TRIGGER USER");
  try {
    await db.query(
      `WITH fixture AS (SELECT (clock_timestamp() AT TIME ZONE 'Asia/Seoul') + make_interval(mins=>$1) at_time)
       INSERT INTO public.bookings(id,user_id,tarotist_id,booking_date,booking_time,price,duration_min,party_size,status,payment_environment,payment_status,paid_at)
       SELECT $2,$3,$4,at_time::date,at_time::time,30000,30,1,'confirmed',$5,'paid',now()-interval '1 hour' FROM fixture`,
      [offset, id, guest, IDS.tarotistId, environment],
    );
  } finally {
    await db.exec("ALTER TABLE public.bookings ENABLE TRIGGER USER");
  }
}
async function start() {
  await fixture();
  await room(guest, "join");
  return room(teacher, "join");
}
beforeAll(async () => {
  db = await createBookingDb();
  for (const migration of [
    "20261026010000_payment_sandbox.sql",
    "20261026020000_availability_customer_blocks.sql",
    "20261026030000_reviews_presence_rankings.sql",
    "20261027010000_rank_cache_safeupdate.sql",
  ])
    await db.exec(migrationSql(migration));
  const notification = migrationSql("20261028020000_reference_replies_notifications.sql");
  await db.exec(
    notification.slice(
      notification.indexOf("ALTER TABLE public.notifications ADD COLUMN event_key"),
      notification.indexOf("-- Closed vocabulary"),
    ),
  );
  for (const migration of [
    "20261029070000_reference_counselor_subscriptions.sql",
    "20261130010000_counselor_booking_option.sql",
    "20261224010000_consultation_rooms.sql",
  ])
    await db.exec(migrationSql(migration));
}, 60000);
beforeEach(async () => {
  await db.exec("TRUNCATE public.bookings CASCADE");
  id = randomUUID();
});
afterAll(async () => {
  await db?.close();
});

describe("scheduled consultations, real migrations and caller permissions", () => {
  it("follows the deposit, upcoming and cancellation transitions without early access", async () => {
    await seedBooking(db, { id });
    expect(await room(guest, "join")).toMatchObject({ stage: "unpaid", joined: false });
    await asUser(
      db,
      guest,
      `SELECT * FROM public.report_booking_deposit('${id}','합성 고객',NULL)`,
    );
    expect(await room(teacher, "join")).toMatchObject({
      mode: "scheduled",
      role: "teacher",
      stage: "upcoming",
      joined: false,
    });
    await expect(room(guest, "send", { body: "미리 전송" })).rejects.toThrow("INACTIVE");
    await asUser(db, guest, `SELECT * FROM public.cancel_booking('${id}')`);
    expect((await room(teacher)).stage).toBe("cancelled");
    expect((await room(guest, "join")).joined).toBe(false);
    const notices = await db.query(
      "SELECT destination FROM public.notifications WHERE user_id=$1 AND destination='/counselor-dashboard'",
      [teacher],
    );
    expect(notices.rows.length).toBeGreaterThanOrEqual(3);
  });
  it("never trusts claimed identity, admin access or a non-participant for a private room", async () => {
    await start();
    await room(guest, "send", { body: "안녕하세요" });
    for (const uid of [null, IDS.admin, IDS.ops, IDS.unrelatedTarotist, IDS.customerB]) {
      await expect(room(uid)).rejects.toThrow();
    }
    await expect(room(guest, "read", { as: teacher })).rejects.toThrow("AUTH");
    await expect(asUser(db, guest, "SELECT * FROM private.consult_texts")).rejects.toThrow();
    expect(
      (await asUser(db, IDS.customerB, "SELECT * FROM public.consult_signals")).rows,
    ).toHaveLength(0);
    const rows = (await asUser(db, teacher, "SELECT * FROM public.consult_signals")).rows;
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0] as object).sort()).toEqual(["booking_id", "revision"]);
    await expect(
      asUser(db, teacher, "UPDATE public.consult_signals SET revision=99"),
    ).rejects.toThrow();
  });
  it("revokes access if a profile changes hands after the room opened", async () => {
    await start();
    await room(guest, "send", { body: "비공개 내용" });
    await db.query("UPDATE public.tarotists SET user_id=$1 WHERE id=$2", [
      IDS.customerB,
      IDS.tarotistId,
    ]);
    try {
      for (const uid of [teacher, IDS.customerB, guest]) {
        await expect(room(uid)).rejects.toThrow("AUTH");
        const signals = await asUser(db, uid, "SELECT * FROM public.consult_signals");
        expect(signals.rows).toHaveLength(0);
      }
    } finally {
      await db.query("UPDATE public.tarotists SET user_id=$1 WHERE id=$2", [
        teacher,
        IDS.tarotistId,
      ]);
    }
  });
  it("requires both arrivals and keeps send idempotency scoped to the author", async () => {
    await fixture();
    expect(await room(guest, "join")).toMatchObject({
      stage: "waiting",
      joined: true,
      peerJoined: false,
    });
    expect(await room(guest, "join")).toMatchObject({ stage: "waiting", peerJoined: false });
    await expect(room(guest, "send", { body: "시작 전" })).rejects.toThrow("INACTIVE");
    expect(await room(teacher, "join")).toMatchObject({
      stage: "active",
      joined: true,
      peerJoined: true,
      role: "teacher",
    });
    const nonce = randomUUID();
    const first = { nonce, body: "  상담 내용  " };
    expect((await room(guest, "send", first)).messages).toMatchObject([
      { seq: 1, mine: true, body: "상담 내용", nonce },
    ]);
    expect((await room(guest, "send", first)).messages).toHaveLength(1);
    await expect(room(guest, "send", { nonce, body: "다른 메시지" })).rejects.toThrow("NONCE");
    expect((await room(teacher, "send", { nonce, body: "답장" })).messages).toMatchObject([
      { seq: 1, mine: false },
      { seq: 2, mine: true },
    ]);
    await room(teacher, "seen", { seen: 2 });
    await room(teacher, "seen", { seen: 1 });
    await room(teacher, "seen", { seen: 100 });
    expect(await room(guest, "read", { after: 1 })).toMatchObject({
      peerSeen: 2,
      messages: [{ seq: 2, mine: false, body: "답장" }],
    });
    expect((await room(guest, "read", { after: 2 })).messages).toEqual([]);
  });
  it("validates message length, rate and paging without duplicate or hidden tails", async () => {
    await start();
    for (const body of ["", "    ", "\t\n", "a".repeat(2001)])
      await expect(room(guest, "send", { body })).rejects.toThrow("INVALID");
    for (let seq = 1; seq <= 30; seq++)
      await room(guest, "send", { body: "문의 " + seq, after: seq - 1 });
    await expect(room(guest, "send", { body: "초과" })).rejects.toThrow("LIMIT");
    // Move only synthetic timestamps while exercising the real rate window each time.
    for (let seq = 31; seq <= 81; seq++) {
      if (seq === 31 || seq === 61)
        await db.query(
          "UPDATE private.consult_texts SET sent_at=now()-interval '1 minute' WHERE booking_id=$1",
          [id],
        );
      await room(guest, "send", { body: "문의 " + seq, after: seq - 1 });
    }
    const page = await room(teacher);
    expect(page.hasMore).toBe(true);
    expect(page.messages).toHaveLength(80);
    expect(await room(teacher, "read", { after: 80 })).toMatchObject({
      hasMore: false,
      messages: [{ seq: 81, body: "문의 81" }],
    });
  });
  it("blocks direct early completion and allows only a joined teacher to finish once", async () => {
    await start();
    await expect(oldFinish(teacher)).rejects.toThrow(/end time/);
    await expect(room(guest, "finish")).rejects.toThrow("AUTH");
    await room(teacher, "send", { body: "마무리" });
    expect((await room(teacher, "finish")).stage).toBe("ended");
    const row = await booking();
    expect(row.status).toBe("completed");
    expect(row.completed_at).not.toBeNull();
    expect((await room(teacher, "finish")).stage).toBe("ended");
    expect(await booking()).toEqual(row);
    expect(await room(guest)).toMatchObject({ stage: "ended", messages: [{ body: "마무리" }] });
    await expect(room(teacher, "send", { body: "종료 후" })).rejects.toThrow("INACTIVE");
  });
  it.each(["participant", "sweep"])("closes an elapsed session by %s once", async (via) => {
    await start();
    await db.query(
      "UPDATE private.consult_sessions SET ends_at=now()-interval '1 second' WHERE booking_id=$1",
      [id],
    );
    if (via === "sweep") await db.exec("SELECT private.consult_sweep()");
    else expect((await room(guest)).stage).toBe("ended");
    expect((await booking()).status).toBe("completed");
    expect((await room(teacher)).stage).toBe("ended");
  });
  it("keeps the existing elapsed-only completion path for a booking without a chat session", async () => {
    await fixture(-60);
    expect((await room(teacher)).stage).toBe("ended");
    expect((await booking()).status).toBe("confirmed");
    await oldFinish(teacher);
    expect((await booking()).status).toBe("completed");
  });
  it("rejects a simulated payment and never creates a live room", async () => {
    await fixture(-3, "simulation");
    await expect(room(guest, "join")).rejects.toThrow("AUTH");
    expect((await db.query("SELECT * FROM private.consult_sessions")).rows).toEqual([]);
  });
});
