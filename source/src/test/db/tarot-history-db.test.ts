// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";
let db: PGlite;
const request = "50000000-0000-4000-8000-000000000001",
  hash = "a".repeat(64);
const cards = JSON.stringify(
  ["과거", "현재", "미래"].map((position, i) => ({ position, name: `카드${i}`, meaning: "합성" })),
);
const claim = `SELECT claim_tarot_request('${request}','${hash}') AS result`;
const complete = `SELECT complete_tarot_request('${request}','${hash}','합성 질문','${cards}'::jsonb,'합성 해석') AS result`;
beforeAll(async () => {
  db = await createBookingDb({ hardened: false });
  await db.exec(migrationSql("20261025040000_ai_request_guard.sql"));
  await db.exec(migrationSql("20261026040000_tarot_history.sql"));
}, 60_000);
afterAll(async () => {
  await db?.close();
});
beforeEach(async () => {
  await db.exec("DELETE FROM private.tarot_requests; DELETE FROM tarot_readings;");
});
describe("AI history ownership, stable cursor and physical deletion", () => {
  it("orders tied timestamps by immutable id and excludes new insertions from a page snapshot", async () => {
    await db.exec(`INSERT INTO tarot_readings(user_id,question,cards,interpretation,created_at)
      SELECT '${IDS.customerA}','합성 질문','${cards}'::jsonb,'합성 해석','2026-01-01' FROM generate_series(1,13);`);
    const first = (
      await asUser(db, IDS.customerA, "SELECT list_own_tarot_history(NULL,NULL,NULL,10) AS result")
    ).rows[0] as {
      result: { items: { id: string; created_at: string }[]; total: number; snapshot: string };
    };
    expect(first.result.total).toBe(13);
    expect(first.result.items).toHaveLength(11);
    const last = first.result.items[9];
    await db.exec(
      `INSERT INTO tarot_readings(user_id,question,cards,interpretation) VALUES('${IDS.customerA}','새 합성','${cards}','해석')`,
    );
    const second = (
      await asUser(
        db,
        IDS.customerA,
        `SELECT list_own_tarot_history('${last.created_at}','${last.id}','${first.result.snapshot}',10) AS result`,
      )
    ).rows[0] as typeof first;
    expect(second.result.total).toBe(13);
    expect(second.result.items).toHaveLength(3);
    expect(
      new Set([...first.result.items.slice(0, 10), ...second.result.items].map((x) => x.id)).size,
    ).toBe(13);
    expect(
      (await asUser(db, IDS.customerB, "SELECT list_own_tarot_history() AS result")).rows[0],
    ).toMatchObject({ result: { items: [], total: 0 } });
  });
  it("rejects anonymous and invalid cursor and does not expose another owner's content", async () => {
    await expect(asUser(db, null, "SELECT list_own_tarot_history()")).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      asUser(db, IDS.customerA, "SELECT list_own_tarot_history(now(),NULL,NULL,10)"),
    ).rejects.toThrow(/invalid_cursor/);
    await expect(
      asUser(db, IDS.customerA, "SELECT list_own_tarot_history(NULL,NULL,NULL,1000)"),
    ).rejects.toThrow(/invalid_cursor/);
  });
  it("physically removes content, retains minimal request ledger, and refuses regeneration", async () => {
    await asUser(db, IDS.customerA, claim);
    const saved = (await asUser(db, IDS.customerA, complete)).rows[0] as { result: { id: string } };
    const deletion = `SELECT delete_own_tarot_reading('${saved.result.id}') AS result`;
    expect((await asUser(db, IDS.customerB, deletion)).rows[0]).toMatchObject({
      result: { deleted: false },
    });
    expect((await asUser(db, IDS.customerA, deletion)).rows[0]).toMatchObject({
      result: { deleted: true },
    });
    expect((await asUser(db, IDS.customerA, deletion)).rows[0]).toMatchObject({
      result: { deleted: false },
    });
    expect((await db.query("SELECT question,interpretation FROM tarot_readings")).rows).toEqual([]);
    expect((await db.query("SELECT status,reading_id FROM private.tarot_requests")).rows).toEqual([
      { status: "completed", reading_id: null },
    ]);
    expect((await asUser(db, IDS.customerA, claim)).rows[0]).toEqual({
      result: { status: "deleted" },
    });
    await expect(asUser(db, IDS.customerA, complete)).rejects.toThrow(/reading_deleted/);
    await expect(asUser(db, IDS.customerA, "DELETE FROM tarot_readings")).rejects.toThrow(
      /permission denied/,
    );
  });
});
