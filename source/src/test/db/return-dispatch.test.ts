// Disposable PostgreSQL subset and relative-time fixtures. No Auth or cron runs.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { asUser, createBookingDb, functionSql, IDS, migrationSql } from "./booking-db";

const original = "20261029070000_reference_counselor_subscriptions.sql";
const projection = "20261106010000_catalog_vacation_projection.sql";
const repair = "20261109010000_counselor_return_dispatch.sql";
let db: PGlite;
let anchor: number;
const time = (minute: number) => new Date(anchor + minute * 60000).toISOString();

async function addEvent(
  start: number,
  end: number,
  options: { published?: boolean; kind?: string; counselor?: string } = {},
) {
  const id = randomUUID();
  await db.query(
    `INSERT INTO private.counselor_alert_events
       (id,counselor_id,kind,title,starts_at,ends_at,published,created_by)
     VALUES ($1,$2,$3,'synthetic fixture',$4,$5,$6,$7)`,
    [
      id,
      options.counselor ?? IDS.tarotistId,
      options.kind ?? "return",
      time(start),
      time(end),
      options.published ?? true,
      IDS.tarotist,
    ],
  );
  return id;
}
async function subscribe(owner = IDS.customerA, since = -120, active = true, kind = "return") {
  await db.query(
    `INSERT INTO private.counselor_subscriptions(owner_id,counselor_id,kind,active,active_since)
     VALUES ($1,$2,$3,$4,$5)`,
    [owner, IDS.tarotistId, kind, active, time(since)],
  );
}
type Run = { runId: string; processed: number; delivered: number; failed: number };
async function dispatch(): Promise<Run> {
  const run = (await db.query<{ result: Run }>("SELECT private.dispatch_counselor_alerts() result"))
    .rows[0].result;
  expect(run.failed).toBe(0);
  return run;
}
async function notes() {
  return (
    await db.query<{ user_id: string; event_key: string; destination: string }>(
      "SELECT user_id,event_key,destination FROM public.notifications ORDER BY event_key,user_id",
    )
  ).rows;
}
async function count(table: "counselor_alert_audit" | "counselor_alert_deliveries") {
  return (await db.query<{ n: number }>("SELECT count(*)::integer n FROM private." + table)).rows[0]
    .n;
}

beforeAll(async () => {
  db = await createBookingDb();
  await db.exec(migrationSql("20261026020000_availability_customer_blocks.sql"));
  const migration = migrationSql("20261028020000_reference_replies_notifications.sql");
  await db.exec(
    migration.slice(
      migration.indexOf("ALTER TABLE public.notifications ADD COLUMN event_key"),
      migration.indexOf("-- Closed vocabulary"),
    ),
  );
  await db.exec(migrationSql(original));
  await db.exec(functionSql(projection, "private.catalog_vacation_json"));
  await db.exec(migrationSql(repair));
}, 60000);
beforeEach(async () => {
  await db.exec(`TRUNCATE private.counselor_alert_events,private.counselor_subscriptions,
      private.counselor_alert_requests,private.counselor_alert_runs,public.notifications CASCADE;
    UPDATE public.tarotists SET is_active=true;`);
  anchor = Date.parse(
    (await db.query<{ stamp: string }>("SELECT now()::text stamp")).rows[0].stamp,
  );
});
afterAll(async () => db?.close());

