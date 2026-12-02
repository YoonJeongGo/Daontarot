// Isolated PostgreSQL subset. Not actual Supabase/Auth/cron/browser proof.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, functionSql, IDS, migrationSql, seedBooking } from "./booking-db";
import type {
  AlertManagement,
  CounselorAlert,
  CounselorSubscription,
} from "@/lib/counselor-subscriptions";
let db: PGlite;
const q = (s: string) => `'${s.replaceAll("'", "''")}'`,
  req = () => q(randomUUID());
async function rpc<T>(actor: string | null, fn: string, args = ""): Promise<T> {
  return ((await asUser(db, actor, `SELECT public.${fn}(${args}) result`)).rows[0] as { result: T })
    .result;
}
const save = (
  args: {
    actor?: string;
    counselor?: string;
    event?: CounselorAlert;
    start?: string;
    end?: string;
    kind?: string;
    request?: string;
    title?: string;
    test?: boolean;
  } = {},
) =>
  rpc<CounselorAlert>(
    args.actor ?? IDS.tarotist,
    "counselor_alert_save",
    `${args.event ? q(args.event.id) : "null"},${q(args.counselor ?? IDS.tarotistId)},${q(args.kind ?? "return")},${q(args.title ?? "합성 휴가")},${q(args.start ?? "2099-01-06T01:00:00Z")},${q(args.end ?? "2099-01-06T02:00:00Z")},${args.test ?? true},${args.event?.revision ?? 0},${args.request ?? req()}`,
  );
const publish = (event: CounselorAlert, yes = true, actor = IDS.tarotist, request = req()) =>
  rpc<CounselorAlert>(
    actor,
    "counselor_alert_publish",
    `${q(event.id)},${yes},${event.revision},${request}`,
  );
const subscribe = (
  active = true,
  revision = 0,
  actor = IDS.customerA,
  kind = "return",
  request = req(),
) =>
  rpc<{ actorId: string; revision: number; active: boolean }>(
    actor,
    "counselor_subscription_set",
    `'${IDS.tarotistId}',${q(kind)},${active},${revision},${request}`,
  );
const subscriptions = (actor = IDS.customerA) =>
  rpc<{ actorId: string; items: CounselorSubscription[] }>(actor, "counselor_subscription_list");
const dispatch = async () =>
  (
    (await db.query("SELECT private.dispatch_counselor_alerts() result")).rows[0] as {
      result: { processed: number; delivered: number; failed: number };
    }
  ).result;
