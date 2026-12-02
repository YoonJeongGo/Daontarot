// PGlite subset: Auth and Realtime service execution are verified separately.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql, seedBooking } from "./booking-db";
import {
  inquiryInboxResponseSchema,
  type InquiryRoom,
  type InquiryPage,
  type InquiryRestriction,
} from "@/lib/inquiry-chat";
type Status = "inquiry" | "pending" | "confirmed" | "completed" | "cancelled";
type Inbox = {
  actorId: string;
  query: string;
  status: string;
  items: (InquiryRoom & {
    inboxStatus: Status;
    representativeBooking: null | { id: string; status: string; scheduledAt: string };
  })[];
  counts: Record<Status | "all", number>;
  total: number;
  page: number;
  size: number;
};
let db: PGlite, roomId: string;
const q = (v: string) => "'" + v.replaceAll("'", "''") + "'";
async function rpc<T>(actor: string | null, sql: string): Promise<T> {
  return ((await asUser(db, actor, `SELECT ${sql} result`)).rows[0] as { result: T }).result;
}
const inbox = (actor = IDS.customerA, status = "all", query = "", page = 1) =>
  rpc<Inbox>(actor, `public.list_inquiry_rooms_by_status(${q(query)},${q(status)},${page})`);
const open = async (actor = IDS.customerA, counselor = IDS.tarotistId) =>
  (await rpc<{ room: InquiryRoom }>(actor, `public.open_inquiry_room('${counselor}')`)).room.id;
const book = (overrides: Record<string, unknown> = {}) =>
  seedBooking(db, { id: randomUUID(), ...overrides });
const events = (actor = IDS.customerA) =>
  asUser(db, actor, "SELECT * FROM public.inquiry_events ORDER BY id");