describe("return dispatcher aligned with the published vacation window", () => {
  it.each([
    { name: "adjacent", secondStart: -5 },
    { name: "overlapping", secondStart: -7 },
  ])(
    "leaves the $name first row pending while the public window is active",
    async ({ secondStart }) => {
      await addEvent(-20, -5);
      await addEvent(secondStart, 10);
      await subscribe();
      expect(
        (
          await db.query<{ state: string }>(
            "SELECT private.catalog_vacation_json($1,now())->>'state' state",
            [IDS.tarotistId],
          )
        ).rows[0].state,
      ).toBe("active");
      const first = await dispatch(),
        second = await dispatch();
      expect(first).toMatchObject({ processed: 0, delivered: 0 });
      expect(second.runId).not.toBe(first.runId);
      expect(await notes()).toEqual([]);
      expect(await count("counselor_alert_audit")).toBe(0);
      expect(
        (
          await db.query(
            "SELECT id FROM private.counselor_alert_events WHERE dispatched_at IS NOT NULL",
          )
        ).rows,
      ).toHaveLength(0);
    },
  );

  it("uses the last real event once even with nested and adjacent periods", async () => {
    await addEvent(-60, -25);
    await addEvent(-55, -45);
    await addEvent(-26, -11);
    const last = await addEvent(-11, -5);
    await subscribe();
    // This owner explicitly opted in between the first and final segment ends.
    await subscribe(IDS.customerB, -8);
    expect(await dispatch()).toMatchObject({ processed: 4, delivered: 2 });
    expect(await dispatch()).toMatchObject({ processed: 0, delivered: 0 });
    expect(await count("counselor_alert_audit")).toBe(4);
    expect(await count("counselor_alert_deliveries")).toBe(2);
    expect(await notes()).toEqual(
      [IDS.customerA, IDS.customerB].map((user_id) => ({
        user_id,
        event_key: "counselor-alert:" + last,
        destination: "/counselor-events/" + last,
      })),
    );
    const details = "SELECT public.counselor_alert_get('" + last + "')->'event' event";
    expect((await asUser(db, IDS.customerB, details)).rows[0]).toMatchObject({
      event: { id: last, phase: "ended" },
    });
    await expect(asUser(db, null, details)).rejects.toThrow(/permission denied/);
    await db.query("UPDATE private.counselor_alert_events SET published=false WHERE id=$1", [last]);
    await expect(asUser(db, IDS.customerB, details)).rejects.toThrow("ALERT_UNAVAILABLE");
    expect(await notes()).toHaveLength(2);
  });

  it("does not join across an unpublished bridge or a real gap", async () => {
    const first = await addEvent(-80, -65),
      second = await addEvent(-55, -50);
    await addEvent(-65, -55, { published: false });
    await subscribe();
    expect(await dispatch()).toMatchObject({ processed: 2, delivered: 2 });
    expect((await notes()).map((row) => row.event_key).sort()).toEqual(
      [first, second].map((id) => "counselor-alert:" + id).sort(),
    );
  });

  it("defers a delayed earlier return during a later, separate active vacation", async () => {
    const old = await addEvent(-55, -50);
    const active = await addEvent(-20, 20);
    await subscribe();
    expect(await dispatch()).toMatchObject({ processed: 0, delivered: 0 });
    await db.query("UPDATE private.counselor_alert_events SET published=false WHERE id=$1", [
      active,
    ]);
    expect(await dispatch()).toMatchObject({ processed: 1, delivered: 1 });
    expect((await notes())[0].event_key).toBe("counselor-alert:" + old);
  });

  it("retains earlier dispatch receipts and suppresses a second return to their owners", async () => {
    const old = await addEvent(-50, -30),
      last = await addEvent(-30, -15);
    await subscribe();
    await subscribe(IDS.customerB, -28);
    // Historical pre-repair dispatch proof for A. Keep exact time, audit, and key.
    await db.query("UPDATE private.counselor_alert_events SET dispatched_at=$1 WHERE id=$2", [
      time(-29),
      old,
    ]);
    await db.query(
      "INSERT INTO private.counselor_alert_audit(event_id,action,revision,created_at) VALUES ($1,'dispatch',1,$2)",
      [old, time(-29)],
    );
    const noteId = randomUUID();
    await db.query(
      `INSERT INTO public.notifications(id,user_id,type,title,body,event_key,destination)
      VALUES ($1,$2,'counselor_alert','old','old',$3,$4)`,
      [noteId, IDS.customerA, "counselor-alert:" + old, "/counselor-events/" + old],
    );
    await db.query(
      "INSERT INTO private.counselor_alert_deliveries(event_id,owner_id,notification_id) VALUES($1,$2,$3)",
      [old, IDS.customerA, noteId],
    );
    const previous = (
      await db.query("SELECT to_jsonb(e) row FROM private.counselor_alert_events e WHERE id=$1", [
        old,
      ])
    ).rows;
    expect(await dispatch()).toMatchObject({ processed: 1, delivered: 1 });
    expect(
      (
        await db.query("SELECT to_jsonb(e) row FROM private.counselor_alert_events e WHERE id=$1", [
          old,
        ])
      ).rows,
    ).toEqual(previous);
    expect(await count("counselor_alert_audit")).toBe(2);
    expect(await count("counselor_alert_deliveries")).toBe(2);
    expect(await notes()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ user_id: IDS.customerA, event_key: "counselor-alert:" + old }),
        expect.objectContaining({ user_id: IDS.customerB, event_key: "counselor-alert:" + last }),
      ]),
    );
  });

  it("closes old pending rows without replay when a terminal event already ran", async () => {
    await addEvent(-50, -30);
    const last = await addEvent(-30, -15);
    await db.query("UPDATE private.counselor_alert_events SET dispatched_at=$1 WHERE id=$2", [
      time(-14),
      last,
    ]);
    await subscribe();
    expect(await dispatch()).toMatchObject({ processed: 1, delivered: 0 });
    expect(await notes()).toHaveLength(0);
    expect(await count("counselor_alert_audit")).toBe(1);
  });

  it("checks current visibility, revocation and final due-time consent", async () => {
    await addEvent(-50, -40);
    await subscribe(IDS.customerA, -120, false);
    await subscribe(IDS.customerB, -30);
    await db.query("UPDATE public.tarotists SET is_active=false WHERE id=$1", [IDS.tarotistId]);
    expect(await dispatch()).toMatchObject({ processed: 0, delivered: 0 });
    await db.query("UPDATE public.tarotists SET is_active=true WHERE id=$1", [IDS.tarotistId]);
    expect(await dispatch()).toMatchObject({ processed: 1, delivered: 0 });
    expect(await count("counselor_alert_deliveries")).toBe(0);
  });

  it("does not let deferred rows consume the whole batch or delay a trial notice", async () => {
    await db.query(
      `INSERT INTO private.counselor_alert_events(counselor_id,kind,title,starts_at,ends_at,published,created_by)
      SELECT $1,'return','synthetic fixture',$2::timestamptz + i * interval '1 minute',
        $2::timestamptz + (i+1) * interval '1 minute',true,$3 FROM generate_series(0,104) i`,
      [IDS.tarotistId, time(-102), IDS.tarotist],
    );
    const trial = await addEvent(-3, -1, { kind: "flash_trial" });
    await subscribe(IDS.customerB, -120, true, "flash_trial");
    expect(await dispatch()).toMatchObject({ processed: 1, delivered: 1 });
    expect((await notes())[0]).toEqual({
      user_id: IDS.customerB,
      event_key: "counselor-alert:" + trial,
      destination: "/counselor-events/" + trial,
    });
    expect(await count("counselor_alert_audit")).toBe(1);
  });

  it("bounds a closed 101-row group and does not distribute again on the remaining row", async () => {
    await db.query(
      `INSERT INTO private.counselor_alert_events(counselor_id,kind,title,starts_at,ends_at,published,created_by)
      SELECT $1,'return','synthetic fixture',$2::timestamptz + i * interval '1 minute',
        $2::timestamptz + (i+1) * interval '1 minute',true,$3 FROM generate_series(0,100) i`,
      [IDS.tarotistId, time(-110), IDS.tarotist],
    );
    await subscribe();
    expect(await dispatch()).toMatchObject({ processed: 100, delivered: 1 });
    expect(await dispatch()).toMatchObject({ processed: 1, delivered: 0 });
    expect(await dispatch()).toMatchObject({ processed: 0, delivered: 0 });
    expect(await notes()).toHaveLength(1);
    expect(await count("counselor_alert_audit")).toBe(101);
  });

  it("keeps scheduler execution private for every application role", async () => {
    const permissionScript = readFileSync(
      resolve("scripts/verify-admin-rpc-permissions.sql"),
      "utf8",
    );
    const block = permissionScript.match(/^-- SQL168:[\s\S]*?(?=^-- SQL\d+\b|^ROLLBACK;)/m)?.[0];
    expect(block).toMatch(/END \$\$;\s*$/);
    await db.exec(block!);
    for (const role of ["anon", "authenticated", "service_role"]) {
      expect(
        (
          await db.query<{ allowed: boolean }>(
            "SELECT has_function_privilege($1,'private.dispatch_counselor_alerts()','EXECUTE') allowed",
            [role],
          )
        ).rows,
      ).toEqual([{ allowed: false }]);
    }
    for (const actor of [null, IDS.customerA, IDS.tarotist, IDS.admin, IDS.ops]) {
      await expect(asUser(db, actor, "SELECT private.dispatch_counselor_alerts()")).rejects.toThrow(
        /permission denied/,
      );
    }
  });
});
