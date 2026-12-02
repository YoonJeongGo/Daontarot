import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";

let db: PGlite;
let room: string;
type Quote = {
  id: string;
  status: string;
  title: string;
  amount: number;
  includesRitual: boolean;
  decidedAt: string | null;
};
async function call<T>(actor: string, query: string) {
  const row = (await asUser(db, actor, "SELECT " + query + " AS result")).rows[0] as { result: T };
  return row.result;
}
const list = (actor: string, page = 1) =>
  call<{ total: number; items: Quote[] }>(actor, `public.inquiry_quote_list('${room}',${page})`);
const offer = (id: string, amount = 12345, actor = IDS.tarotist) =>
  call<Quote>(
    actor,
    `public.inquiry_quote_offer('${room}','${id}','예시','제공 범위',${amount},true)`,
  );
const decide = (actor: string, id: string, status: string) =>
  call<Quote>(actor, `public.inquiry_quote_decide('${room}','${id}','${status}')`);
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
    "20261130060000_counselor_inquiry_quote_rooms.sql",
  ])
    await db.exec(migrationSql(file));
}, 60000);
beforeEach(async () => {
  await db.exec("TRUNCATE private.inquiry_rooms CASCADE");
  const result = await call<{ room: { id: string } }>(
    IDS.customerA,
    `public.open_inquiry_room('${IDS.tarotistId}')`,
  );
  room = result.room.id;
});
const enable = () => db.query("INSERT INTO private.inquiry_quote_rooms VALUES ($1)", [room]);
afterAll(async () => {
  await db?.close();
});
describe("participant service quotations without any billing", () => {
  it("returns each currently enabled owned room with the counselor's latest offer once", async () => {
    const rooms = (actor: string, page = 1) =>
      call<{
        actorId: string;
        page: number;
        total: number;
        items: { roomId: string; title: string }[];
      }>(actor, `public.counselor_inquiry_quote_rooms('${IDS.tarotistId}',${page})`);
    await enable();
    expect((await rooms(IDS.tarotist)).items).toEqual([]);
    await offer(randomUUID());
    await call(
      IDS.tarotist,
      `public.inquiry_quote_offer('${room}','${randomUUID()}','최근 제안','상담 내역',20000,false)`,
    );
    const second = await call<{ room: { id: string } }>(
      IDS.customerB,
      `public.open_inquiry_room('${IDS.tarotistId}')`,
    );
    await db.query("INSERT INTO private.inquiry_quote_rooms VALUES ($1)", [second.room.id]);
    await call(
      IDS.tarotist,
      `public.inquiry_quote_offer('${second.room.id}','${randomUUID()}','다른 문의방','제공 내용',15000,false)`,
    );
    const workspace = await rooms(IDS.tarotist, 20);
    expect(workspace).toMatchObject({
      actorId: IDS.tarotist,
      page: 1,
      total: 2,
      items: [
        { roomId: second.room.id, title: "다른 문의방" },
        { roomId: room, title: "최근 제안" },
      ],
    });
    for (const actor of [IDS.customerA, IDS.customerB, IDS.unrelatedTarotist, IDS.admin])
      await expect(rooms(actor)).rejects.toThrow("INQUIRY_FORBIDDEN");
    await expect(
      asUser(db, null, `SELECT public.counselor_inquiry_quote_rooms('${IDS.tarotistId}',1)`),
    ).rejects.toThrow();
    expect(
      (
        await call<{ items: unknown[] }>(
          IDS.unrelatedTarotist,
          `public.counselor_inquiry_quote_rooms('${IDS.otherTarotistId}',1)`,
        )
      ).items,
    ).toEqual([]);
    await db.query("DELETE FROM private.inquiry_quote_rooms WHERE room_id=$1", [second.room.id]);
    expect((await rooms(IDS.tarotist)).items.map((r) => r.roomId)).toEqual([room]);
  });
  it("keeps rooms disabled by default and makes the trial opt-in private", async () => {
    const result = await call<{ room: { serviceQuotesEnabled: boolean } }>(
      IDS.customerA,
      `public.get_inquiry_messages('${room}')`,
    );
    expect(result.room.serviceQuotesEnabled).toBe(false);
    await expect(list(IDS.customerA)).rejects.toThrow("QUOTE_DISABLED");
    await expect(offer(randomUUID())).rejects.toThrow("QUOTE_DISABLED");
    await expect(
      asUser(db, IDS.tarotist, `INSERT INTO private.inquiry_quote_rooms VALUES('${room}')`),
    ).rejects.toThrow();
    await enable();
    const page = await call<{ room: { serviceQuotesEnabled: boolean } }>(
      IDS.customerA,
      `public.get_inquiry_messages('${room}')`,
    );
    expect(page.room.serviceQuotesEnabled).toBe(true);
  });
  it("retains the original offer and one decision through lost replies, role checks and rereads", async () => {
    await enable();
    const request = randomUUID(),
      first = await offer(request);
    expect((await offer(request)).id).toBe(first.id);
    await expect(offer(request, 500)).rejects.toThrow("SUPPORT_REQUEST_CONFLICT");
    for (const actor of [IDS.customerA, IDS.tarotist]) {
      const response = await list(actor);
      expect(response.total).toBe(1);
      expect(response.items[0]).toMatchObject({
        id: first.id,
        title: "예시",
        amount: 12345,
        includesRitual: true,
        status: "offered",
      });
    }
    await expect(offer(randomUUID(), 300, IDS.customerA)).rejects.toThrow("INQUIRY_FORBIDDEN");
    await expect(offer(randomUUID(), 0)).rejects.toThrow("INQUIRY_INVALID");
    await expect(list(IDS.customerB)).rejects.toThrow("INQUIRY_FORBIDDEN");
    await expect(decide(IDS.tarotist, first.id, "accepted")).rejects.toThrow("INQUIRY_FORBIDDEN");
    await expect(decide(IDS.customerA, first.id, "withdrawn")).rejects.toThrow("INQUIRY_FORBIDDEN");
    await decide(IDS.customerA, first.id, "accepted");
    const decision = (await list(IDS.tarotist)).items[0].decidedAt;
    expect(decision).toBeTruthy();
    await decide(IDS.customerA, first.id, "accepted");
    expect((await list(IDS.customerA)).items[0].decidedAt).toBe(decision);
    await expect(decide(IDS.tarotist, first.id, "withdrawn")).rejects.toThrow("INQUIRY_CONFLICT");
    expect(await offer(request)).toMatchObject({ id: first.id, status: "accepted" });
    expect((await db.query("SELECT count(*)::int n FROM public.bookings")).rows[0]).toEqual({
      n: 0,
    });
  });
  it("supports decline and withdrawal, leaves historical terms readable and keeps other rooms separate", async () => {
    await enable();
    const a = await offer(randomUUID()),
      b = await offer(randomUUID());
    await decide(IDS.customerA, a.id, "declined");
    await decide(IDS.tarotist, b.id, "withdrawn");
    const other = await call<{ room: { id: string } }>(
      IDS.customerB,
      `public.open_inquiry_room('${IDS.tarotistId}')`,
    );
    await db.query("INSERT INTO private.inquiry_quote_rooms VALUES ($1)", [other.room.id]);
    await expect(
      call(IDS.customerB, `public.inquiry_quote_decide('${other.room.id}','${a.id}','accepted')`),
    ).rejects.toThrow("INQUIRY_FORBIDDEN");
    expect((await list(IDS.customerA)).items.map((q) => q.status)).toEqual([
      "withdrawn",
      "declined",
    ]);
    expect(
      (
        await db.query(
          "SELECT count(*)::int AS n FROM private.inquiry_service_quotes WHERE decided_by IS NOT NULL",
        )
      ).rows,
    ).toEqual([{ n: 2 }]);
  });
  it("allows the offering counselor to record a non-billing request only after acceptance", async () => {
    await enable();
    const q = await offer(randomUUID());
    const request = (actor: string) =>
      call<{ requestedAt: string }>(actor, `public.inquiry_quote_request('${room}','${q.id}')`);
    await expect(request(IDS.tarotist)).rejects.toThrow("INQUIRY_CONFLICT");
    await decide(IDS.customerA, q.id, "accepted");
    await expect(request(IDS.customerA)).rejects.toThrow("INQUIRY_FORBIDDEN");
    const first = await request(IDS.tarotist);
    expect(await request(IDS.tarotist)).toEqual(first);
    expect((await list(IDS.customerA)).items[0]).toMatchObject({
      status: "accepted",
      requestedAt: first.requestedAt,
    });
    expect((await db.query("SELECT count(*)::int AS n FROM public.bookings")).rows).toEqual([
      { n: 0 },
    ]);
  });
});
