// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";

let db: PGlite;
const {
  customerA,
  customerB,
  tarotist,
  unrelatedTarotist,
  admin,
  ops,
  tarotistId,
  otherTarotistId,
  booking,
} = IDS;
const answers = { love: "한 달 동안 마음이 어떻게 달라졌는지 먼저 이야기해 볼까요?" };
const json = (value: unknown) => "'" + JSON.stringify(value).replaceAll("'", "''") + "'::jsonb";
async function call(actor: string | null, sql: string) {
  const result = await asUser(db, actor, "select public." + sql + " r");
  return (result.rows[0] as { r: unknown }).r;
}
const list = (ids = [tarotistId]) =>
  call(null, "list_voice_samples('{" + ids.join(",") + "}'::uuid[])");
const save = (actor: string | null, revision: number, value: unknown, who = actor ?? tarotist) =>
  call(actor, `manage_voice_samples('${who}','${tarotistId}',${revision},${json(value)})`);
const feedback = (actor: string, choice = "null", revision = 1) =>
  call(actor, `voice_match('${actor}','${booking}',${revision},${choice})`);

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
    "20261230030000_voice_samples.sql",
  ])
    await db.exec(migrationSql(migration));
}, 60000);
beforeEach(async () => {
  await db.exec("truncate table public.bookings,private.voice_samples cascade");
  await db.query("update public.tarotists set is_active=true,user_id=$1 where id=$2", [
    tarotist,
    tarotistId,
  ]);
});
afterAll(async () => {
  await db?.close();
});

// Isolated fixture only. Room joins and completion still run as restricted users.
async function attend() {
  await db.exec("alter table public.bookings disable trigger user");
  try {
    await db.query(
      `with fixture as (select (clock_timestamp() at time zone 'Asia/Seoul')-interval '1 minute' as moment)
 insert into public.bookings(id,user_id,tarotist_id,booking_date,booking_time,price,duration_min,party_size,status,payment_environment,payment_status,paid_at)
 select $1,$2,$3,moment::date,moment::time,30000,30,1,'confirmed','live','paid',now() from fixture`,
      [booking, customerA, tarotistId],
    );
  } finally {
    await db.exec("alter table public.bookings enable trigger user");
  }
  const room = (actor: string, action: string) =>
    call(actor, `consult_room('${actor}','${booking}','${action}',null,gen_random_uuid(),0,0)`);
  await room(customerA, "join");
  await room(tarotist, "join");
  await expect(feedback(customerA, "true")).rejects.toThrow("CHANGED");
  await room(tarotist, "finish");
}

