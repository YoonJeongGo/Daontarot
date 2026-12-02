// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { asUser, createBookingDb, IDS, seedBooking, migrationSql } from "./booking-db";
let db: PGlite | undefined;
afterEach(async () => {
  await db?.close();
  db = undefined;
});
describe("cancellation boundaries and automated jobs in PostgreSQL", () => {
  it("T20 creation and pending-payment notices deduplicate recipients with both admin and ops roles", async () => {
    db = await createBookingDb({ withCreationNotifications: true });
    await db.exec(`INSERT INTO user_roles(user_id,role) VALUES('${IDS.admin}','ops_viewer')`);
    await seedBooking(db);
    expect(
      (
        await db.query(
          `SELECT user_id,count(*)::int n FROM notifications WHERE title='새 예약이 접수됐어요' GROUP BY user_id ORDER BY user_id`,
        )
      ).rows,
    ).toEqual([
      { user_id: IDS.admin, n: 1 },
      { user_id: IDS.ops, n: 1 },
    ]);
    await asUser(
      db,
      IDS.customerA,
      `SELECT * FROM report_booking_deposit('${IDS.booking}','합성 A',NULL)`,
    );
    await asUser(
      db,
      IDS.admin,
      `SELECT * FROM set_booking_payment_status('${IDS.booking}','unpaid',NULL,NULL)`,
    );
    await asUser(
      db,
      IDS.admin,
      `SELECT * FROM set_booking_payment_status('${IDS.booking}','unpaid',NULL,NULL)`,
    );
    expect(
      (
        await db.query(
          `SELECT user_id,count(*)::int n FROM notifications WHERE title='입금 대기 예약이 있어요' GROUP BY user_id ORDER BY user_id`,
        )
      ).rows,
    ).toEqual([
      { user_id: IDS.admin, n: 1 },
      { user_id: IDS.ops, n: 1 },
    ]);
    expect(
      (
        await db.query(
          "SELECT event_type,count(*)::int n FROM ops_dashboard_events WHERE event_type IN ('booking_created','booking_pending_payment') GROUP BY event_type ORDER BY event_type",
        )
      ).rows,
    ).toEqual([
      { event_type: "booking_created", n: 1 },
      { event_type: "booking_pending_payment", n: 1 },
    ]);
  }, 60_000);
  it("T16 includes exactly 24 hours, refuses one second inside, and accepts old cancelled retries", async () => {
    db = await createBookingDb();
    // Isolate the deadline calculation from slot-grid validation: existing rows
    // can have seconds from historical imports. This is only synthetic setup.
    await db.exec(`ALTER TABLE bookings DISABLE TRIGGER enforce_booking_slot_trg;
      BEGIN;
      INSERT INTO bookings(id,user_id,tarotist_id,booking_date,booking_time,price)
        SELECT '${IDS.booking}','${IDS.customerA}','${IDS.tarotistId}',
          ((now()+interval '24 hours') AT TIME ZONE 'Asia/Seoul')::date,
          ((now()+interval '24 hours') AT TIME ZONE 'Asia/Seoul')::time,30000;
      SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub','${IDS.customerA}',true);`);
    const exact = (await db.query(`SELECT * FROM cancel_booking('${IDS.booking}')`)).rows[0];
    expect(exact).toMatchObject({ status: "cancelled", hours_until_start: "24.0000000000000000" });
    await db.exec("COMMIT; ALTER TABLE bookings ENABLE TRIGGER enforce_booking_slot_trg;");
    await db.exec(`UPDATE bookings SET booking_date='2000-01-01' WHERE id='${IDS.booking}'`);
    expect(
      (await asUser(db, IDS.customerA, `SELECT * FROM cancel_booking('${IDS.booking}')`)).rows[0],
    ).toMatchObject({ already_cancelled: true });
    await db.exec(`ALTER TABLE bookings DISABLE TRIGGER enforce_booking_slot_trg;
      BEGIN;
      INSERT INTO bookings(id,user_id,tarotist_id,booking_date,booking_time,price)
        SELECT '30000000-0000-4000-8000-000000000002','${IDS.customerA}','${IDS.tarotistId}',
          ((now()+interval '24 hours'-interval '1 second') AT TIME ZONE 'Asia/Seoul')::date,
          ((now()+interval '24 hours'-interval '1 second') AT TIME ZONE 'Asia/Seoul')::time,30000;
      SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub','${IDS.customerA}',true);`);
    await expect(
      db.query("SELECT * FROM cancel_booking('30000000-0000-4000-8000-000000000002')"),
    ).rejects.toThrow(/24시간/);
    await db.exec("ROLLBACK; ALTER TABLE bookings ENABLE TRIGGER enforce_booking_slot_trg");
  }, 60_000);
  it("T20 repeated reminder/autocancel jobs create one event and one notice per recipient", async () => {
    db = await createBookingDb();
    await seedBooking(db, {
      payment_due_at: "2000-01-01",
      reschedule_status: "pending",
      pending_reschedule_date: "2099-01-06",
      pending_reschedule_time: "10:00",
    });
    await db.exec(`INSERT INTO user_roles(user_id,role) VALUES('${IDS.admin}','ops_viewer')`);
    expect((await db.query("SELECT notify_overdue_unpaid_bookings() n")).rows).toEqual([{ n: 1 }]);
    expect((await db.query("SELECT notify_overdue_unpaid_bookings() n")).rows).toEqual([{ n: 0 }]);
    expect(
      (
        await db.query(
          "SELECT count(*)::int n FROM notifications WHERE type='booking_overdue' OR type='ops_booking'",
        )
      ).rows,
    ).toEqual([{ n: 3 }]);
    expect((await db.query("SELECT cancel_overdue_unpaid_bookings(24) n")).rows).toEqual([
      { n: 1 },
    ]);
    expect((await db.query("SELECT cancel_overdue_unpaid_bookings(24) n")).rows).toEqual([
      { n: 0 },
    ]);
    expect((await db.query("SELECT status,reschedule_status FROM bookings")).rows).toEqual([
      { status: "cancelled", reschedule_status: null },
    ]);
    expect(
      (await db.query("SELECT count(*)::int n FROM notifications WHERE type='booking_cancelled'"))
        .rows,
    ).toEqual([{ n: 1 }]);
    expect(
      (
        await db.query(
          "SELECT count(*)::int n FROM ops_dashboard_events WHERE event_type='booking_auto_cancelled'",
        )
      ).rows,
    ).toEqual([{ n: 1 }]);
  }, 60_000);
  it("runs the exact maintained seven-role permission SQL and rolls fixture mutations back", async () => {
    db = await createBookingDb({}, new PGlite({ extensions: { btree_gist, pgcrypto } }));
    await db.exec("CREATE SCHEMA extensions; CREATE EXTENSION pgcrypto WITH SCHEMA extensions");
    // Real SQL dependencies for the central permission script's address and booking checks.
    // This remains an in-memory PGlite fixture, not official Supabase/Auth.
    for (const file of [
      "20261026010000_payment_sandbox.sql",
      "20261026020000_availability_customer_blocks.sql",
      "20261026030000_reviews_presence_rankings.sql",
      "20261027010000_rank_cache_safeupdate.sql",
      "20261027020000_reference_catalog.sql",
      "20261027030000_reference_support.sql",
      "20261027040000_reference_support_guards.sql",
      "20261027050000_reference_catalog_extensions.sql",
      "20261027070000_reference_review_extensions.sql",
      "20261027100000_reference_onboarding.sql",
      "20261027130000_reference_review_library.sql",
      "20261028030000_reference_content_flows.sql",
      "20261028090000_reference_predictions.sql",
      "20261030030000_reference_site_events.sql",
      "20261030050000_reference_review_elapsed.sql",
      "20261030060000_reference_event_invites.sql",
      "20261030070000_reference_prediction_opinions.sql",
      "20261030090000_event_invite_customer_role.sql",
      "20261029020000_reference_videos.sql",
      "20261102010000_catalog_discovery_filters.sql",
      "20261102030000_video_choice_linkage.sql",
      "20261103010000_catalog_blog_link_moderation.sql",
      "20261103020000_catalog_consulted_filter.sql",
      "20261104010000_onboarding_consultation_office.sql",
      "20261109020000_onboarding_manual_address.sql",
    ])
      await db.exec(migrationSql(file));
    await seedBooking(db);
    await db.exec(
      readFileSync(resolve(process.cwd(), "scripts/verify-admin-rpc-permissions.sql"), "utf8"),
    );
    expect((await db.query("SELECT status,paid_at FROM bookings")).rows).toEqual([
      { status: "pending_payment", paid_at: null },
    ]);
    expect((await db.query("SELECT count(*)::int n FROM user_roles")).rows).toEqual([{ n: 2 }]);
    expect((await db.query("SELECT count(*)::int n FROM private.video_catalog")).rows).toEqual([
      { n: 0 },
    ]);
    expect((await db.query("SELECT count(*)::int n FROM private.play_sessions")).rows).toEqual([
      { n: 0 },
    ]);
    // The maintained script performs real profile/report/moderation writes in
    // its transaction. Neither those rows nor their visibility memory may leak
    // out of the final ROLLBACK into this disposable fixture.
    for (const table of [
      "catalog_profiles",
      "catalog_blog_links",
      "catalog_link_url_states",
      "catalog_link_reports",
      "catalog_link_moderation_audit",
      "catalog_link_requests",
      "catalog_link_visibility_audit",
      "counselor_applications",
      "counselor_application_events",
      "counselor_application_requests",
    ]) {
      expect((await db.query(`SELECT count(*)::int n FROM private.${table}`)).rows).toEqual([
        { n: 0 },
      ]);
    }
  }, 60_000);
});