beforeAll(async () => {
  db = await createBookingDb();
  await db.exec(migrationSql("20261026020000_availability_customer_blocks.sql"));
  const notification = migrationSql("20261028020000_reference_replies_notifications.sql");
  await db.exec(
    notification.slice(
      notification.indexOf("ALTER TABLE public.notifications ADD COLUMN event_key"),
      notification.indexOf("-- Closed vocabulary"),
    ),
  );
  await db.exec(migrationSql("20261029070000_reference_counselor_subscriptions.sql"));
  await db.exec(
    functionSql("20261106010000_catalog_vacation_projection.sql", "private.catalog_vacation_json"),
  );
  await db.exec(migrationSql("20261109010000_counselor_return_dispatch.sql"));
}, 60000);
afterAll(async () => {
  await db?.close();
});
describe("CM-0081-02 vacation and CM-0075-03 partial trial subscriptions", () => {
  it("preserves the canonical booking rule text and adds only the vacation guard", () => {
    const original = functionSql(
      "20261026020000_availability_customer_blocks.sql",
      "private.booking_window_is_open",
    );
    const current = functionSql(
      "20261029070000_reference_counselor_subscriptions.sql",
      "private.booking_window_is_open",
    );
    const body = original.slice(original.indexOf(" SELECT _duration"), original.lastIndexOf("$$;"));
    expect(current).toContain(body.trimEnd());
    expect(current).toContain("v.kind='return' AND v.published");
  });
  it("starts empty and enforces manager/owner boundaries without an ops exception", async () => {
    expect((await subscriptions()).items).toEqual([]);
    expect((await rpc<AlertManagement>(IDS.tarotist, "counselor_alert_management")).items).toEqual(
      [],
    );
    for (const actor of [IDS.customerA, IDS.customerB, IDS.ops]) {
      await expect(save({ actor })).rejects.toThrow("ALERT_FORBIDDEN");
      await expect(rpc(actor, "counselor_alert_management")).rejects.toThrow("ALERT_FORBIDDEN");
    }
    await expect(save({ actor: IDS.unrelatedTarotist })).rejects.toThrow("ALERT_FORBIDDEN");
    await expect(rpc(null, "counselor_subscription_list")).rejects.toThrow();
  });
  it("stores explicit owner consent, unchanged replay, CAS conflict, and exact-request conflicts", async () => {
    const id = req(),
      first = await subscribe(true, 0, IDS.customerA, "return", id);
    expect(await subscribe(true, 0, IDS.customerA, "return", id)).toEqual(first);
    await expect(subscribe(false, 0, IDS.customerA, "return", id)).rejects.toThrow(
      "ALERT_REQUEST_CONFLICT",
    );
    await expect(subscribe(false, 0)).rejects.toThrow("ALERT_CONFLICT");
    expect((await subscriptions(IDS.customerB)).items).toEqual([]);
    expect((await subscriptions(IDS.admin)).items).toEqual([]);
    const off = await subscribe(false, first.revision);
    expect(off.active).toBe(false);
    expect((await subscriptions()).items[0].active).toBe(false);
    // Old idempotent success cannot re-enable an explicitly revoked subscription.
    expect((await subscribe(true, 0, IDS.customerA, "return", id)).active).toBe(false);
    expect((await subscriptions()).items[0].active).toBe(false);
  });
  it("keeps drafts private, rejects past times and impossible real flash sales", async () => {
    const row = await save();
    expect(row.published).toBe(false);
    await expect(rpc(IDS.customerA, "counselor_alert_get", q(row.id))).rejects.toThrow(
      "ALERT_UNAVAILABLE",
    );
    await expect(
      save({ start: "2000-01-01T00:00:00Z", end: "2000-01-01T01:00:00Z" }),
    ).rejects.toThrow("ALERT_FUTURE_REQUIRED");
    await expect(save({ kind: "flash_trial", test: false })).rejects.toThrow("ALERT_INVALID");
    const eventId = req(),
      a = await save({ request: eventId });
    expect(await save({ request: eventId })).toEqual(a);
    await expect(save({ request: eventId, title: "다른 제목" })).rejects.toThrow(
      "ALERT_REQUEST_CONFLICT",
    );
  });
  it("requires publication before an actual vacation blocks future booking slots", async () => {
    const v = await save();
    const open = async () =>
      (
        (
          await db.query(
            `SELECT private.booking_window_is_open('${IDS.tarotistId}','2099-01-06','10:00',30) yes`,
          )
        ).rows[0] as { yes: boolean }
      ).yes;
    expect(await open()).toBe(true);
    const shown = await publish(v);
    expect(await open()).toBe(false);
    await expect(
      seedBooking(db, { id: randomUUID(), booking_date: "2099-01-06", booking_time: "10:00" }),
    ).rejects.toThrow("outside active availability");
    await expect(save({ event: shown })).rejects.toThrow("ALERT_IMMUTABLE");
    expect(
      (await rpc<{ event: CounselorAlert }>(IDS.customerA, "counselor_alert_get", q(v.id))).event
        .phase,
    ).toBe("scheduled");
    const hidden = await publish(shown, false);
    expect(await open()).toBe(true);
    await expect(rpc(IDS.customerA, "counselor_alert_get", q(hidden.id))).rejects.toThrow(
      "ALERT_UNAVAILABLE",
    );
    await expect(publish(shown, false)).rejects.toThrow("ALERT_CONFLICT");
  });
  it("revalidates current assignment and current publication on idempotent replays", async () => {
    const createRequest = req(),
      publishRequest = req();
    const draft = await save({
      start: "2099-01-12T01:00:00Z",
      end: "2099-01-12T02:00:00Z",
      request: createRequest,
    });
    const shown = await publish(draft, true, IDS.tarotist, publishRequest);
    expect(
      (
        await save({
          start: "2099-01-12T01:00:00Z",
          end: "2099-01-12T02:00:00Z",
          request: createRequest,
        })
      ).published,
    ).toBe(true);
    await publish(shown, false);
    expect((await publish(draft, true, IDS.tarotist, publishRequest)).published).toBe(false);
    await db.exec(
      `UPDATE public.tarotists SET user_id='${IDS.unrelatedTarotist}' WHERE id='${IDS.tarotistId}'`,
    );
    try {
      await expect(
        save({
          start: "2099-01-12T01:00:00Z",
          end: "2099-01-12T02:00:00Z",
          request: createRequest,
        }),
      ).rejects.toThrow("ALERT_FORBIDDEN");
      await expect(publish(draft, true, IDS.tarotist, publishRequest)).rejects.toThrow(
        "ALERT_FORBIDDEN",
      );
    } finally {
      await db.exec(
        `UPDATE public.tarotists SET user_id='${IDS.tarotist}' WHERE id='${IDS.tarotistId}'`,
      );
    }
  });
  it("rejects conflicting original bookings without changing them", async () => {
    const id = await seedBooking(db, {
      id: randomUUID(),
      booking_date: "2099-01-07",
      booking_time: "10:00",
    });
    const before = (
      await db.query(`SELECT to_jsonb(b) data FROM public.bookings b WHERE id=${q(id)}`)
    ).rows;
    const v = await save({ start: "2099-01-07T01:00:00Z", end: "2099-01-07T02:00:00Z" });
    await expect(publish(v)).rejects.toThrow("ALERT_BOOKING_CONFLICT");
    expect(
      (await db.query(`SELECT to_jsonb(b) data FROM public.bookings b WHERE id=${q(id)}`)).rows,
    ).toEqual(before);
  });
  it("rejects overlap and keeps closed days and boundaries intact", async () => {
    const shown = await publish(
      await save({ start: "2099-01-08T01:00:00Z", end: "2099-01-08T02:00:00Z" }),
    );
    const overlap = await save({ start: "2099-01-08T01:30:00Z", end: "2099-01-08T02:30:00Z" });
    await expect(publish(overlap)).rejects.toThrow("ALERT_VACATION_OVERLAP");
    const atEnd = (
      await db.query(
        `SELECT private.booking_window_is_open('${IDS.tarotistId}','2099-01-08','11:00',30) yes`,
      )
    ).rows[0] as { yes: boolean };
    expect(atEnd.yes).toBe(true);
    await publish(shown, false);
  });
  it("rejects a pending reschedule target without changing its original reservation", async () => {
    const id = await seedBooking(db, {
      id: randomUUID(),
      booking_date: "2099-01-09",
      booking_time: "10:00",
      pending_reschedule_date: "2099-01-10",
      pending_reschedule_time: "10:00",
      reschedule_status: "pending",
    });
    const event = await save({ start: "2099-01-10T01:00:00Z", end: "2099-01-10T01:30:00Z" });
    await expect(publish(event)).rejects.toThrow("ALERT_BOOKING_CONFLICT");
    const [row] = (
      await db.query(
        `SELECT booking_date::text,reschedule_status FROM public.bookings WHERE id=${q(id)}`,
      )
    ).rows;
    expect(row).toEqual({ booking_date: "2099-01-09", reschedule_status: "pending" });
  });
  it("denies direct private tables, scheduler invocation, and recipient/event editing", async () => {
    for (const actor of [IDS.customerA, IDS.tarotist, IDS.admin, IDS.ops]) {
      await expect(
        asUser(db, actor, "SELECT * FROM private.counselor_subscriptions"),
      ).rejects.toThrow("permission denied");
      await expect(asUser(db, actor, "SELECT private.dispatch_counselor_alerts()")).rejects.toThrow(
        "permission denied",
      );
      await expect(
        asUser(
          db,
          actor,
          "UPDATE public.notifications SET destination='/counselor-events/00000000-0000-4000-8000-000000000001'",
        ),
      ).rejects.toThrow("permission denied");
    }
  });
  it("dispatches once after actual elapsed time only for live consent; hides details after withdrawal", async () => {
    const current = (await subscriptions()).items.find((item) => item.kind === "return")!;
    await subscribe(true, current.revision);
    const start = new Date(Date.now() + 800).toISOString(),
      end = new Date(Date.now() + 1800).toISOString();
    const v = await publish(await save({ start, end }));
    expect((await dispatch()).delivered).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 1900));
    const result = await dispatch();
    expect(result).toMatchObject({ processed: 1, delivered: 1, failed: 0 });
    expect((await dispatch()).delivered).toBe(0);
    const rows = (
      await asUser(
        db,
        IDS.customerA,
        `SELECT id,title,body,destination FROM public.notifications WHERE event_key=${q("counselor-alert:" + v.id)}`,
      )
    ).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      title: "시험 휴가가 끝났어요",
      destination: "/counselor-events/" + v.id,
    });
    for (const actor of [IDS.customerB, IDS.admin, IDS.ops, IDS.tarotist])
      expect(
        (
          await asUser(
            db,
            actor,
            `SELECT id FROM public.notifications WHERE event_key=${q("counselor-alert:" + v.id)}`,
          )
        ).rows,
      ).toHaveLength(0);
    const off = await subscribe(false, current.revision + 1);
    expect(off.active).toBe(false);
    const after = (
      await rpc<AlertManagement>(IDS.tarotist, "counselor_alert_management")
    ).items.find((item) => item.id === v.id)!;
    expect(after.dispatchedAt).not.toBeNull();
    await publish(after, false);
    await expect(rpc(IDS.customerA, "counselor_alert_get", q(v.id))).rejects.toThrow(
      "ALERT_UNAVAILABLE",
    );
    expect((await dispatch()).delivered).toBe(0);
  }, 10000);
  it("does not deliver future flash trial alerts early or rebrand them as actual sales", async () => {
    await subscribe(true, 0, IDS.customerB, "flash_trial");
    const now = Date.now(),
      v = await publish(
        await save({
          kind: "flash_trial",
          start: new Date(now + 700).toISOString(),
          end: new Date(now + 1500).toISOString(),
        }),
      );
    expect((await dispatch()).delivered).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 1700));
    expect((await dispatch()).delivered).toBe(1);
    const [note] = (
      await asUser(
        db,
        IDS.customerB,
        `SELECT title,body FROM public.notifications WHERE event_key=${q("counselor-alert:" + v.id)}`,
      )
    ).rows as { title: string; body: string }[];
    expect(note.title).toBe("특가 알림 시험");
    expect(note.body).toContain("실제 판매나 할인은 시작되지 않았어요");
  }, 10000);
  it("does not notify a revoked subscription, a withdrawn event or a new subscription after its due time", async () => {
    const snapshot = (await subscriptions()).items.find((item) => item.kind === "return")!;
    expect(snapshot.active).toBe(false);
    const start = new Date(Date.now() + 700).toISOString(),
      end = new Date(Date.now() + 1600).toISOString();
    const off = await publish(await save({ start, end }));
    const hidden = await publish(await save({ kind: "flash_trial", start, end }));
    await publish(hidden, false);
    await new Promise((resolve) => setTimeout(resolve, 1800));
    // Late opt-in must not be treated as consent at the event's due time.
    await subscribe(true, snapshot.revision);
    expect((await dispatch()).delivered).toBe(0);
    expect(
      (
        await db.query(
          `SELECT id FROM public.notifications WHERE event_key IN(${q("counselor-alert:" + off.id)},${q("counselor-alert:" + hidden.id)})`,
        )
      ).rows,
    ).toHaveLength(0);
  }, 10000);
});
