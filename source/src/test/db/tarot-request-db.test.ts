// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";

let db: PGlite;
const requestId = "50000000-0000-4000-8000-000000000001";
const hash = "a".repeat(64);
const cards = JSON.stringify(
  ["과거", "현재", "미래"].map((position, i) => ({
    position,
    name: `Card ${i}`,
    meaning: "합성 의미",
  })),
);
const claimSql = (id = requestId, payloadHash = hash) =>
  `SELECT claim_tarot_request('${id}','${payloadHash}') AS result`;
const completeSql = (id = requestId, payload = cards) =>
  `SELECT complete_tarot_request('${id}','${hash}','합성 테스트 질문','${payload}'::jsonb,'합성 해석') AS result`;

beforeAll(async () => {
  db = await createBookingDb({ hardened: false });
  await db.exec(migrationSql("20261025040000_ai_request_guard.sql"));
}, 60_000);
afterAll(async () => {
  await db?.close();
});
beforeEach(async () => {
  await db.exec(
    "DELETE FROM private.tarot_requests; DELETE FROM public.tarot_readings; UPDATE private.ai_runtime_limits SET enabled=true,window_seconds=60,max_requests=3;",
  );
});

describe("AI request guard PostgreSQL ownership and persistence", () => {
  it("persists one reading and returns it for duplicate completion and claim", async () => {
    expect((await asUser(db, IDS.customerA, claimSql())).rows).toEqual([
      { result: { status: "claimed" } },
    ]);
    const first = (await asUser(db, IDS.customerA, completeSql())).rows[0] as {
      result: { id: string; interpretation: string };
    };
    expect(first.result.interpretation).toBe("합성 해석");
    expect((await asUser(db, IDS.customerA, completeSql())).rows[0]).toEqual(first);
    expect((await asUser(db, IDS.customerA, claimSql())).rows).toEqual([
      { result: { status: "completed", reading: first.result } },
    ]);
    const saved = await asUser(
      db,
      IDS.customerA,
      "SELECT user_id,question,interpretation FROM tarot_readings",
    );
    expect(saved.rows).toEqual([
      { user_id: IDS.customerA, question: "합성 테스트 질문", interpretation: "합성 해석" },
    ]);
  });

  it("isolates customer B's reads, completion and identical request ID from A", async () => {
    await asUser(db, IDS.customerA, claimSql());
    await asUser(db, IDS.customerA, completeSql());
    expect((await asUser(db, IDS.customerB, "SELECT * FROM tarot_readings")).rows).toEqual([]);
    await expect(asUser(db, IDS.customerB, completeSql())).rejects.toThrow(/request_mismatch/);
    expect((await asUser(db, IDS.customerB, claimSql())).rows).toEqual([
      { result: { status: "claimed" } },
    ]);
    expect((await asUser(db, IDS.customerB, completeSql())).rows).toHaveLength(1);
    expect((await asUser(db, IDS.customerB, "SELECT user_id FROM tarot_readings")).rows).toEqual([
      { user_id: IDS.customerB },
    ]);
  });

  it("rejects anonymous RPC calls and direct request/limit table access", async () => {
    await expect(asUser(db, null, claimSql())).rejects.toThrow(/permission denied/);
    await expect(asUser(db, IDS.customerA, "SELECT * FROM private.tarot_requests")).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      asUser(db, IDS.customerA, "UPDATE private.ai_runtime_limits SET max_requests=1000"),
    ).rejects.toThrow(/permission denied/);
  });

  it("rejects payload changes, pending duplicate work and failed replay", async () => {
    await asUser(db, IDS.customerA, claimSql());
    expect((await asUser(db, IDS.customerA, claimSql(requestId, "b".repeat(64)))).rows).toEqual([
      { result: { status: "request_conflict" } },
    ]);
    expect((await asUser(db, IDS.customerA, claimSql())).rows).toEqual([
      { result: { status: "running" } },
    ]);
    await asUser(
      db,
      IDS.customerA,
      `SELECT fail_tarot_request('${requestId}','${hash}','timeout')`,
    );
    expect((await asUser(db, IDS.customerA, claimSql())).rows).toEqual([
      { result: { status: "failed" } },
    ]);
    await expect(asUser(db, IDS.customerA, completeSql())).rejects.toThrow(/request_not_running/);
    expect((await db.query("SELECT * FROM tarot_readings")).rows).toEqual([]);
  });

  it("enforces one running request and a configurable per-user burst limit", async () => {
    await db.exec("UPDATE private.ai_runtime_limits SET max_requests=2");
    const second = "50000000-0000-4000-8000-000000000002";
    const third = "50000000-0000-4000-8000-000000000003";
    await asUser(db, IDS.customerA, claimSql());
    expect((await asUser(db, IDS.customerA, claimSql(second))).rows).toEqual([
      { result: { status: "running" } },
    ]);
    await asUser(db, IDS.customerA, completeSql());
    await asUser(db, IDS.customerA, claimSql(second));
    await asUser(db, IDS.customerA, completeSql(second));
    expect((await asUser(db, IDS.customerA, claimSql(third))).rows).toEqual([
      { result: { status: "rate_limited" } },
    ]);
    expect((await asUser(db, IDS.customerB, claimSql(third))).rows).toEqual([
      { result: { status: "claimed" } },
    ]);
  });

  it("fails stale requests permanently and allows disabling new requests", async () => {
    await asUser(db, IDS.customerA, claimSql());
    await db.exec(
      "UPDATE private.tarot_requests SET created_at=clock_timestamp()-interval '10 minutes'",
    );
    expect((await asUser(db, IDS.customerA, claimSql())).rows).toEqual([
      { result: { status: "failed" } },
    ]);
    await db.exec("UPDATE private.ai_runtime_limits SET enabled=false");
    expect(
      (await asUser(db, IDS.customerA, claimSql("50000000-0000-4000-8000-000000000002"))).rows,
    ).toEqual([{ result: { status: "disabled" } }]);
  });

  it("keeps completion atomic when bounded card validation fails", async () => {
    await asUser(db, IDS.customerA, claimSql());
    const invalidCards = JSON.stringify([
      { position: "과거", name: "Card", meaning: "x".repeat(501) },
      { position: "현재", name: "Card2", meaning: "ok" },
      { position: "미래", name: "Card3", meaning: "ok" },
    ]);
    await expect(asUser(db, IDS.customerA, completeSql(requestId, invalidCards))).rejects.toThrow(
      /invalid_cards/,
    );
    expect((await db.query("SELECT * FROM tarot_readings")).rows).toEqual([]);
    expect((await db.query("SELECT status FROM private.tarot_requests")).rows).toEqual([
      { status: "running" },
    ]);
    await asUser(db, IDS.customerA, completeSql());
  });

  it("does not regenerate a reading deleted by its owner", async () => {
    await asUser(db, IDS.customerA, claimSql());
    await asUser(db, IDS.customerA, completeSql());
    await asUser(db, IDS.customerA, "DELETE FROM tarot_readings");
    expect((await asUser(db, IDS.customerA, claimSql())).rows).toEqual([
      { result: { status: "deleted" } },
    ]);
    await expect(asUser(db, IDS.customerA, completeSql())).rejects.toThrow(/reading_deleted/);
  });
});
