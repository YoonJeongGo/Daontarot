// SQL regression using an isolated substitute Auth schema; not official Supabase evidence.
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { asUser, createBookingDb, IDS, migrationSql, seedBooking } from "./booking-db";
type View = {
  actorId: string;
  available: boolean;
  consent: { mine: boolean; peer: boolean; revision: number };
  note: null | {
    id: string;
    title: string | null;
    state: string;
    revision: number;
    expiresAt: string;
  };
};
let db: PGlite;
const quote = (s: string) => "'" + s.replaceAll("'", "''") + "'";
const rpc = async <T = View>(actor: string | null, text: string) =>
  ((await asUser(db, actor, `SELECT ${text} result`)).rows[0] as { result: T }).result;
const view = (actor: string | null = IDS.customerA) =>
  rpc(actor, `public.get_audio_note('${IDS.booking}')`);
const consent = (actor = IDS.customerA, accepted = true, revision = 0, request = randomUUID()) =>
  rpc(
    actor,
    `public.set_audio_note_consent('${IDS.booking}',${accepted},${revision},'${request}')`,
  );
const attach = (request = randomUUID(), title = "비공개 합성 제목", actor = IDS.customerA) =>
  rpc(actor, `public.attach_synthetic_audio_note('${IDS.booking}',${quote(title)},'${request}')`);
const authorize = (value: View, actor = IDS.customerA) =>
  rpc(
    actor,
    `public.authorize_audio_note('${IDS.booking}','${value.note!.id}',${value.note!.revision})`,
  );
const remove = (value: View, request = randomUUID(), actor = IDS.customerA) =>
  rpc(actor, `public.delete_audio_note('${IDS.booking}',${value.note!.revision},'${request}')`);
