import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql, seedBooking } from "./booking-db";
import type {
  InquiryPage,
  InquiryRoom,
  InquiryReports,
  InquiryReportDetail,
} from "@/lib/inquiry-chat";
let db: PGlite;
let roomId: string;
beforeEach(async () => {
  db = await createBookingDb();
  for (const file of [
    "20261026010000_payment_sandbox.sql",
    "20261026020000_availability_customer_blocks.sql",
    "20261027090000_reference_inquiry_chat.sql",
  ])
    await db.exec(migrationSql(file));
  roomId = (
    await rpc<{ room: InquiryRoom }>(IDS.customerA, `public.open_inquiry_room('${IDS.tarotistId}')`)
  ).room.id;
});
afterEach(async () => {
  await db?.close();
});
const lit = (value: string) => `'${value.replaceAll("'", "''")}'`;
async function rpc<T>(actor: string | null, sql: string): Promise<T> {
  return ((await asUser(db, actor, `SELECT ${sql} value`)).rows[0] as { value: T }).value;
}
const send = (
  actor = IDS.customerA,
  body = "합성 문의",
  id = "40000000-0000-4000-8000-000000000001",
) =>
  rpc<{ seq: number; duplicate: boolean }>(
    actor,
    `public.send_inquiry_message('${roomId}',${lit(body)},'${id}')`,
  );
