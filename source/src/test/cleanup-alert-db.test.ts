// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./db/booking-db";

let db: PGlite;
const logId = "40000000-0000-4000-8000-000000000001";
const claim = `SELECT public.claim_cleanup_alert_email('${logId}',ARRAY['fixture@example.invalid']) AS claimed`;
const finish = (ok: boolean, error = "NULL") =>
  `SELECT public.finish_cleanup_alert_email('${logId}',${ok},${error})`;
beforeAll(async () => {
  db = await createBookingDb();
  await db.exec(migrationSql("20260813220725_256600fc-4ef6-4a98-8f33-879357bcf6dd.sql"));
  await db.exec(migrationSql("20261025050000_cleanup_alert_finish_guard.sql"));
}, 60_000);
beforeEach(async () => {
  await db.exec("TRUNCATE public.cleanup_alert_emails");
});
afterAll(async () => {
  await db?.close();
});

describe("cleanup alert completion in isolated PostgreSQL", () => {
  it("fails completion if no claimed row exists", async () => {
    await expect(asUser(db, IDS.admin, finish(true))).rejects.toThrow(
      "cleanup_alert_finish_conflict",
    );
  });
  it("keeps sent rows immutable and refuses a duplicate claim", async () => {
    expect((await asUser(db, IDS.admin, claim)).rows).toEqual([{ claimed: true }]);
    await asUser(db, IDS.admin, finish(true));
    expect((await asUser(db, IDS.admin, claim)).rows).toEqual([{ claimed: false }]);
    await expect(asUser(db, IDS.admin, finish(false))).rejects.toThrow(
      "cleanup_alert_finish_conflict",
    );
    expect(
      (await db.query("SELECT status,error_message FROM public.cleanup_alert_emails")).rows,
    ).toEqual([{ status: "sent", error_message: null }]);
  });
  it("stores only safe failure codes and permits a failed send retry", async () => {
    await asUser(db, IDS.admin, claim);
    await asUser(db, IDS.admin, finish(false, "'private@example.invalid SECRET'"));
    expect(
      (await db.query("SELECT status,error_message FROM public.cleanup_alert_emails")).rows,
    ).toEqual([{ status: "failed", error_message: "email_send_failed" }]);
    expect((await asUser(db, IDS.admin, claim)).rows).toEqual([{ claimed: true }]);
    await asUser(db, IDS.admin, finish(false, "'email_timeout'"));
    expect((await db.query("SELECT error_message FROM public.cleanup_alert_emails")).rows).toEqual([
      { error_message: "email_timeout" },
    ]);
  });
  it.each([IDS.customerA, IDS.tarotist, IDS.ops])(
    "refuses non-admin %s claims and completion",
    async (user) => {
      await expect(asUser(db, user, claim)).rejects.toThrow();
      await asUser(db, IDS.admin, claim);
      await expect(asUser(db, user, finish(true))).rejects.toThrow();
      expect((await db.query("SELECT status FROM public.cleanup_alert_emails")).rows).toEqual([
        { status: "sending" },
      ]);
    },
  );
});
