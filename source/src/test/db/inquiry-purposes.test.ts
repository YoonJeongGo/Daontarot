// In-memory SQL/Auth substitutes only; root owns actual Auth and local service verification.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql, seedBooking } from "./booking-db";
import type { InquiryRoom } from "@/lib/inquiry-chat";
type Purpose = { kind: string; bookingId: string | null; revision: number; updatedAt: string };
type Result = {
  actorId: string;
  room: InquiryRoom & { purpose: Purpose | null };
  purpose: Purpose | null;
  created?: boolean;
  replayed?: boolean;
};
let db: PGlite;
const q = (v: string | null) => (v === null ? "NULL" : "'" + v.replaceAll("'", "''") + "'");
async function rpc<T>(actor: string | null, sql: string): Promise<T> {
  return ((await asUser(db, actor, `SELECT ${sql} result`)).rows[0] as { result: T }).result;
}
const open = (
  kind = "usage",
  booking: string | null = null,
  request: string = randomUUID(),
  counselor = IDS.tarotistId,
  actor: string | null = IDS.customerA,
) =>
  rpc<Result>(
    actor,
    `public.open_inquiry_room_with_purpose(${q(counselor)},${q(kind)},${q(booking)},${q(request)})`,
  );
const update = (
  room: string,
  kind: string,
  revision: number,
  booking: string | null = null,
  request: string = randomUUID(),
  actor: string | null = IDS.customerA,
) =>
  rpc<Result>(
    actor,
    `public.update_inquiry_purpose(${q(room)},${q(kind)},${q(booking)},${revision},${q(request)})`,
  );
const detail = (room: string, actor = IDS.customerA) =>
  rpc<{ room: Result["room"]; messages: unknown[] }>(
    actor,
    `public.get_inquiry_messages(${q(room)})`,
  );
