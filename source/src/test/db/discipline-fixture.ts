import { randomUUID } from "node:crypto";
import { beforeAll, afterAll, beforeEach } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";
const { tarotist: T, tarotistId: C } = IDS;
export const quote = (v: unknown) =>
  v == null ? "NULL" : "'" + String(v).replaceAll("'", "''") + "'";

// Base verifies migration 1 by itself. Full verifies the chat trial calendar and migrations 1 through 4 in deployment order.
export function createDisciplineFixture(mode: "base" | "full") {
  let db: PGlite;
  const lease = randomUUID();
  async function exec<R = Record<string, unknown>>(user: string, query: string): Promise<R> {
    const result = await asUser(db, user, "SELECT " + query + " AS r");
    return (result.rows[0] as { r: R }).r;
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
    return exec<State>(
      who,
      `instant_consult('${who}','${cmd}',${quote(c)},${quote(id)},'${lease}',${price})`,
    );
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
      ...(mode === "full" ? ["20261201050000_chat_trial_appointments.sql"] : []),
      "20261224010000_consultation_rooms.sql",
      "20261224020000_consult_calls.sql",
      "20261224040000_teacher_inbox.sql",
      "20261225010000_teacher_discipline.sql",
      ...(mode === "full"
        ? [
            "20261225020000_consult_misses.sql",
            "20261225030000_moderation_directory.sql",
            "20261225040000_instant_trial_availability.sql",
          ]
        : []),
    ])
      await db.exec(migrationSql(file));
    await db.exec("UPDATE public.profiles SET phone='010-0000-0000'");
  }, 60000);
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    await db.exec(
      "TRUNCATE private.teacher_discipline_events, public.notifications, private.inquiry_rooms,private.instant_desks,private.instant_requests,public.bookings, public.tarotist_customer_blocks CASCADE",
    );
    if (mode === "full")
      await db.exec("TRUNCATE private.customer_discipline_events,private.chat_trial_calendar");
    await queue(T, "open");
  });

  return {
    get db() {
      return db;
    },
    exec,
    queue,
    room,
    lease,
  };
}