describe("first replies and optional style match", () => {
  it("restricts writes, raw rows, forged actors and invalid inputs", async () => {
    expect(await list()).toEqual([]);
    await expect(save(null, 0, answers)).rejects.toThrow(/permission denied/);
    for (const person of [customerA, unrelatedTarotist, admin, ops])
      await expect(save(person, 0, answers)).rejects.toThrow("AUTH");
    await expect(save(customerA, 0, answers, tarotist)).rejects.toThrow("AUTH");
    for (const role of [null, customerA, admin, tarotist])
      for (const table of ["voice_samples", "voice_matches"])
        await expect(asUser(db, role, "select * from private." + table)).rejects.toThrow(
          /permission denied/,
        );
    for (const bad of [
      { other: answers.love },
      { love: 23 },
      { love: "너무 짧음" },
      { career: "가".repeat(161) },
      { friend: "홍보 https://site.test" },
      { love: "안내 010-1234-5678" },
    ])
      await expect(save(tarotist, 0, bad)).rejects.toThrow("INVALID");
    await expect(list(Array(4).fill(tarotistId))).rejects.toThrow("INVALID");
  });
  it("returns only current, active, published samples, with withdrawal and stale-write protection", async () => {
    const state = {
      actorId: tarotist,
      counselorId: tarotistId,
      canWrite: true,
      revision: 1,
      answers,
    };
    expect(await save(tarotist, 0, answers)).toEqual(state);
    expect(await save(tarotist, 0, answers)).toEqual(state);
    await expect(save(tarotist, 0, {})).rejects.toThrow("CHANGED");
    expect(await list([otherTarotistId, tarotistId])).toEqual([
      { counselorId: tarotistId, answers, summary: null },
    ]);
    await db.query("update public.tarotists set is_active=false where id=$1", [tarotistId]);
    expect(await list()).toEqual([]);
    await db.query("update public.tarotists set is_active=true,user_id=$1 where id=$2", [
      unrelatedTarotist,
      tarotistId,
    ]);
    expect(await list()).toEqual([]);
    await expect(save(tarotist, 1, answers)).rejects.toThrow("AUTH");
    expect(await save(unrelatedTarotist, 1, answers)).toMatchObject({ revision: 2 });
    expect(await save(admin, 2, {})).toMatchObject({ canWrite: false, answers: {}, revision: 3 });
    expect(await list()).toEqual([]);
  });
  it("allows one optional vote per attended session, never reveals one person's choice", async () => {
    await save(tarotist, 0, answers);
    await attend();
    expect(await feedback(customerA)).toMatchObject({ state: "ready", revision: 1 });
    for (const who of [customerB, admin, tarotist])
      await expect(feedback(who, "true")).rejects.toThrow("CHANGED");
    await expect(
      call(customerB, `voice_match('${customerA}','${booking}',1,true)`),
    ).rejects.toThrow("AUTH");
    await expect(feedback(customerA, "true", 0)).rejects.toThrow("CHANGED");
    const response = await feedback(customerA, "false");
    expect(response).toEqual({
      actorId: customerA,
      bookingId: booking,
      state: "done",
      revision: 1,
    });
    expect(await feedback(customerA, "false")).toEqual(response);
    await expect(feedback(customerA, "true")).rejects.toThrow("CHANGED");
    expect(await list()).toEqual([{ counselorId: tarotistId, answers, summary: null }]);
    await save(tarotist, 1, { career: answers.love });
    expect(await feedback(customerA)).toMatchObject({ state: "unavailable" });
    await expect(feedback(customerA, "true", 2)).rejects.toThrow("CHANGED");
  });

  it("publishes no count until five distinct customers respond and resets on a new revision", async () => {
    await save(tarotist, 0, answers);
    // Historical payments for the aggregate projection only. No external identities or transfers.
    await db.exec("alter table public.bookings disable trigger user");
    try {
      await db.exec(`
      insert into auth.users(id,email)
        select ('90000000-0000-4000-8000-00000000000'||i)::uuid,
          'synthetic-vote-'||i||'@example.invalid' from generate_series(1,5) i;
      insert into public.bookings(id,user_id,tarotist_id,booking_date,booking_time,price,duration_min,party_size,status,payment_environment,payment_status,paid_at)
        select gen_random_uuid(), ('90000000-0000-4000-8000-00000000000'||least(i,5))::uuid,
          '${tarotistId}',current_date-i,'10:00',30000,30,1,'completed','live','paid',now()-interval '1 day'
        from generate_series(1,6) i;
      insert into private.voice_matches(booking,customer,counselor,revision,matches,recorded_at)
        select id,user_id,tarotist_id,1,booking_date <> current_date-1,booking_date
        from public.bookings where booking_date < current_date-1;`);
    } finally {
      await db.exec("alter table public.bookings enable trigger user");
    }
    expect(await list()).toEqual([{ counselorId: tarotistId, answers, summary: null }]);
    await db.exec(`insert into private.voice_matches(booking,customer,counselor,revision,matches)
      select id,user_id,tarotist_id,1,false from public.bookings where booking_date=current_date-1`);
    expect(await list()).toEqual([
      { counselorId: tarotistId, answers, summary: { matched: 4, total: 5 } },
    ]);
    await save(tarotist, 1, { career: answers.love });
    expect(await list()).toMatchObject([{ summary: null }]);
  });
});