const both = async () => {
  await consent();
  await consent(IDS.tarotist);
};
beforeAll(async () => {
  db = await createBookingDb();
  await db.exec(migrationSql("20261029100000_reference_audio_notes.sql"));
}, 60000);
beforeEach(async () => {
  await db.exec("TRUNCATE private.audio_note_retention_runs,public.bookings CASCADE");
  await db.query("UPDATE public.tarotists SET user_id=$1 WHERE id=$2", [
    IDS.tarotist,
    IDS.tarotistId,
  ]);
  await seedBooking(db, { status: "completed" });
  await db.query(
    "INSERT INTO private.synthetic_audio_allowlist(booking_id,enabled) VALUES($1,true)",
    [IDS.booking],
  );
});
afterAll(async () => {
  await db?.close();
});
describe("consent-bound synthetic audio notes", () => {
  it("is disabled outside the explicit synthetic booking allowlist and stops reads when disabled", async () => {
    await both();
    const first = await attach();
    await db.query(
      "UPDATE private.synthetic_audio_allowlist SET enabled=false WHERE booking_id=$1",
      [IDS.booking],
    );
    await expect(view()).rejects.toThrow(/AUDIO_DISABLED/);
    await expect(authorize(first)).rejects.toThrow(/AUDIO_DISABLED/);
    expect(await rpc(IDS.customerA, "public.list_audio_note_bookings()")).toMatchObject({
      items: [],
    });
    expect(
      (await db.query("SELECT title,asset_key,state FROM private.audio_notes")).rows[0],
    ).toEqual({ title: null, asset_key: null, state: "withdrawn" });
    await expect(
      asUser(db, IDS.admin, "UPDATE private.synthetic_audio_allowlist SET enabled=true"),
    ).rejects.toThrow(/permission denied/);
  });
  it("requires completed participants and two separately stored explicit consents", async () => {
    expect(await view()).toMatchObject({
      actorId: IDS.customerA,
      available: false,
      note: null,
      consent: { mine: false, peer: false, revision: 0 },
    });
    await expect(attach()).rejects.toThrow(/AUDIO_CONSENT_REQUIRED/);
    await consent();
    await expect(attach()).rejects.toThrow(/AUDIO_CONSENT_REQUIRED/);
    await consent(IDS.tarotist);
    const result = await attach();
    expect(result).toMatchObject({
      available: true,
      note: { title: "비공개 합성 제목", state: "ready" },
      consent: { mine: true, peer: true },
    });
    expect(await view(IDS.tarotist)).toMatchObject({ available: true, note: result.note });
    expect(await authorize(result)).toMatchObject({
      actorId: IDS.customerA,
      assetKey: "zira-synthetic-v1",
    });
    await db.query("UPDATE public.bookings SET status='confirmed' WHERE id=$1", [IDS.booking]);
    await expect(view()).rejects.toThrow(/AUDIO_COMPLETED_REQUIRED/);
  });
  it("denies administrator and all nonparticipants without exposing titles or events", async () => {
    await both();
    const note = await attach();
    for (const actor of [IDS.customerB, IDS.unrelatedTarotist, IDS.admin, IDS.ops]) {
      await expect(view(actor)).rejects.toThrow(/AUDIO_FORBIDDEN/);
      await expect(authorize(note, actor)).rejects.toThrow(/AUDIO_FORBIDDEN/);
      await expect(consent(actor)).rejects.toThrow(/AUDIO_FORBIDDEN/);
      await expect(remove(note, randomUUID(), actor)).rejects.toThrow(/AUDIO_FORBIDDEN/);
      expect((await asUser(db, actor, "SELECT * FROM public.audio_note_events")).rows).toHaveLength(
        0,
      );
      await expect(asUser(db, actor, "SELECT * FROM private.audio_notes")).rejects.toThrow(
        /permission denied/,
      );
    }
    await expect(view(null)).rejects.toThrow(/permission denied for function get_audio_note/);
    const event = (
      await asUser(db, IDS.customerA, "SELECT * FROM public.audio_note_events LIMIT 1")
    ).rows[0];
    expect(Object.keys(event as object).sort()).toEqual(["booking_id", "created_at", "id", "kind"]);
  });
  it("deduplicates creation and consent retries while rejecting changed payloads and stale revisions", async () => {
    const c = randomUUID();
    await consent(IDS.customerA, true, 0, c);
    expect(await consent(IDS.customerA, true, 0, c)).toMatchObject({ consent: { revision: 1 } });
    await expect(consent(IDS.customerA, false, 0, c)).rejects.toThrow(/AUDIO_REQUEST_CONFLICT/);
    await expect(consent(IDS.customerA, false, 0)).rejects.toThrow(/AUDIO_CONFLICT/);
    await consent(IDS.tarotist);
    const request = randomUUID(),
      first = await attach(request);
    expect((await attach(request)).note).toEqual(first.note);
    await expect(attach(request, "다른 제목")).rejects.toThrow(/AUDIO_REQUEST_CONFLICT/);
    await expect(attach()).rejects.toThrow(/AUDIO_TERMINAL_OR_EXISTS/);
    expect((await db.query("SELECT * FROM private.audio_notes")).rows).toHaveLength(1);
  });
  it("withdrawal immediately purges title and file pointer and old grant/create cannot resurrect", async () => {
    const grant = randomUUID(),
      create = randomUUID();
    await consent(IDS.customerA, true, 0, grant);
    await consent(IDS.tarotist);
    const first = await attach(create);
    expect(await consent(IDS.tarotist, false, 1)).toMatchObject({
      available: false,
      note: { state: "withdrawn", title: null },
    });
    await expect(authorize(first)).rejects.toThrow(/AUDIO_UNAVAILABLE/);
    const [stored] = (await db.query("SELECT title,asset_key,deleted_at FROM private.audio_notes"))
      .rows as { title: string | null; asset_key: string | null; deleted_at: string | null }[];
    expect(stored.title).toBeNull();
    expect(stored.asset_key).toBeNull();
    expect(stored.deleted_at).not.toBeNull();
    expect(
      (await db.query("SELECT * FROM private.audio_note_requests WHERE payload_hash IS NOT NULL"))
        .rows,
    ).toHaveLength(0);
    expect(await attach(create)).toMatchObject({
      available: false,
      note: { state: "withdrawn", title: null },
    });
    await consent(IDS.tarotist, true, 2);
    expect((await attach(create)).available).toBe(false);
    expect((await consent(IDS.customerA, true, 0, grant)).note?.title).toBeNull();
  });
  it("deletion is idempotent and clears payload fingerprints while keeping a minimal tombstone", async () => {
    await both();
    const create = randomUUID(),
      first = await attach(create),
      deletion = randomUUID();
    const deleted = await remove(first, deletion);
    expect(deleted).toMatchObject({ available: false, note: { state: "deleted", title: null } });
    expect((await remove(first, deletion)).note).toEqual(deleted.note);
    expect((await attach(create)).note).toEqual(deleted.note);
    await expect(attach(randomUUID(), "복원 시도")).rejects.toThrow(/AUDIO_TERMINAL_OR_EXISTS/);
    expect(
      (await db.query("SELECT * FROM private.audio_note_requests WHERE payload_hash IS NOT NULL"))
        .rows,
    ).toHaveLength(0);
    await expect(authorize(first)).rejects.toThrow(/AUDIO_UNAVAILABLE/);
  });
  it("an expired fixture is immediately unreadable, and the real retention procedure records cleanup", async () => {
    await both();
    const first = await attach();
    // This is a SQL unit fixture, never an adjustment to the real integration clock or records.
    await db.query("UPDATE private.audio_notes SET expires_at=now()-interval '1 second'");
    await db.exec("SELECT private.expire_synthetic_audio_notes()");
    expect(await view()).toMatchObject({
      available: false,
      note: { state: "expired", title: null },
    });
    await expect(authorize(first)).rejects.toThrow(/AUDIO_UNAVAILABLE/);
    const [run] = (
      await db.query("SELECT purged,failed,finished_at FROM private.audio_note_retention_runs")
    ).rows as { purged: number; failed: number; finished_at: string }[];
    expect(run.purged).toBe(1);
    expect(run.failed).toBe(0);
    expect(run.finished_at).not.toBeNull();
    await db.exec("SELECT private.expire_synthetic_audio_notes()");
    expect(
      (await db.query("SELECT count(*)::int n FROM public.audio_note_events WHERE kind='expired'"))
        .rows[0],
    ).toEqual({ n: 1 });
    await expect(
      asUser(db, IDS.admin, "SELECT private.expire_synthetic_audio_notes()"),
    ).rejects.toThrow(/permission denied/);
  });
  it("read-time expiry also removes content before the next scheduled cleanup", async () => {
    await both();
    const first = await attach();
    await db.query("UPDATE private.audio_notes SET expires_at=now()-interval '1 second'");
    await expect(authorize(first)).rejects.toThrow(/AUDIO_UNAVAILABLE/);
    // A rejected SQL statement rolls its writes back; get remains a successful purge transaction.
    expect(await view()).toMatchObject({ note: { state: "expired", title: null } });
    expect((await db.query("SELECT asset_key FROM private.audio_notes")).rows[0]).toEqual({
      asset_key: null,
    });
  });
  it("counselor relinking clears old content and does not transfer prior consent or private note metadata", async () => {
    await both();
    const first = await attach();
    await db.query("UPDATE public.tarotists SET user_id=$1 WHERE id=$2", [
      IDS.unrelatedTarotist,
      IDS.tarotistId,
    ]);
    await expect(view(IDS.tarotist)).rejects.toThrow(/AUDIO_FORBIDDEN/);
    await expect(authorize(first, IDS.unrelatedTarotist)).rejects.toThrow(/AUDIO_UNAVAILABLE/);
    expect(await view()).toMatchObject({
      available: false,
      note: null,
      consent: { mine: false, peer: false },
    });
    expect(await view(IDS.unrelatedTarotist)).toMatchObject({ available: false, note: null });
    expect(
      (await db.query("SELECT title,asset_key,state FROM private.audio_notes")).rows[0],
    ).toEqual({ title: null, asset_key: null, state: "withdrawn" });
  });
});