beforeAll(async () => {
  db = await createBookingDb();
  for (const file of [
    "20261026010000_payment_sandbox.sql",
    "20261026020000_availability_customer_blocks.sql",
    "20261027030000_reference_support.sql",
    "20261027040000_reference_support_guards.sql",
    "20261027090000_reference_inquiry_chat.sql",
    "20261029050000_reference_inquiry_inbox.sql",
    "20261029060000_reference_inquiry_purposes.sql",
    "20261130020000_inquiry_service_quotes.sql",
    "20261130030000_inquiry_addon_purpose.sql",
  ])
    await db.exec(migrationSql(file));
}, 60000);
beforeEach(async () => {
  await db.exec("TRUNCATE private.inquiry_rooms,public.bookings,private.support_requests CASCADE");
  await db.query("UPDATE public.tarotists SET user_id=$1 WHERE id=$2", [
    IDS.tarotist,
    IDS.tarotistId,
  ]);
});
afterAll(async () => {
  await db?.close();
});
describe("explicit inquiry purposes and current-permission retries", () => {
  it("records an add-on question without enrolling a room in test quotes or replacing its linked booking on re-entry", async () => {
    const own = await seedBooking(db);
    const first = await open("addon_service", own);
    expect(first).toMatchObject({
      created: true,
      purpose: { kind: "addon_service", bookingId: own, revision: 1 },
      room: { serviceQuotesEnabled: false },
    });
    expect((await open("usage")).purpose).toEqual(first.purpose);
    await update(first.room.id, "other", 1, own);
    const changed = await update(first.room.id, "addon_service", 2, own);
    expect((await detail(first.room.id, IDS.tarotist)).room.purpose).toEqual(changed.purpose);
    await expect(
      update(first.room.id, "addon_service", 3, own, randomUUID(), IDS.customerB),
    ).rejects.toThrow(/INQUIRY_FORBIDDEN/);
    expect((await db.query("SELECT * FROM private.inquiry_quote_rooms")).rows).toHaveLength(0);
  });
  it("saves an explicitly selected new-room purpose and lets both original participants reread it", async () => {
    const result = await open("booking_availability");
    expect(result).toMatchObject({
      actorId: IDS.customerA,
      created: true,
      replayed: false,
      purpose: { kind: "booking_availability", bookingId: null, revision: 1 },
    });
    expect(result.room.purpose).toEqual(result.purpose);
    expect((await detail(result.room.id, IDS.tarotist)).room.purpose).toEqual(result.purpose);
    const list = await rpc<{ items: Result["room"][] }>(
      IDS.tarotist,
      "public.list_inquiry_rooms_by_status('', 'all', 1)",
    );
    expect(list.items[0].purpose).toEqual(result.purpose);
    expect((await db.query("SELECT * FROM private.inquiry_messages")).rows).toHaveLength(0);
    expect((await db.query("SELECT * FROM private.inquiry_purpose_audit")).rows).toHaveLength(1);
  });
  it("does not invent a purpose for legacy rooms or overwrite an existing purpose when entering again", async () => {
    const legacy = await rpc<{ room: Result["room"] }>(
      IDS.customerA,
      `public.open_inquiry_room('${IDS.tarotistId}')`,
    );
    expect(legacy.room.purpose).toBe(null);
    const entered = await open("phone_availability");
    expect(entered).toMatchObject({ created: false, purpose: null });
    expect((await db.query("SELECT * FROM private.inquiry_purpose_audit")).rows).toHaveLength(0);
    const explicit = await update(legacy.room.id, "phone_availability", 0);
    expect(explicit.purpose).toMatchObject({ kind: "phone_availability", revision: 1 });
    const again = await open("visit_availability");
    expect(again).toMatchObject({
      created: false,
      purpose: { kind: "phone_availability", revision: 1 },
    });
  });
  it("preserves one room/audit/event across identical opening retries and rejects payload substitution", async () => {
    const request = randomUUID(),
      first = await open("usage", null, request),
      retry = await open("usage", null, request);
    expect(retry).toMatchObject({
      created: true,
      replayed: true,
      room: { id: first.room.id },
      purpose: first.purpose,
    });
    expect((await db.query("SELECT * FROM private.inquiry_rooms")).rows).toHaveLength(1);
    expect((await db.query("SELECT * FROM private.inquiry_purpose_audit")).rows).toHaveLength(1);
    expect(
      (await db.query("SELECT * FROM public.inquiry_events WHERE kind='purpose'")).rows,
    ).toHaveLength(1);
    await expect(open("other", null, request)).rejects.toThrow(/SUPPORT_REQUEST_CONFLICT/);
  });
  it("compares revisions, ignores duplicate successful updates and avoids no-op audit/event writes", async () => {
    const first = await open(),
      request = randomUUID();
    const changed = await update(first.room.id, "booking_change", 1, null, request);
    expect(changed.purpose).toMatchObject({ kind: "booking_change", revision: 2 });
    const retry = await update(first.room.id, "booking_change", 1, null, request);
    expect(retry).toMatchObject({ replayed: true, purpose: changed.purpose });
    await expect(update(first.room.id, "other", 1)).rejects.toThrow(/INQUIRY_CONFLICT/);
    await expect(update(first.room.id, "other", 1, null, request)).rejects.toThrow(
      /SUPPORT_REQUEST_CONFLICT/,
    );
    expect((await update(first.room.id, "booking_change", 2)).purpose?.revision).toBe(2);
    expect((await db.query("SELECT * FROM private.inquiry_purpose_audit")).rows).toHaveLength(2);
    expect(
      (await db.query("SELECT * FROM public.inquiry_events WHERE kind='purpose'")).rows,
    ).toHaveLength(2);
  });
  it("validates optional selected booking ownership and counselor relation without requiring a booking for general questions", async () => {
    const own = await seedBooking(db),
      otherUser = await seedBooking(db, {
        id: randomUUID(),
        user_id: IDS.customerB,
        booking_time: "11:00",
      }),
      otherCounselor = await seedBooking(db, {
        id: randomUUID(),
        tarotist_id: IDS.otherTarotistId,
      });
    await expect(open("booking_change", otherUser)).rejects.toThrow(/INQUIRY_FORBIDDEN/);
    await expect(open("booking_change", otherCounselor)).rejects.toThrow(/INQUIRY_FORBIDDEN/);
    const first = await open("booking_change", own);
    expect(first.purpose?.bookingId).toBe(own);
    await expect(update(first.room.id, "usage", 1, otherUser)).rejects.toThrow(/INQUIRY_FORBIDDEN/);
    expect((await update(first.room.id, "booking_change", 1, null)).purpose).toMatchObject({
      kind: "booking_change",
      bookingId: null,
      revision: 2,
    });
  });
  it("recomputes cached response metadata after newer edits and loss of booking access", async () => {
    const booking = await seedBooking(db),
      openRequest = randomUUID(),
      first = await open("booking_change", booking, openRequest),
      updateRequest = randomUUID();
    await update(first.room.id, "usage", 1, booking, updateRequest);
    await update(first.room.id, "other", 2, booking);
    await db.query("UPDATE public.bookings SET user_id=$1 WHERE id=$2", [IDS.customerB, booking]);
    const opened = await open("booking_change", booking, openRequest),
      updated = await update(first.room.id, "usage", 1, booking, updateRequest);
    for (const result of [opened, updated]) {
      expect(result.purpose).toMatchObject({ kind: "other", bookingId: null, revision: 3 });
      expect(result.room.bookingIds).toEqual([]);
      expect(JSON.stringify(result)).not.toContain(booking);
    }
    const cached = await db.query<{ response: Record<string, unknown> }>(
      "SELECT response FROM private.support_requests WHERE operation IN('inquiry_open_purpose','inquiry_update_purpose')",
    );
    for (const row of cached.rows) {
      expect(
        Object.keys(row.response).every((k) => ["roomId", "created", "revision"].includes(k)),
      ).toBe(true);
      expect(JSON.stringify(row.response)).not.toContain(booking);
    }
    expect((await db.query("SELECT * FROM private.inquiry_purpose_audit")).rows).toHaveLength(3);
  });
  it("preserves the original conversation and purpose while hiding linked booking after counselor account relinking", async () => {
    const booking = await seedBooking(db),
      first = await open("booking_change", booking);
    await rpc(
      IDS.customerA,
      `public.send_inquiry_message('${first.room.id}','원래 합성 대화','${randomUUID()}')`,
    );
    await db.query("UPDATE public.tarotists SET user_id=$1 WHERE id=$2", [
      IDS.unrelatedTarotist,
      IDS.tarotistId,
    ]);
    const old = await detail(first.room.id, IDS.tarotist);
    expect(old.room).toMatchObject({
      canSend: false,
      purpose: { kind: "booking_change", bookingId: null, revision: 1 },
    });
    expect(old.messages).toHaveLength(1);
    await expect(update(first.room.id, "other", 1)).rejects.toThrow(/INQUIRY_COUNSELOR_CHANGED/);
    await expect(detail(first.room.id, IDS.unrelatedTarotist)).rejects.toThrow(/INQUIRY_FORBIDDEN/);
  });
  it("allows only the original customer to change a purpose and respects message restrictions", async () => {
    const first = await open();
    for (const actor of [IDS.tarotist, IDS.unrelatedTarotist, IDS.customerB, IDS.admin, IDS.ops])
      await expect(update(first.room.id, "other", 1, null, randomUUID(), actor)).rejects.toThrow(
        /INQUIRY_FORBIDDEN/,
      );
    await rpc(IDS.tarotist, `public.restrict_inquiry_peer('${first.room.id}',true,'합성 제한',0)`);
    await expect(update(first.room.id, "other", 1)).rejects.toThrow(/INQUIRY_SEND_RESTRICTED/);
    expect((await detail(first.room.id)).room.purpose?.kind).toBe("usage");
    await rpc(IDS.tarotist, `public.restrict_inquiry_peer('${first.room.id}',false,'합성 해제',1)`);
    expect((await update(first.room.id, "other", 1)).purpose?.kind).toBe("other");
  });
  it("keeps purpose events redacted and private to conversation members without changing message or unread counts", async () => {
    const first = await open("phone_availability");
    await update(first.room.id, "visit_availability", 1);
    const rows = (
      await asUser(db, IDS.tarotist, "SELECT * FROM public.inquiry_events WHERE kind='purpose'")
    ).rows as Record<string, unknown>[];
    expect(rows).toHaveLength(2);
    expect(Object.keys(rows[0]).sort()).toEqual(
      ["id", "room_id", "message_seq", "kind", "created_at"].sort(),
    );
    expect(JSON.stringify(rows)).not.toMatch(
      /phone_availability|visit_availability|bookingId|actor_id|customer_id/,
    );
    expect((await detail(first.room.id)).room).toMatchObject({ lastSeq: 0, unreadCount: 0 });
    for (const actor of [IDS.customerB, IDS.unrelatedTarotist, IDS.admin, IDS.ops])
      expect(
        (await asUser(db, actor, "SELECT * FROM public.inquiry_events WHERE kind='purpose'")).rows,
      ).toEqual([]);
    expect((await db.query("SELECT * FROM public.bookings")).rows).toHaveLength(0);
  });
  it("enforces input/table/RPC rights and keeps successful retries available after the purpose change rate cap", async () => {
    await expect(open("unsupported_method")).rejects.toThrow(/INQUIRY_INVALID/);
    await expect(open("usage", null, randomUUID(), IDS.tarotistId, null)).rejects.toThrow(
      /permission denied/,
    );
    const first = await open();
    let lastRequest = "",
      lastKind = "";
    for (let revision = 1; revision < 20; revision++) {
      lastRequest = randomUUID();
      lastKind = revision % 2 ? "other" : "usage";
      await update(first.room.id, lastKind, revision, null, lastRequest);
    }
    await expect(update(first.room.id, "usage", 20)).rejects.toThrow(/INQUIRY_RATE_LIMIT/);
    expect((await update(first.room.id, lastKind, 19, null, lastRequest)).purpose?.revision).toBe(
      20,
    );
    for (const actor of [IDS.customerA, IDS.tarotist, IDS.admin])
      for (const table of ["inquiry_purposes", "inquiry_purpose_audit"])
        await expect(asUser(db, actor, `SELECT * FROM private.${table}`)).rejects.toThrow(
          /permission denied/,
        );
    for (const signature of [
      "public.open_inquiry_room_with_purpose(uuid,text,uuid,uuid)",
      "public.update_inquiry_purpose(uuid,text,uuid,integer,uuid)",
      "private.inquiry_purpose_json(uuid,uuid)",
    ]) {
      expect(
        (
          await db.query<{ allowed: boolean }>(
            "SELECT has_function_privilege('service_role',$1,'EXECUTE') allowed",
            [signature],
          )
        ).rows[0].allowed,
      ).toBe(false);
    }
  });
});