beforeAll(async () => {
  db = await createBookingDb();
  for (const file of [
    "20261026010000_payment_sandbox.sql",
    "20261026020000_availability_customer_blocks.sql",
    "20261027090000_reference_inquiry_chat.sql",
    "20261029050000_reference_inquiry_inbox.sql",
    "20261029060000_reference_inquiry_purposes.sql",
  ])
    await db.exec(migrationSql(file));
}, 60000);
beforeEach(async () => {
  // Only this ephemeral subset fixture is reset; no official local service is used.
  await db.exec("TRUNCATE private.inquiry_rooms,public.bookings CASCADE");
  await db.query("UPDATE public.tarotists SET user_id=$1 WHERE id=$2", [
    IDS.tarotist,
    IDS.tarotistId,
  ]);
  roomId = await open();
});
afterAll(async () => {
  await db?.close();
});
describe("participant inquiry inbox SQL classifications and redacted events", () => {
  it("keeps own receive restriction independent from outgoing permission, without multiplying rooms or changing unread state", async () => {
    await open(IDS.customerA, IDS.otherTarotistId);
    await book({ status: "confirmed" });
    await rpc(
      IDS.tarotist,
      `public.send_inquiry_message('${roomId}','보존할 미읽음','${randomUUID()}')`,
    );
    const initial = await inbox();
    const stateBefore = (
      await db.query("SELECT * FROM private.inquiry_member_state ORDER BY room_id,user_id")
    ).rows;
    const customerBefore = initial.items.find((r) => r.id === roomId)!;
    expect(customerBefore).toMatchObject({
      peerRestrictedByMe: false,
      canSend: true,
      unreadCount: 1,
    });
    expect(inquiryInboxResponseSchema.safeParse(initial).success).toBe(true);

    const flags = async (actor: string, own: boolean, canSend: boolean) => {
      const response = await inbox(actor);
      expect(response.items.find((r) => r.id === roomId)).toMatchObject({
        peerRestrictedByMe: own,
        canSend,
      });
      expect(JSON.stringify(response)).not.toMatch(
        /비공개 고객 사유|비공개 상담사 사유|restrictionReason|authority/,
      );
    };
    await rpc(IDS.customerA, `public.restrict_inquiry_peer('${roomId}',true,'비공개 고객 사유',0)`);
    await flags(IDS.customerA, true, true);
    await flags(IDS.tarotist, false, false);
    await rpc(
      IDS.tarotist,
      `public.restrict_inquiry_peer('${roomId}',true,'비공개 상담사 사유',0)`,
    );
    await flags(IDS.customerA, true, false);
    await flags(IDS.tarotist, true, false);
    await rpc(
      IDS.customerA,
      `public.restrict_inquiry_peer('${roomId}',false,'내 수신 제한만 해제',1)`,
    );
    await flags(IDS.customerA, false, false);
    await flags(IDS.tarotist, true, true);

    const after = await inbox();
    expect(after.counts).toEqual(initial.counts);
    expect(after.total).toBe(initial.total);
    expect(after.items.map((r) => r.id)).toEqual(initial.items.map((r) => r.id));
    expect(after.items.find((r) => r.id === roomId)).toMatchObject({
      ...customerBefore,
      canSend: false,
    });
    expect(after.items.find((r) => r.id !== roomId)).toEqual(
      initial.items.find((r) => r.id !== roomId),
    );
    expect(
      (await db.query("SELECT * FROM private.inquiry_member_state ORDER BY room_id,user_id")).rows,
    ).toEqual(stateBefore);
    await expect(
      rpc(
        IDS.customerA,
        `public.send_inquiry_message('${roomId}','해제 후에도 상대 제한 유지','${randomUUID()}')`,
      ),
    ).rejects.toThrow(/INQUIRY_SEND_RESTRICTED/);
  });
  it("keeps admin restriction active when a participant releases their own receive restriction", async () => {
    await rpc(
      IDS.customerA,
      `public.send_inquiry_message('${roomId}','신고 대상 합성 메시지','${randomUUID()}')`,
    );
    const report = await rpc<{ reportId: string }>(
      IDS.tarotist,
      `public.report_inquiry_message('${roomId}',1,'harassment','합성 신고')`,
    );
    await rpc(
      IDS.admin,
      `public.review_inquiry_report('${report.reportId}','reviewed',1,true,0,'공개하지 않을 관리자 사유')`,
    );
    await rpc(IDS.tarotist, `public.restrict_inquiry_peer('${roomId}',true,'상담사 수신 제한',0)`);
    await rpc(
      IDS.tarotist,
      `public.restrict_inquiry_peer('${roomId}',false,'상담사 수신 제한만 해제',1)`,
    );
    const customer = await inbox();
    const counselor = await inbox(IDS.tarotist);
    expect(customer.items[0]).toMatchObject({ canSend: false, peerRestrictedByMe: false });
    expect(counselor.items[0]).toMatchObject({ canSend: true, peerRestrictedByMe: false });
    expect(customer.total).toBe(1);
    expect(counselor.total).toBe(1);
    expect(JSON.stringify([customer, counselor])).not.toContain("공개하지 않을 관리자 사유");
    await expect(
      rpc(
        IDS.customerA,
        `public.send_inquiry_message('${roomId}','관리자 제한 유지','${randomUUID()}')`,
      ),
    ).rejects.toThrow(/INQUIRY_SEND_RESTRICTED/);
    expect(
      (
        await db.query(
          "SELECT authority,active FROM private.inquiry_restrictions ORDER BY authority",
        )
      ).rows,
    ).toEqual([
      { authority: "admin", active: true },
      { authority: "participant", active: false },
    ]);
  });
  it("uses desired state plus revision CAS, not request receipt replay, after a simulated lost response", async () => {
    const command = `public.restrict_inquiry_peer('${roomId}',true,'첫 상태 저장',0)`;
    // Discarding this result simulates a response lost after DB commit. This is
    // not a transport fault or actual browser/network integration test.
    await rpc(IDS.customerA, command);
    await expect(rpc(IDS.customerA, command)).rejects.toThrow(/INQUIRY_CONFLICT/);
    expect(
      await rpc<InquiryRestriction>(
        IDS.customerA,
        `public.get_inquiry_peer_restriction('${roomId}')`,
      ),
    ).toMatchObject({
      actorId: IDS.customerA,
      restricted: true,
      reason: "첫 상태 저장",
      revision: 1,
    });
    await expect(
      rpc(IDS.customerA, `public.restrict_inquiry_peer('${roomId}',false,'오래된 화면 해제',0)`),
    ).rejects.toThrow(/INQUIRY_CONFLICT/);
    expect(
      (await db.query("SELECT count(*)::integer n FROM private.inquiry_moderation_audit")).rows,
    ).toEqual([{ n: 1 }]);
    expect((await events()).rows).toHaveLength(1);
    await rpc(IDS.customerA, `public.restrict_inquiry_peer('${roomId}',false,'재조회 후 해제',1)`);
    expect((await inbox()).items[0]).toMatchObject({ peerRestrictedByMe: false, canSend: true });
    expect(
      (await db.query("SELECT count(*)::integer n FROM private.inquiry_moderation_audit")).rows,
    ).toEqual([{ n: 2 }]);
  });
  it("never grants unrelated roles restriction detail/write access or private table access", async () => {
    await rpc(IDS.customerA, `public.restrict_inquiry_peer('${roomId}',true,'소유 사유',0)`);
    for (const actor of [IDS.customerB, IDS.unrelatedTarotist, IDS.admin, IDS.ops]) {
      await expect(rpc(actor, `public.get_inquiry_peer_restriction('${roomId}')`)).rejects.toThrow(
        /INQUIRY_FORBIDDEN/,
      );
      await expect(
        rpc(actor, `public.restrict_inquiry_peer('${roomId}',false,'무관한 호출',1)`),
      ).rejects.toThrow(/INQUIRY_FORBIDDEN/);
      expect((await inbox(actor)).total).toBe(0);
    }
    for (const actor of [null, IDS.customerA])
      await expect(asUser(db, actor, "SELECT * FROM private.inquiry_restrictions")).rejects.toThrow(
        /permission denied/,
      );
    for (const role of ["anon", "service_role"])
      for (const fn of [
        "public.get_inquiry_peer_restriction(uuid)",
        "public.restrict_inquiry_peer(uuid,boolean,text,integer)",
      ])
        expect(
          (
            await db.query<{ allowed: boolean }>(
              "SELECT has_function_privilege($1,$2,'EXECUTE') allowed",
              [role, fn],
            )
          ).rows[0].allowed,
        ).toBe(false);
    expect(
      await rpc<InquiryRestriction>(
        IDS.tarotist,
        `public.get_inquiry_peer_restriction('${roomId}')`,
      ),
    ).toMatchObject({
      actorId: IDS.tarotist,
      restricted: false,
      reason: "",
      revision: 0,
    });
  });
  it("keeps a booking-free room as inquiry and separates unread message counts from room counts", async () => {
    for (let n = 0; n < 3; n++)
      await rpc(
        IDS.tarotist,
        `public.send_inquiry_message('${roomId}',${q("합성 답변 " + n)},'${randomUUID()}')`,
      );
    const data = await inbox();
    expect(data).toMatchObject({
      actorId: IDS.customerA,
      total: 1,
      page: 1,
      size: 20,
      counts: { all: 1, inquiry: 1, pending: 0, confirmed: 0, completed: 0, cancelled: 0 },
    });
    expect(data.items[0]).toMatchObject({
      id: roomId,
      inboxStatus: "inquiry",
      representativeBooking: null,
      unreadCount: 3,
      bookingIds: [],
    });
    await rpc(IDS.customerA, `public.get_inquiry_messages('${roomId}')`);
    await rpc(IDS.customerA, `public.mark_inquiry_read('${roomId}',3)`);
    expect((await inbox()).items[0].unreadCount).toBe(0);
    expect((await inbox()).counts.all).toBe(1);
  });
  it("includes new same-pair bookings without explicit links and selects earliest confirmed over pending/completed/cancelled", async () => {
    const cancelled = await book({ status: "cancelled", booking_date: "2099-02-01" });
    const completed = await book({ status: "completed", booking_date: "2099-03-01" });
    const pending = await book({ booking_date: "2099-01-01" });
    const late = await book({ status: "confirmed", booking_date: "2099-05-01" });
    const early = await book({
      status: "confirmed",
      booking_date: "2099-04-01",
      booking_time: "09:00",
    });
    const data = await inbox();
    expect(data.total).toBe(1);
    expect(data.counts.confirmed).toBe(1);
    expect(data.items[0].inboxStatus).toBe("confirmed");
    expect(data.items[0].bookingIds.sort()).toEqual(
      [cancelled, completed, pending, late, early].sort(),
    );
    expect(data.items[0].representativeBooking).toMatchObject({ id: early, status: "confirmed" });
    expect(new Date(data.items[0].representativeBooking!.scheduledAt).toISOString()).toBe(
      "2099-04-01T00:00:00.000Z",
    );
    expect((await db.query("SELECT * FROM private.inquiry_room_bookings")).rows).toHaveLength(0);
  });
  it("selects earliest pending, then latest completed, then latest cancelled from stored status", async () => {
    const first = await book({ booking_date: "2099-04-01" }),
      later = await book({ booking_date: "2099-05-01" });
    const completed = await book({ status: "completed", booking_date: "2099-02-01" });
    const doneLater = await book({ status: "completed", booking_date: "2099-03-01" });
    expect((await inbox()).items[0].representativeBooking?.id).toBe(first);
    expect((await inbox()).items[0].inboxStatus).toBe("pending");
    await db.query("UPDATE public.bookings SET status='cancelled' WHERE id=ANY($1::uuid[])", [
      [first, later],
    ]);
    let data = await inbox();
    expect(data.items[0]).toMatchObject({
      inboxStatus: "completed",
      representativeBooking: { id: doneLater, status: "completed" },
    });
    await db.query("UPDATE public.bookings SET status='cancelled' WHERE id=ANY($1::uuid[])", [
      [completed, doneLater],
    ]);
    data = await inbox();
    expect(data.items[0]).toMatchObject({
      inboxStatus: "cancelled",
      representativeBooking: { id: later, status: "cancelled" },
    });
    // Future dates do not reinterpret persisted completed/cancelled status.
  });
  it("does not multiply room count for duplicate booking links or expose bookings of a different relationship", async () => {
    const own = await book();
    await rpc(IDS.customerA, `public.open_inquiry_room('${IDS.tarotistId}','${own}')`);
    await rpc(IDS.customerA, `public.open_inquiry_room('${IDS.tarotistId}','${own}')`);
    const otherCustomer = await book({
      user_id: IDS.customerB,
      booking_time: "11:00",
      status: "confirmed",
    });
    const otherCounselor = await book({ tarotist_id: IDS.otherTarotistId, status: "confirmed" });
    // Deliberate corrupt historical link fixtures must not bypass the current pair and access filter.
    await db.query(
      "INSERT INTO private.inquiry_room_bookings(room_id,booking_id) VALUES($1,$2),($1,$3)",
      [roomId, otherCustomer, otherCounselor],
    );
    const data = await inbox();
    expect(data.counts).toMatchObject({ all: 1, pending: 1, confirmed: 0 });
    expect(data.items[0].bookingIds).toEqual([own]);
    expect(JSON.stringify(data)).not.toContain(otherCustomer);
    expect(JSON.stringify(data)).not.toContain(otherCounselor);
  });
  it("retains past conversation but revokes booking IDs, classification and booking events from a relinked former counselor", async () => {
    const booking = await book();
    await rpc(IDS.customerA, `public.open_inquiry_room('${IDS.tarotistId}','${booking}')`);
    await rpc(
      IDS.customerA,
      `public.send_inquiry_message('${roomId}','보존할 합성 대화','${randomUUID()}')`,
    );
    expect((await inbox(IDS.tarotist)).items[0].inboxStatus).toBe("pending");
    await db.query("UPDATE public.tarotists SET user_id=$1 WHERE id=$2", [
      IDS.unrelatedTarotist,
      IDS.tarotistId,
    ]);
    const old = await inbox(IDS.tarotist);
    expect(old.items[0]).toMatchObject({
      inboxStatus: "inquiry",
      representativeBooking: null,
      bookingIds: [],
      canSend: false,
      lastMessagePreview: "보존할 합성 대화",
    });
    const detail = await rpc<InquiryPage>(IDS.tarotist, `public.get_inquiry_messages('${roomId}')`);
    expect(detail.room.bookingIds).toEqual([]);
    expect(detail.messages).toHaveLength(1);
    const legacy = await rpc<{ items: InquiryRoom[] }>(
      IDS.tarotist,
      "public.list_inquiry_rooms() ",
    );
    expect(legacy.items[0].bookingIds).toEqual([]);
    expect((await inbox(IDS.unrelatedTarotist)).items).toHaveLength(0);
    expect((await inbox()).items[0].bookingIds).toEqual([booking]);
    let ev = (await events(IDS.tarotist)).rows as { kind: string }[];
    expect(ev.some((e) => e.kind === "restriction")).toBe(true);
    expect(ev.some((e) => e.kind === "message")).toBe(true);
    expect(ev.some((e) => e.kind === "booking")).toBe(false);
    await db.query("UPDATE public.bookings SET status='confirmed' WHERE id=$1", [booking]);
    ev = (await events(IDS.tarotist)).rows as { kind: string }[];
    expect(ev.some((e) => e.kind === "booking")).toBe(false);
    expect((await events(IDS.unrelatedTarotist)).rows).toHaveLength(0);
    expect(JSON.stringify(old)).not.toContain(booking);
  });
  it("does not grant former counselor booking access merely because that participant also becomes an admin", async () => {
    const booking = await book();
    await db.query("INSERT INTO public.user_roles(user_id,role) VALUES($1,'admin')", [
      IDS.tarotist,
    ]);
    try {
      await db.query("UPDATE public.tarotists SET user_id=NULL WHERE id=$1", [IDS.tarotistId]);
      expect((await inbox(IDS.tarotist)).items[0]).toMatchObject({
        inboxStatus: "inquiry",
        bookingIds: [],
        representativeBooking: null,
      });
      expect(JSON.stringify((await events(IDS.tarotist)).rows)).not.toContain(booking);
    } finally {
      await db.query("DELETE FROM public.user_roles WHERE user_id=$1 AND role='admin'", [
        IDS.tarotist,
      ]);
    }
  });
  it("denies unrelated customers, counselors, admins and ops private names, messages, counts and events", async () => {
    const booking = await book();
    await rpc(
      IDS.customerA,
      `public.send_inquiry_message('${roomId}','비공개 합성 본문','${randomUUID()}')`,
    );
    for (const actor of [IDS.customerB, IDS.unrelatedTarotist, IDS.admin, IDS.ops]) {
      const data = await inbox(actor);
      expect(data.items).toEqual([]);
      expect(data.total).toBe(0);
      expect(Object.values(data.counts).every((n) => n === 0)).toBe(true);
      expect((await events(actor)).rows).toEqual([]);
      expect(JSON.stringify(data)).not.toContain(booking);
      expect(JSON.stringify(data)).not.toContain("비공개 합성 본문");
    }
    await expect(rpc(null, "public.list_inquiry_rooms_by_status() ")).rejects.toThrow(
      /permission denied/,
    );
    for (const fn of [
      "private.inquiry_visible_bookings(uuid,uuid)",
      "private.inquiry_room_json(uuid,uuid)",
      "private.inquiry_booking_changed()",
      "private.inquiry_counselor_access_changed()",
    ]) {
      const row = (
        await db.query<{ allowed: boolean }>(
          "SELECT has_function_privilege('authenticated',$1,'EXECUTE') allowed",
          [fn],
        )
      ).rows[0];
      expect(row.allowed).toBe(false);
    }
    expect(
      (
        await db.query<{ allowed: boolean }>(
          "SELECT has_function_privilege('service_role','public.list_inquiry_rooms_by_status(text,text,integer)','EXECUTE') allowed",
        )
      ).rows[0].allowed,
    ).toBe(false);
  });
  it("emits one redacted booking refresh per matching room for new booking and relevant updates, without duplicating no-op updates", async () => {
    const booking = await book();
    expect((await events()).rows).toHaveLength(1);
    await db.query("UPDATE public.bookings SET status=status WHERE id=$1", [booking]);
    await db.query("UPDATE public.bookings SET memo='private memo' WHERE id=$1", [booking]);
    expect((await events()).rows).toHaveLength(1);
    await db.query("UPDATE public.bookings SET booking_time='11:00',duration_min=60 WHERE id=$1", [
      booking,
    ]);
    expect((await events()).rows).toHaveLength(2);
    await db.query("UPDATE public.bookings SET status='cancelled' WHERE id=$1", [booking]);
    expect((await events()).rows).toHaveLength(3);
    expect((await inbox()).items[0].inboxStatus).toBe("cancelled");
    await db.query("DELETE FROM public.bookings WHERE id=$1", [booking]);
    const rows = (await events()).rows as Record<string, unknown>[];
    expect(rows).toHaveLength(4);
    expect(Object.keys(rows[0]).sort()).toEqual(
      ["id", "room_id", "message_seq", "kind", "created_at"].sort(),
    );
    expect(JSON.stringify(rows)).not.toMatch(
      /private memo|scheduledAt|pending_payment|cancelled|user_id|tarotist_id/,
    );
    expect(JSON.stringify(rows)).not.toContain(booking);
    expect((await inbox()).items[0].inboxStatus).toBe("inquiry");
  });
  it("invalidates both old and new relationship rooms when a booking changes customer or counselor", async () => {
    const bRoom = await open(IDS.customerB),
      otherRoom = await open(IDS.customerB, IDS.otherTarotistId);
    const booking = await book();
    await db.query("UPDATE public.bookings SET user_id=$1 WHERE id=$2", [IDS.customerB, booking]);
    expect((await inbox()).items[0].inboxStatus).toBe("inquiry");
    expect((await inbox(IDS.customerB)).items.find((r) => r.id === bRoom)?.inboxStatus).toBe(
      "pending",
    );
    await db.query("UPDATE public.bookings SET tarotist_id=$1 WHERE id=$2", [
      IDS.otherTarotistId,
      booking,
    ]);
    const data = await inbox(IDS.customerB);
    expect(data.items.find((r) => r.id === bRoom)?.inboxStatus).toBe("inquiry");
    expect(data.items.find((r) => r.id === otherRoom)?.inboxStatus).toBe("pending");
    const rows = (await events(IDS.customerB)).rows as { room_id: string }[];
    expect(rows.filter((e) => e.room_id === bRoom)).toHaveLength(2);
    expect(rows.filter((e) => e.room_id === otherRoom)).toHaveLength(1);
  });
  it("counts all search matches before status filtering, paginates 20 distinct rooms, and clamps disappearing last pages", async () => {
    // Explicit multiple-page historical fixtures in this in-memory DB only.
    // We do not call a rate-limited opening action repeatedly or alter any rate rule.
    const created: { room: string; counselor: string }[] = [];
    for (let n = 0; n < 24; n++) {
      const counselor = randomUUID(),
        room = randomUUID();
      await db.query(
        "INSERT INTO public.tarotists(id,user_id,slug,name,title,specialty,price_30min) VALUES($1::uuid,$2,($1::uuid)::text,$3,'합성','합성',30000)",
        [counselor, IDS.tarotist, (n < 22 ? "검색대상 " : "그외 ") + n],
      );
      await db.query(
        "INSERT INTO public.tarotist_availability(tarotist_id,day_of_week,start_time,end_time) SELECT $1,d,'09:00','18:00' FROM generate_series(0,6)d",
        [counselor],
      );
      await db.query(
        "INSERT INTO private.inquiry_rooms(id,customer_id,counselor_id,counselor_user_id) VALUES($1,$2,$3,$4)",
        [room, IDS.customerA, counselor, IDS.tarotist],
      );
      created.push({ room, counselor });
      if (n < 21) await book({ tarotist_id: counselor, status: "confirmed" });
    }
    const first = await inbox(IDS.customerA, "confirmed", "검색대상", 1),
      second = await inbox(IDS.customerA, "confirmed", "검색대상", 999);
    expect(first).toMatchObject({
      total: 21,
      page: 1,
      size: 20,
      counts: { all: 22, confirmed: 21, inquiry: 1, pending: 0, completed: 0, cancelled: 0 },
    });
    expect(first.items).toHaveLength(20);
    expect(second).toMatchObject({ total: 21, page: 2 });
    expect(second.items).toHaveLength(1);
    expect(new Set([...first.items, ...second.items].map((r) => r.id)).size).toBe(21);
    const boundaryRoom = second.items[0].id;
    await rpc(
      IDS.customerA,
      `public.restrict_inquiry_peer('${boundaryRoom}',true,'경계 방 내 수신 제한',0)`,
    );
    await rpc(
      IDS.tarotist,
      `public.restrict_inquiry_peer('${boundaryRoom}',true,'경계 방 상대 수신 제한',0)`,
    );
    const firstRestricted = await inbox(IDS.customerA, "confirmed", "검색대상", 1);
    const secondRestricted = await inbox(IDS.customerA, "confirmed", "검색대상", 2);
    expect(firstRestricted.items.map((r) => r.id)).toEqual(first.items.map((r) => r.id));
    expect(secondRestricted.items).toEqual([
      { ...second.items[0], peerRestrictedByMe: true, canSend: false },
    ]);
    expect(firstRestricted.counts).toEqual(first.counts);
    expect(secondRestricted.total).toBe(second.total);
    expect(inquiryInboxResponseSchema.safeParse(secondRestricted).success).toBe(true);
    await db.query("UPDATE public.bookings SET status='cancelled' WHERE tarotist_id=$1", [
      created[0].counselor,
    ]);
    const clamped = await inbox(IDS.customerA, "confirmed", "검색대상", 2);
    expect(clamped).toMatchObject({
      total: 20,
      page: 1,
      counts: { all: 22, confirmed: 20, cancelled: 1, inquiry: 1 },
    });
    expect(clamped.items).toHaveLength(20);
    expect(await inbox(IDS.customerA, "pending", "검색대상", 1000)).toMatchObject({
      total: 0,
      page: 1,
      items: [],
      counts: { all: 22, confirmed: 20, cancelled: 1, inquiry: 1 },
    });
  });
  it("validates all filter inputs and matches peer labels with trimmed case-insensitive literal search", async () => {
    await db.query("UPDATE public.tarotists SET name='MiXeD % _ 상담사' WHERE id=$1", [
      IDS.tarotistId,
    ]);
    expect((await inbox(IDS.customerA, "all", "  mixed % _  ")).total).toBe(1);
    expect((await inbox(IDS.customerA, "all", "unmatched")).counts.all).toBe(0);
    for (const args of [
      "NULL,'all',1",
      "'','unknown',1",
      "'',NULL,1",
      "'','all',0",
      "'','all',1001",
      "'','all',NULL",
      `${q("a".repeat(81))},'all',1`,
    ])
      await expect(
        rpc(IDS.customerA, `public.list_inquiry_rooms_by_status(${args})`),
      ).rejects.toThrow(/INQUIRY_INVALID/);
  });
});