describe("inquiry chat real subset SQL (official Auth/Realtime verified separately)", () => {
  it("CHAT-SQL-REASSIGNED: counselor account relinking preserves history without forwarding new messages to former participants", async () => {
    await send();
    await db.query("UPDATE public.tarotists SET user_id=$1 WHERE id=$2", [
      IDS.admin,
      IDS.tarotistId,
    ]);
    const old = await rpc<InquiryPage>(IDS.tarotist, `public.get_inquiry_messages('${roomId}')`);
    expect(old.messages.length).toBe(1);
    expect(old.room.canSend).toBe(false);
    await expect(rpc(IDS.admin, `public.get_inquiry_messages('${roomId}')`)).rejects.toThrow(
      /FORBIDDEN/,
    );
    await expect(
      send(IDS.customerA, "새 문의", "40000000-0000-4000-8000-000000000002"),
    ).rejects.toThrow(/COUNSELOR_CHANGED/);
    await expect(
      send(IDS.tarotist, "예전 담당자 새 답변", "40000000-0000-4000-8000-000000000003"),
    ).rejects.toThrow(/COUNSELOR_CHANGED/);
    expect((await send()).duplicate).toBe(true);
    await db.query("UPDATE public.tarotists SET user_id=NULL WHERE id=$1", [IDS.tarotistId]);
    expect(
      (await rpc<InquiryPage>(IDS.customerA, `public.get_inquiry_messages('${roomId}')`)).room
        .canSend,
    ).toBe(false);
  });
  it("CHAT-SQL-CURSORS: latest, older and reconnect pages preserve all ordered messages", async () => {
    // Explicit historical synthetic rows in this disposable subset DB. The rate limit is unchanged.
    await db.query(
      `INSERT INTO private.inquiry_messages(room_id,seq,sender_id,request_id,body,created_at) SELECT $1,n,$2,gen_random_uuid(),'과거 합성 '||n,now()-interval '2 hours' FROM generate_series(1,70) n`,
      [roomId, IDS.customerA],
    );
    await db.query("UPDATE private.inquiry_rooms SET last_seq=70 WHERE id=$1", [roomId]);
    const latest = await rpc<InquiryPage>(IDS.tarotist, `public.get_inquiry_messages('${roomId}')`);
    expect(latest.messages.map((m) => m.seq)).toEqual(Array.from({ length: 50 }, (_, i) => i + 21));
    expect(latest.hasEarlier).toBe(true);
    const older = await rpc<InquiryPage>(
      IDS.tarotist,
      `public.get_inquiry_messages('${roomId}',NULL,21)`,
    );
    expect(older.messages.map((m) => m.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(older.hasEarlier).toBe(false);
    const missed = await rpc<InquiryPage>(
      IDS.tarotist,
      `public.get_inquiry_messages('${roomId}',10)`,
    );
    expect(missed.messages.map((m) => m.seq)).toEqual(Array.from({ length: 50 }, (_, i) => i + 11));
    expect(missed.hasMore).toBe(true);
    const tail = await rpc<InquiryPage>(
      IDS.tarotist,
      `public.get_inquiry_messages('${roomId}',60)`,
    );
    expect(tail.messages.map((m) => m.seq)).toEqual(Array.from({ length: 10 }, (_, i) => i + 61));
    expect(tail.hasMore).toBe(false);
  });
  it("CHAT-SQL-PARTICIPANTS: one room per pair, private messages and event SELECT use the same participant boundary", async () => {
    expect(
      (
        await rpc<{ room: InquiryRoom }>(
          IDS.customerA,
          `public.open_inquiry_room('${IDS.tarotistId}')`,
        )
      ).room.id,
    ).toBe(roomId);
    await send();
    for (const actor of [IDS.customerB, IDS.unrelatedTarotist, IDS.admin, IDS.ops]) {
      await expect(rpc(actor, `public.get_inquiry_messages('${roomId}')`)).rejects.toThrow(
        /FORBIDDEN/,
      );
      expect((await asUser(db, actor, "SELECT * FROM public.inquiry_events")).rows).toEqual([]);
    }
    const events = (await asUser(db, IDS.tarotist, "SELECT * FROM public.inquiry_events")).rows;
    expect(events.length).toBe(1);
    expect(JSON.stringify(events)).not.toContain("합성 문의");
    expect(JSON.stringify(events)).not.toContain(IDS.customerA);
    await expect(
      asUser(db, IDS.customerA, "SELECT * FROM private.inquiry_messages"),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asUser(
        db,
        IDS.customerA,
        `INSERT INTO public.inquiry_events(room_id,message_seq,kind) VALUES('${roomId}',9,'message')`,
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(rpc(null, `public.get_inquiry_messages('${roomId}')`)).rejects.toThrow(
      /permission denied/,
    );
  });
  it("CHAT-SQL-IDEMPOTENCY: lost response retries preserve one message and reject changed payload/room", async () => {
    expect(await send()).toMatchObject({ seq: 1, duplicate: false });
    expect(await send()).toMatchObject({ seq: 1, duplicate: true });
    await expect(send(IDS.customerA, "변경된 내용")).rejects.toThrow(/REQUEST_CONFLICT/);
    await expect(
      send(IDS.customerA, "\t\n", "40000000-0000-4000-8000-000000000002"),
    ).rejects.toThrow(/INVALID/);
    expect(
      (await rpc<InquiryPage>(IDS.tarotist, `public.get_inquiry_messages('${roomId}')`)).messages,
    ).toMatchObject([{ seq: 1, mine: false, body: "합성 문의" }]);
  });
  it("CHAT-SQL-READ: unread persists until fetched-sequence acknowledgment and reconnect cursor catches missing messages", async () => {
    await send();
    await expect(rpc(IDS.tarotist, `public.mark_inquiry_read('${roomId}',1)`)).rejects.toThrow(
      /UNSEEN/,
    );
    const first = await rpc<InquiryPage>(IDS.tarotist, `public.get_inquiry_messages('${roomId}')`);
    expect(first.room.unreadCount).toBe(1);
    await rpc(IDS.tarotist, `public.mark_inquiry_read('${roomId}',1)`);
    await send(IDS.customerA, "끊긴 동안 메시지", "40000000-0000-4000-8000-000000000002");
    const missed = await rpc<InquiryPage>(
      IDS.tarotist,
      `public.get_inquiry_messages('${roomId}',1)`,
    );
    expect(missed.messages.map((m) => m.seq)).toEqual([2]);
    expect(missed.room.readSeq).toBe(1);
    await rpc(IDS.tarotist, `public.mark_inquiry_read('${roomId}',2)`);
    await rpc(IDS.tarotist, `public.mark_inquiry_read('${roomId}',1)`);
    const customer = await rpc<InquiryPage>(
      IDS.customerA,
      `public.get_inquiry_messages('${roomId}')`,
    );
    expect(customer.room.peerReadSeq).toBe(2);
    await expect(rpc(IDS.tarotist, `public.mark_inquiry_read('${roomId}',99)`)).rejects.toThrow(
      /UNSEEN/,
    );
  });
  it("CHAT-SQL-RIGHTS: booking block does not remove existing inquiry/read/cancel rights; chat restriction is separate and reversible", async () => {
    await seedBooking(db);
    await db.exec(
      `INSERT INTO public.tarotist_customer_blocks(tarotist_id,customer_id,reason_code,internal_note,updated_by) VALUES('${IDS.tarotistId}','${IDS.customerA}','harassment','합성 차단','${IDS.tarotist}')`,
    );
    const linked = await rpc<{ room: InquiryRoom }>(
      IDS.customerA,
      `public.open_inquiry_room('${IDS.tarotistId}','${IDS.booking}')`,
    );
    expect(linked.room.bookingIds).toContain(IDS.booking);
    await expect(
      rpc(IDS.customerB, `public.open_inquiry_room('${IDS.tarotistId}','${IDS.booking}')`),
    ).rejects.toThrow(/FORBIDDEN/);
    await send();
    await rpc(IDS.tarotist, `public.restrict_inquiry_peer('${roomId}',true,'괴롭힘 방지',0)`);
    await expect(
      send(IDS.customerA, "새 메시지", "40000000-0000-4000-8000-000000000002"),
    ).rejects.toThrow(/SEND_RESTRICTED/);
    expect(
      (await rpc<InquiryPage>(IDS.customerA, `public.get_inquiry_messages('${roomId}')`)).messages
        .length,
    ).toBe(1);
    expect((await send()).duplicate).toBe(true);
    await expect(
      rpc(IDS.tarotist, `public.restrict_inquiry_peer('${roomId}',false,'해제',0)`),
    ).rejects.toThrow(/CONFLICT/);
    await rpc(IDS.tarotist, `public.restrict_inquiry_peer('${roomId}',false,'해제',1)`);
    expect(
      (await send(IDS.customerA, "다시 문의", "40000000-0000-4000-8000-000000000002")).seq,
    ).toBe(2);
    expect(
      (
        await db.query<{ is_active: boolean }>(
          `SELECT is_active FROM public.tarotist_customer_blocks WHERE tarotist_id='${IDS.tarotistId}'`,
        )
      ).rows[0].is_active,
    ).toBe(true);
  });
  it("CHAT-SQL-MODERATION: reports grant only admins bounded access and preserve auditable independent restriction layers", async () => {
    await send();
    await expect(
      rpc(IDS.customerA, `public.report_inquiry_message('${roomId}',1,'spam','')`),
    ).rejects.toThrow(/FORBIDDEN/);
    const report = await rpc<{ reportId: string }>(
      IDS.tarotist,
      `public.report_inquiry_message('${roomId}',1,'harassment','합성 신고')`,
    );
    expect(
      (
        await rpc<{ reportId: string }>(
          IDS.tarotist,
          `public.report_inquiry_message('${roomId}',1,'harassment','합성 신고')`,
        )
      ).reportId,
    ).toBe(report.reportId);
    for (const actor of [IDS.customerA, IDS.tarotist, IDS.ops])
      await expect(rpc(actor, "public.list_inquiry_reports()")).rejects.toThrow(/ADMIN_REQUIRED/);
    expect((await rpc<InquiryReports>(IDS.admin, "public.list_inquiry_reports()")).total).toBe(1);
    expect(
      (await rpc<InquiryReportDetail>(IDS.admin, `public.get_inquiry_report('${report.reportId}')`))
        .message,
    ).toBe("합성 문의");
    const reviewed = await rpc<InquiryReportDetail>(
      IDS.admin,
      `public.review_inquiry_report('${report.reportId}','reviewed',1,true,0,'검토 후 제한')`,
    );
    expect(reviewed.adminRestricted).toBe(true);
    await expect(
      send(IDS.customerA, "제한 후 발신", "40000000-0000-4000-8000-000000000002"),
    ).rejects.toThrow(/SEND_RESTRICTED/);
    await rpc(IDS.tarotist, `public.restrict_inquiry_peer('${roomId}',true,'내 수신 제한',0)`);
    await rpc(
      IDS.admin,
      `public.review_inquiry_report('${report.reportId}','reviewed',2,false,1,'관리자 제한 해제')`,
    );
    await expect(
      send(IDS.customerA, "여전히 상대 제한", "40000000-0000-4000-8000-000000000002"),
    ).rejects.toThrow(/SEND_RESTRICTED/);
    await rpc(IDS.tarotist, `public.restrict_inquiry_peer('${roomId}',false,'내 제한도 해제',1)`);
    await send(IDS.customerA, "복구", "40000000-0000-4000-8000-000000000002");
    expect(
      (
        await db.query<{ n: number }>(
          "SELECT count(*)::integer n FROM private.inquiry_moderation_audit",
        )
      ).rows[0].n,
    ).toBe(4);
  });
  it("CHAT-SQL-RATE: enforced per-actor limits preserve retries and cannot be bypassed by opening another room", async () => {
    for (let i = 1; i <= 20; i++)
      await send(
        IDS.customerA,
        `메시지 ${i}`,
        `40000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      );
    await expect(
      send(IDS.customerA, "초과", "40000000-0000-4000-9000-000000000001"),
    ).rejects.toThrow(/RATE_LIMIT/);
    expect((await send(IDS.customerA, "메시지 1")).duplicate).toBe(true);
    const other = (
      await rpc<{ room: InquiryRoom }>(
        IDS.customerA,
        `public.open_inquiry_room('${IDS.otherTarotistId}')`,
      )
    ).room.id;
    await expect(
      rpc(
        IDS.customerA,
        `public.send_inquiry_message('${other}','다른 방도 제한','40000000-0000-4000-9000-000000000002')`,
      ),
    ).rejects.toThrow(/RATE_LIMIT/);
  });
});
