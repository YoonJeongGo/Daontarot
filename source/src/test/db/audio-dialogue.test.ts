// PGlite with substitute Auth only; not official Supabase/Auth evidence.
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { asUser, createBookingDb, IDS, migrationSql, seedBooking } from "./booking-db";

type View = {
  actorId: string;
  available: boolean;
  note: { id: string; revision: number; state: string; title: string | null };
};
let db: PGlite;
let migrationPreservedOldRows = false;
const rpc = async <T = View>(actor: string | null, statement: string) =>
  ((await asUser(db, actor, `SELECT ${statement} result`)).rows[0] as { result: T }).result;
const get = () => rpc(IDS.customerA, `public.get_audio_note('${IDS.booking}')`);
const consent = (actor = IDS.customerA, granted = true, revision = 0) =>
  rpc(
    actor,
    `public.set_audio_note_consent('${IDS.booking}',${granted},${revision},'${randomUUID()}')`,
  );
const attach = (request = randomUUID(), actor: string | null = IDS.customerA, name = "합성 대화") =>
  rpc(actor, `public.attach_synthetic_audio_note_v2('${IDS.booking}','${name}','${request}')`);
const permit = (note: View, actor = IDS.customerA) =>
  rpc(
    actor,
    `public.authorize_audio_note('${IDS.booking}','${note.note.id}',${note.note.revision})`,
  );
const both = async () => {
  await consent();
  await consent(IDS.tarotist);
};
const seed = async () => {
  await seedBooking(db, { status: "completed" });
  await db.query(
    "INSERT INTO private.synthetic_audio_allowlist(booking_id,enabled) VALUES($1,true)",
    [IDS.booking],
  );
};
const enableDialogue = () =>
  db.query(
    "INSERT INTO private.synthetic_audio_dialogue_allowlist(booking_id,enabled) VALUES($1,true)",
    [IDS.booking],
  );
beforeAll(async () => {
  db = await createBookingDb();
  await db.exec(migrationSql("20261029100000_reference_audio_notes.sql"));
  await seed();
  await both();
  await rpc(
    IDS.customerA,
    `public.attach_synthetic_audio_note('${IDS.booking}','원래 합성 노트','${randomUUID()}')`,
  );
  const snapshot = async () =>
    JSON.stringify([
      (await db.query("SELECT * FROM private.audio_notes ORDER BY id")).rows,
      (await db.query("SELECT * FROM private.audio_note_requests ORDER BY actor_id,request_id"))
        .rows,
      (await db.query("SELECT * FROM private.audio_note_consents ORDER BY actor_id")).rows,
    ]);
  const before = await snapshot();
  await db.exec(migrationSql("20261031040000_synthetic_audio_dialogue.sql"));
  migrationPreservedOldRows = before === (await snapshot());
}, 60000);
beforeEach(async () => {
  await db.exec("TRUNCATE private.audio_note_retention_runs,public.bookings CASCADE");
  await seed();
});
afterAll(async () => {
  await db?.close();
});

describe("new owned synthetic dialogue and legacy note preservation", () => {
  it("applies without modifying any existing note, time, request or consent and defaults to the old sample", async () => {
    expect(migrationPreservedOldRows).toBe(true);
    await both();
    const first = await attach();
    expect(await permit(first)).toMatchObject({ assetKey: "zira-synthetic-v1" });
    expect(
      (await db.query("SELECT * FROM private.synthetic_audio_dialogue_allowlist")).rows,
    ).toHaveLength(0);
  });
  it("requires both real caller consents for the opted-in dialogue and serves the same asset to both participants", async () => {
    await enableDialogue();
    await expect(attach()).rejects.toThrow("AUDIO_CONSENT_REQUIRED");
    await consent();
    await expect(attach()).rejects.toThrow("AUDIO_CONSENT_REQUIRED");
    await consent(IDS.tarotist);
    const first = await attach();
    expect(first).toMatchObject({ available: true, note: { state: "ready", title: "합성 대화" } });
    for (const actor of [IDS.customerA, IDS.tarotist])
      expect(await permit(first, actor)).toMatchObject({
        actorId: actor,
        assetKey: "dialogue-synthetic-v1",
      });
  });
  it("keeps the old RPC and retry identity intact even after appending the dialogue path", async () => {
    await both();
    const id = randomUUID();
    const original = await rpc(
      IDS.customerA,
      `public.attach_synthetic_audio_note('${IDS.booking}','기존 제목','${id}')`,
    );
    expect(await attach(id, IDS.customerA, "기존 제목")).toEqual(original);
    expect(await permit(original)).toMatchObject({ assetKey: "zira-synthetic-v1" });
  });
  it("deduplicates the new attach and rejects replacement or changed payload", async () => {
    await enableDialogue();
    await both();
    const id = randomUUID(),
      first = await attach(id);
    expect(await attach(id)).toEqual(first);
    await expect(attach(id, IDS.customerA, "다른 제목")).rejects.toThrow("AUDIO_REQUEST_CONFLICT");
    await expect(attach()).rejects.toThrow("AUDIO_TERMINAL_OR_EXISTS");
    expect((await db.query("SELECT * FROM private.audio_notes")).rows).toHaveLength(1);
    expect(
      (await db.query("SELECT * FROM public.audio_note_events WHERE kind='attached'")).rows,
    ).toHaveLength(1);
  });
  it("denies nonparticipants, admin and direct-table access without granting a service role exception", async () => {
    await enableDialogue();
    await both();
    const first = await attach();
    for (const actor of [IDS.customerB, IDS.unrelatedTarotist, IDS.admin, IDS.ops]) {
      await expect(attach(randomUUID(), actor)).rejects.toThrow("AUDIO_FORBIDDEN");
      await expect(permit(first, actor)).rejects.toThrow("AUDIO_FORBIDDEN");
      await expect(
        asUser(db, actor, "SELECT * FROM private.synthetic_audio_dialogue_allowlist"),
      ).rejects.toThrow(/permission denied/);
    }
    await expect(attach(randomUUID(), null)).rejects.toThrow(/permission denied/);
  });
  it("withdrawal clears dialogue content and a duplicate request cannot revive it", async () => {
    await enableDialogue();
    await both();
    const id = randomUUID(),
      first = await attach(id);
    await consent(IDS.tarotist, false, 1);
    await expect(permit(first)).rejects.toThrow("AUDIO_UNAVAILABLE");
    expect(await attach(id)).toMatchObject({
      available: false,
      note: { state: "withdrawn", title: null },
    });
    expect((await db.query("SELECT asset_key FROM private.audio_notes")).rows[0]).toEqual({
      asset_key: null,
    });
  });
  it("disabling the dialogue opt-in withdraws only that new note and removes its file pointer", async () => {
    await enableDialogue();
    await both();
    const first = await attach();
    await db.query(
      "UPDATE private.synthetic_audio_dialogue_allowlist SET enabled=false WHERE booking_id=$1",
      [IDS.booking],
    );
    expect(await get()).toMatchObject({
      available: false,
      note: { state: "withdrawn", title: null },
    });
    await expect(permit(first)).rejects.toThrow("AUDIO_UNAVAILABLE");
  });
  it("applies the unchanged expiry policy to dialogue in a disposable SQL fixture", async () => {
    await enableDialogue();
    await both();
    const first = await attach();
    // Unit fixture only. Actual integration never changes a note's time.
    await db.exec("UPDATE private.audio_notes SET expires_at=now()-interval '1 second'");
    expect(await get()).toMatchObject({
      available: false,
      note: { state: "expired", title: null },
    });
    await expect(permit(first)).rejects.toThrow("AUDIO_UNAVAILABLE");
  });
});
