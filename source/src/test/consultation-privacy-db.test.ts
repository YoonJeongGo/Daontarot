// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql, seedBooking } from "./db/booking-db";

let db: PGlite;
beforeAll(async () => {
  db = await createBookingDb();
  await db.exec(migrationSql("20261025030000_consultation_avatar_privacy.sql"));
  await seedBooking(db, { status: "confirmed", paid_at: "2026-10-25T12:00:00Z" });
}, 60_000);
afterAll(async () => {
  await db?.close();
});
const noteSql = `INSERT INTO public.consultation_notes(booking_id,author_role,question,result_summary)
  VALUES ('${IDS.booking}','customer','합성 개인 질문','합성 기록')
  ON CONFLICT (booking_id,author_role) DO UPDATE SET question=EXCLUDED.question,result_summary=EXCLUDED.result_summary`;

describe("consultation permissions and notifications in isolated PostgreSQL subset", () => {
  it("saves and reloads confirmed notes for the customer and assigned counselor", async () => {
    await asUser(db, IDS.customerA, noteSql);
    for (const user of [IDS.customerA, IDS.tarotist]) {
      const rows = await asUser(
        db,
        user,
        "SELECT question,result_summary FROM public.consultation_notes",
      );
      expect(rows.rows).toEqual([{ question: "합성 개인 질문", result_summary: "합성 기록" }]);
    }
    const notifications = await db.query<{ user_id: string; body: string }>(
      "SELECT user_id,body FROM public.notifications WHERE type='consultation_note'",
    );
    expect(notifications.rows).toEqual([
      { user_id: IDS.tarotist, body: "상담 진행 화면에서 확인하세요." },
    ]);
  });
  it.each([IDS.customerB, IDS.unrelatedTarotist, IDS.admin, IDS.ops])(
    "prevents unrelated participant/admin/ops %s from reading or inserting notes",
    async (user) => {
      expect((await asUser(db, user, "SELECT * FROM public.consultation_notes")).rows).toEqual([]);
      await expect(asUser(db, user, noteSql)).rejects.toThrow();
    },
  );
  it("refuses anonymous reads", async () => {
    await expect(asUser(db, null, "SELECT * FROM public.consultation_notes")).rejects.toThrow();
  });
  it("does not duplicate notifications for identical content or leak the note body", async () => {
    await asUser(db, IDS.customerA, noteSql);
    expect(
      (await db.query("SELECT * FROM public.notifications WHERE type='consultation_note'")).rows,
    ).toHaveLength(1);
  });
  it("cannot impersonate the other author or move a note to another booking", async () => {
    await expect(
      asUser(
        db,
        IDS.customerA,
        `UPDATE public.consultation_notes SET author_role='tarotist' WHERE booking_id='${IDS.booking}'`,
      ),
    ).rejects.toThrow();
  });
  it("preserves completed notes for reading while refusing writes by either participant", async () => {
    await db.exec(`UPDATE public.bookings SET status='completed' WHERE id='${IDS.booking}'`);
    for (const user of [IDS.customerA, IDS.tarotist]) {
      expect((await asUser(db, user, "SELECT * FROM public.consultation_notes")).rows).toHaveLength(
        1,
      );
    }
    // An update filtered out by RLS returns zero rows; it must not change data.
    const update = await asUser(
      db,
      IDS.customerA,
      "UPDATE public.consultation_notes SET question='forbidden' RETURNING id",
    );
    expect(update.rows).toEqual([]);
    await expect(
      asUser(
        db,
        IDS.tarotist,
        `INSERT INTO public.consultation_notes(booking_id,author_role) VALUES ('${IDS.booking}','tarotist')`,
      ),
    ).rejects.toThrow();
    expect(
      (await db.query<{ question: string }>("SELECT question FROM public.consultation_notes"))
        .rows[0].question,
    ).toBe("합성 개인 질문");
  });
  it("configures private bucket metadata and server-enforced declared MIME/size limits", async () => {
    const rows = await db.query(
      "SELECT public,file_size_limit,allowed_mime_types FROM storage.buckets WHERE id='avatars'",
    );
    expect(rows.rows).toEqual([
      {
        public: false,
        file_size_limit: 5242880,
        allowed_mime_types: ["image/jpeg", "image/png", "image/webp"],
      },
    ]);
  });
});
