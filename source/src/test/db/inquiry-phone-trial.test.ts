import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { inquiryPurposeNotice } from "@/lib/inquiry-purpose";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";

let db: PGlite;
let room: string;
type Result = {
  actorId: string;
  provider: "synthetic";
  request: {
    id: string;
    status: "requested" | "withdrawn";
    requestedAt: string;
    withdrawnAt: string | null;
  } | null;
};
async function call<T>(actor: string | null, sql: string) {
  const result = await asUser(db, actor, "SELECT " + sql + " AS result");
  return (result.rows[0] as { result: T }).result;
}
function trial(actor: string | null, action: string, id?: string, expected = actor, roomId = room) {
  return call<Result>(
    actor,
    `public.inquiry_phone_trial('${roomId}','${expected ?? IDS.customerA}','${action}',${id ? `'${id}'` : "NULL"})`,
  );
}
const enable = () =>
  db.query(
    "INSERT INTO private.inquiry_phone_trials(room_id,customer_id,counselor_user_id,provider,enabled) VALUES ($1,$2,$3,'synthetic',true)",
    [room, IDS.customerA, IDS.tarotist],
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
    "20261201010000_inquiry_phone_trial.sql",
  ])
    await db.exec(migrationSql(file));
}, 60000);
beforeEach(async () => {
  await db.exec("TRUNCATE private.inquiry_rooms CASCADE");
  const result = await call<{ room: { id: string } }>(
    IDS.customerA,
    `public.open_inquiry_room_with_purpose('${IDS.tarotistId}','phone_availability',NULL,'${randomUUID()}')`,
  );
  room = result.room.id;
});
afterAll(async () => {
  await db?.close();
});

describe("synthetic inquiry phone connection requests", () => {
  const projectedRoom = (actor: string) =>
    call<{ room: { phoneTrialEnabled: boolean; serviceQuotesEnabled: boolean } }>(
      actor,
      `public.get_inquiry_messages('${room}')`,
    );
  it("keeps ordinary phone inquiries separate and the provider disabled by default", async () => {
    expect(inquiryPurposeNotice("phone_availability")).toBe("전화 연결 서비스는 제공하지 않아요.");
    expect((await projectedRoom(IDS.customerA)).room).toMatchObject({
      phoneTrialEnabled: false,
      serviceQuotesEnabled: false,
    });
    await expect(
      db.query(
        "INSERT INTO private.inquiry_phone_trials(room_id,customer_id,counselor_user_id,provider,enabled) VALUES ($1,$2,$3,'live',true)",
        [room, IDS.customerA, IDS.tarotist],
      ),
    ).rejects.toThrow();
    await expect(trial(IDS.customerA, "read")).rejects.toThrow("PHONE_TRIAL_DISABLED");
    await expect(trial(IDS.customerA, "request", randomUUID())).rejects.toThrow(
      "PHONE_TRIAL_DISABLED",
    );
    await expect(
      asUser(
        db,
        IDS.tarotist,
        `INSERT INTO private.inquiry_phone_trials(room_id,customer_id,counselor_user_id,provider,enabled) VALUES ('${room}','${IDS.customerA}','${IDS.tarotist}','synthetic',true)`,
      ),
    ).rejects.toThrow();
    expect(
      (await db.query("SELECT count(*)::int AS n FROM private.inquiry_phone_requests")).rows,
    ).toEqual([{ n: 0 }]);
  });
  it("enables only the configured participant pair and keeps request receipts scoped to their room", async () => {
    await db.query(
      "INSERT INTO private.inquiry_phone_trials(room_id,customer_id,counselor_user_id,provider,enabled) VALUES ($1,$2,$3,'synthetic',true)",
      [room, IDS.customerB, IDS.tarotist],
    );
    expect((await projectedRoom(IDS.customerA)).room.phoneTrialEnabled).toBe(false);
    await expect(trial(IDS.customerA, "read")).rejects.toThrow("PHONE_TRIAL_DISABLED");
    await enable();
    for (const actor of [IDS.customerA, IDS.tarotist])
      expect((await projectedRoom(actor)).room.phoneTrialEnabled).toBe(true);
    const id = randomUUID();
    await trial(IDS.customerA, "request", id);
    const other = await call<{ room: { id: string } }>(
      IDS.customerB,
      `public.open_inquiry_room('${IDS.tarotistId}')`,
    );
    await db.query(
      "INSERT INTO private.inquiry_phone_trials(room_id,customer_id,counselor_user_id,provider,enabled) VALUES ($1,$2,$3,'synthetic',true)",
      [other.room.id, IDS.customerB, IDS.tarotist],
    );
    expect(
      (await trial(IDS.customerB, "read", id, IDS.customerB, other.room.id)).request,
    ).toBeNull();
    await expect(
      trial(IDS.customerB, "withdraw", id, IDS.customerB, other.room.id),
    ).rejects.toThrow("INQUIRY_FORBIDDEN");
    await expect(trial(IDS.customerB, "request", id, IDS.customerB, other.room.id)).rejects.toThrow(
      "SUPPORT_REQUEST_CONFLICT",
    );
    expect((await trial(IDS.tarotist, "read", id)).request?.status).toBe("requested");
  });

  it.each([IDS.customerA, IDS.tarotist])(
    "lets either participant withdraw, reread and retry the same request",
    async (withdrawer) => {
      await enable();
      expect((await trial(IDS.tarotist, "read")).request).toBeNull();
      const id = randomUUID();
      const first = await trial(IDS.customerA, "request", id);
      expect(first).toMatchObject({
        actorId: IDS.customerA,
        provider: "synthetic",
        request: { id, status: "requested", withdrawnAt: null },
      });
      expect(await trial(IDS.customerA, "request", id)).toEqual(first);
      expect((await trial(IDS.tarotist, "read")).request).toEqual(first.request);
      await expect(trial(IDS.customerA, "request", randomUUID())).rejects.toThrow(
        "PHONE_TRIAL_PENDING",
      );
      const end = await trial(withdrawer, "withdraw", id);
      expect(end.request).toMatchObject({
        id,
        status: "withdrawn",
        requestedAt: first.request?.requestedAt,
      });
      expect(end.request?.withdrawnAt).toBeTruthy();
      expect((await trial(IDS.tarotist, "withdraw", id)).request).toEqual(end.request);
      expect((await trial(IDS.customerA, "request", id)).request).toEqual(end.request);
      expect((await trial(IDS.customerA, "read", id)).request).toEqual(end.request);
      expect((await trial(IDS.tarotist, "read")).request).toEqual(end.request);
      expect(
        (await db.query("SELECT count(*)::int AS n FROM private.inquiry_phone_requests")).rows,
      ).toEqual([{ n: 1 }]);
      expect((await db.query("SELECT count(*)::int AS n FROM public.bookings")).rows).toEqual([
        { n: 0 },
      ]);
      const next = await trial(IDS.customerA, "request", randomUUID());
      expect(next.request?.status).toBe("requested");
      expect((await trial(IDS.tarotist, "read")).request).toEqual(next.request);
      expect((await trial(IDS.tarotist, "read", id)).request).toEqual(end.request);
    },
  );

  it("checks the authenticated identity, current counselor and room pair on every operation", async () => {
    await enable();
    const id = randomUUID();
    await expect(trial(null, "read")).rejects.toThrow();
    await expect(trial(IDS.tarotist, "request", id)).rejects.toThrow("INQUIRY_FORBIDDEN");
    await trial(IDS.customerA, "request", id);
    for (const action of ["read", "request", "withdraw"]) {
      for (const other of [IDS.customerB, IDS.unrelatedTarotist, IDS.admin]) {
        await expect(trial(other, action, id)).rejects.toThrow("INQUIRY_FORBIDDEN");
      }
      await expect(trial(IDS.tarotist, action, id, IDS.customerA)).rejects.toThrow(
        "INQUIRY_FORBIDDEN",
      );
    }
    await db.query("UPDATE public.tarotists SET user_id=NULL WHERE id=$1", [IDS.tarotistId]);
    try {
      for (const actor of [IDS.customerA, IDS.tarotist])
        await expect(trial(actor, "read", id)).rejects.toThrow("INQUIRY_FORBIDDEN");
    } finally {
      await db.query("UPDATE public.tarotists SET user_id=$1 WHERE id=$2", [
        IDS.tarotist,
        IDS.tarotistId,
      ]);
    }
    await db.query("UPDATE private.inquiry_phone_trials SET enabled=false WHERE room_id=$1", [
      room,
    ]);
    await expect(trial(IDS.tarotist, "withdraw", id)).rejects.toThrow("PHONE_TRIAL_DISABLED");
  });

  it("blocks new requests in restricted rooms and preserves withdrawal of an existing request", async () => {
    await enable();
    const id = randomUUID();
    await trial(IDS.customerA, "request", id);
    await db.query(
      "INSERT INTO private.inquiry_restrictions(room_id,sender_id,actor_id,authority,active,reason) VALUES ($1,$2,$3,'participant',true,'fixture')",
      [room, IDS.customerA, IDS.tarotist],
    );
    expect((await trial(IDS.customerA, "withdraw", id)).request?.status).toBe("withdrawn");
    await expect(trial(IDS.customerA, "request", randomUUID())).rejects.toThrow(
      "INQUIRY_SEND_RESTRICTED",
    );
    expect((await trial(IDS.tarotist, "read", id)).request?.status).toBe("withdrawn");
  });
});
