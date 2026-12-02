// PGlite subset only. Clock/expiry fixtures here do not establish natural native cron execution.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";
let db: PGlite;
const q = (s: string) => `'${s.replaceAll("'", "''")}'`,
  request = () => q(randomUUID());
type Sale = {
  id: string;
  seriesId: string;
  round: number;
  revision: number;
  phase: string;
  remaining: number;
  trialPrice: number;
  published: boolean;
};
type Claim = {
  id: string;
  revision: number;
  status: string;
  snapshot: { trialPrice: number };
  quantity: number;
};
async function rpc<T>(user: string | null, name: string, args = ""): Promise<T> {
  return ((await asUser(db, user, `SELECT public.${name}(${args}) value`)).rows[0] as { value: T })
    .value;
}
const save = async (
  stock = 1,
  price = 1200,
  old?: Sale,
  previous?: Sale,
  user = IDS.tarotist,
  token = request(),
) =>
  (
    await rpc<{ sale: Sale }>(
      user,
      "trial_flash_save",
      `${old ? q(old.id) : "null"},${previous ? q(previous.id) : "null"},'${IDS.tarotistId}','합성 시험 상품',now()+interval '10 minutes',now()+interval '1 day',${price},${stock},2,2,${old?.revision ?? 0},${token}`,
    )
  ).sale;
const publish = async (sale: Sale, value = true, user = IDS.tarotist) =>
  (
    await rpc<{ sale: Sale }>(
      user,
      "trial_flash_publish",
      `${q(sale.id)},${value},${sale.revision},${request()}`,
    )
  ).sale;
async function active(stock = 1) {
  let sale = await save(stock);
  sale = await publish(sale);
  await db.exec(
    `UPDATE private.trial_flash_sales SET starts_at=now()-interval '1 minute' WHERE id=${q(sale.id)};SELECT private.trial_flash_sync(${q(sale.id)})`,
  );
  return sale;
}
const claim = async (sale: Sale, user = IDS.customerA, quantity = 1, token = request()) =>
  (await rpc<{ claim: Claim }>(user, "trial_flash_claim", `${q(sale.id)},${quantity},${token}`))
    .claim;
const cancel = async (c: Claim, user = IDS.customerA, token = request()) =>
  (await rpc<{ claim: Claim }>(user, "trial_flash_cancel", `${q(c.id)},${c.revision},${token}`))
    .claim;
const get = async (sale: Sale, user = IDS.customerA) =>
  (await rpc<{ sale: Sale }>(user, "trial_flash_get", q(sale.id))).sale;
const dispatch = () => db.query("SELECT private.process_trial_flash_sales() value");
beforeAll(async () => {
  db = await createBookingDb();
  await db.exec(migrationSql("20261026020000_availability_customer_blocks.sql"));
  const notifications = migrationSql("20261028020000_reference_replies_notifications.sql");
  await db.exec(
    notifications.slice(
      notifications.indexOf("ALTER TABLE public.notifications ADD COLUMN event_key"),
      notifications.indexOf("-- Closed vocabulary"),
    ),
  );
  await db.exec(migrationSql("20261029070000_reference_counselor_subscriptions.sql"));
  // Existing benefit participant gate metadata, with no wallet/coupon/point operations.
  await db.exec(
    "CREATE TABLE private.benefit_test_participants(user_id uuid PRIMARY KEY REFERENCES auth.users(id))",
  );
  await db.exec(migrationSql("20261029130000_reference_trial_flash_inventory.sql"));
  await db.exec(migrationSql("20261029160000_trial_flash_participant_scope.sql"));
  await db.exec(migrationSql("20261029170000_trial_flash_list_record_scope.sql"));
  await db.exec(
    `UPDATE private.trial_flash_settings SET allow_test=true;INSERT INTO private.benefit_test_participants VALUES('${IDS.customerA}'),('${IDS.customerB}')`,
  );
}, 60000);
afterAll(async () => {
  await db?.close();
});
describe("trial booking-product inventory, ownership and reopening events", () => {
  it("defaults the separate trial participant gate to empty without expanding benefit eligibility", async () => {
    await expect(rpc(IDS.customerA, "trial_flash_list")).rejects.toThrow("FLASH_UNAVAILABLE");
    await expect(rpc(IDS.tarotist, "trial_flash_management")).rejects.toThrow("FLASH_UNAVAILABLE");
    await expect(
      asUser(db, IDS.customerA, "SELECT * FROM private.trial_flash_participants"),
    ).rejects.toThrow(/permission/);
    expect(
      (await db.query("SELECT count(*)::int n FROM private.benefit_test_participants")).rows[0],
    ).toEqual({ n: 2 });
    await db.exec("INSERT INTO private.trial_flash_participants SELECT id FROM auth.users");
    expect((await rpc<{ items: unknown[] }>(IDS.tarotist, "trial_flash_management")).items).toEqual(
      [],
    );
    const empty = await rpc<{ items: unknown[]; total: number }>(
      IDS.customerA,
      "trial_flash_list",
      "1,false",
    );
    expect(empty.items).toEqual([]);
    expect(empty.total).toBe(0);
    expect(
      (await db.query("SELECT count(*)::int n FROM private.benefit_test_participants")).rows[0],
    ).toEqual({ n: 2 });
  });
  it("keeps the trial gate, anonymous and unrelated manager denied", async () => {
    await expect(rpc(null, "trial_flash_list")).rejects.toThrow();
    await expect(save(1, 1200, undefined, undefined, IDS.customerA)).rejects.toThrow(
      "FLASH_FORBIDDEN",
    );
    await expect(save(1, 1200, undefined, undefined, IDS.unrelatedTarotist)).rejects.toThrow(
      "FLASH_FORBIDDEN",
    );
    await db.exec("UPDATE private.trial_flash_settings SET allow_test=false");
    await expect(rpc(IDS.customerA, "trial_flash_list")).rejects.toThrow("FLASH_UNAVAILABLE");
    await db.exec("UPDATE private.trial_flash_settings SET allow_test=true");
  });
  it("rejects unsupported price, hidden details and private table access", async () => {
    await expect(save(1, 99999999)).rejects.toThrow("FLASH_INVALID_PRICE");
    const sale = await save();
    await expect(get(sale)).rejects.toThrow("FLASH_UNAVAILABLE");
    await expect(
      asUser(db, IDS.customerA, "SELECT * FROM private.trial_flash_sales"),
    ).rejects.toThrow(/permission/);
    await expect(
      asUser(db, IDS.customerA, "SELECT private.process_trial_flash_sales()"),
    ).rejects.toThrow(/permission/);
  });
  it("lists published inventory and only the caller's own claims through the successful list path", async () => {
    const sale = await active(2),
      c = await claim(sale);
    const listed = await rpc<{ items: Sale[]; total: number; page: number }>(
      IDS.customerB,
      "trial_flash_list",
      "1,false",
    );
    expect(listed.items.find((item) => item.id === sale.id)).toMatchObject({
      phase: "available",
      remaining: 1,
      trialPrice: 1200,
    });
    expect(listed.total).toBe(1);
    const mine = await rpc<{ items: Claim[]; total: number }>(
      IDS.customerA,
      "trial_flash_list",
      "1,true",
    );
    expect(mine.items.map((item) => item.id)).toEqual([c.id]);
    const foreign = await rpc<{ items: Claim[]; total: number }>(
      IDS.customerB,
      "trial_flash_list",
      "1,true",
    );
    expect(foreign.items).toEqual([]);
    expect(foreign.total).toBe(0);
    const last = await rpc<{ items: Sale[]; page: number }>(
      IDS.customerA,
      "trial_flash_list",
      "10000,false",
    );
    expect(last.page).toBe(1);
    expect(last.items.map((item) => item.id)).toEqual([sale.id]);
    await publish(sale, false);
    expect(
      (await rpc<{ items: Sale[] }>(IDS.customerA, "trial_flash_list", "1,false")).items,
    ).toEqual([]);
    expect(
      (await rpc<{ items: Claim[] }>(IDS.customerA, "trial_flash_list", "1,true")).items[0],
    ).toMatchObject({ id: c.id, saleAvailable: false });
  });
  it("uses server stock and price; the last unit can only be held once", async () => {
    const sale = await active();
    const first = await claim(sale);
    expect(first.snapshot.trialPrice).toBe(1200);
    expect((await get(sale)).phase).toBe("sold_out");
    await expect(claim(sale, IDS.customerB)).rejects.toThrow("FLASH_UNAVAILABLE");
    expect((await get(sale)).remaining).toBe(0);
  });
  it("retries identical claim without consuming again and rejects request mismatch", async () => {
    const sale = await active(3),
      token = request();
    const first = await claim(sale, IDS.customerA, 1, token);
    expect(await claim(sale, IDS.customerA, 1, token)).toEqual(first);
    await expect(claim(sale, IDS.customerA, 2, token)).rejects.toThrow("FLASH_REQUEST_CONFLICT");
    expect((await get(sale)).remaining).toBe(2);
    await claim(sale);
    await expect(claim(sale)).rejects.toThrow("FLASH_USER_LIMIT");
    await expect(claim(sale, IDS.tarotist)).rejects.toThrow("FLASH_SELF_CLAIM");
  });
  it("cancels only owned holds once and records the genuine stock reopening transition", async () => {
    const sale = await active(),
      first = await claim(sale),
      token = request();
    await expect(cancel(first, IDS.customerB)).rejects.toThrow("FLASH_FORBIDDEN");
    const ended = await cancel(first, IDS.customerA, token);
    expect(ended.status).toBe("cancelled");
    expect(await cancel(first, IDS.customerA, token)).toEqual(ended);
    expect((await get(sale)).remaining).toBe(1);
    expect(
      (
        await db.query(
          `SELECT reason FROM private.trial_flash_reopen_events WHERE sale_id=${q(sale.id)}`,
        )
      ).rows,
    ).toEqual([{ reason: "stock_restored" }]);
    await expect(cancel(first)).rejects.toThrow("FLASH_CONFLICT");
  });
  it("expires fixture holds once, preserving immutable price/quantity snapshots", async () => {
    const sale = await active(),
      c = await claim(sale);
    await db.exec(
      `UPDATE private.trial_flash_claims SET expires_at=now()-interval '1 second' WHERE id=${q(c.id)}`,
    );
    expect((await get(sale)).remaining).toBe(1);
    expect((await get(sale)).remaining).toBe(1);
    const current = (
      await db.query(
        `SELECT status,snapshot->>'trialPrice' price FROM private.trial_flash_claims WHERE id=${q(c.id)}`,
      )
    ).rows[0];
    expect(current).toEqual({ status: "expired", price: "1200" });
    expect(
      (
        await db.query(
          `SELECT count(*)::int n FROM private.trial_flash_audit WHERE claim_id=${q(c.id)} AND action='expire'`,
        )
      ).rows[0],
    ).toEqual({ n: 1 });
  });
  it("price/stock revisions preserve earlier holds and reject stale config or insufficient stock", async () => {
    const sale = await active(3),
      c = await claim(sale, IDS.customerA, 2);
    await expect(save(1, 1400, sale)).rejects.toThrow("FLASH_STOCK_BELOW_HELD");
    const edited = await save(4, 1400, sale);
    await expect(save(4, 1500, sale)).rejects.toThrow("FLASH_CONFLICT");
    expect(edited.trialPrice).toBe(1400);
    expect(
      (
        await db.query(
          `SELECT snapshot->>'trialPrice' price,quantity FROM private.trial_flash_claims WHERE id=${q(c.id)}`,
        )
      ).rows[0],
    ).toEqual({ price: "1200", quantity: 2 });
  });
  it("private/ended sales reject fresh claims but preserve owner history and cancellation", async () => {
    const sale = await active(),
      c = await claim(sale),
      hidden = await publish(sale, false);
    expect(hidden.published).toBe(false);
    await expect(get(sale)).rejects.toThrow("FLASH_UNAVAILABLE");
    await expect(claim(sale, IDS.customerB)).rejects.toThrow("FLASH_UNAVAILABLE");
    expect((await cancel(c)).status).toBe("cancelled");
    const mine = await rpc<{ items: Claim[] }>(IDS.customerA, "trial_flash_list", "1,true");
    expect(mine.items.some((item) => item.id === c.id)).toBe(true);
  });
  it("sends reopening once to current consent, not on the initial timer opening", async () => {
    const sub = await rpc<{ revision: number }>(
      IDS.customerA,
      "counselor_subscription_set",
      `'${IDS.tarotistId}','flash_trial',true,0,${request()}`,
    );
    expect(sub.revision).toBe(1);
    const sale = await active();
    await dispatch();
    expect(
      (
        await db.query(
          `SELECT count(*)::int n FROM private.trial_flash_reopen_events WHERE sale_id=${q(sale.id)}`,
        )
      ).rows[0],
    ).toEqual({ n: 0 });
    const c = await claim(sale);
    await cancel(c);
    await dispatch();
    await dispatch();
    expect(
      (
        await db.query(
          `SELECT count(*)::int n FROM private.trial_flash_deliveries d JOIN private.trial_flash_reopen_events e ON e.id=d.event_id WHERE e.sale_id=${q(sale.id)}`,
        )
      ).rows[0],
    ).toEqual({ n: 1 });
  });
  it("suppresses a hidden target event and never later replays it after publication", async () => {
    const sale = await active(),
      c = await claim(sale);
    await cancel(c);
    const hidden = await publish(sale, false);
    await dispatch();
    await publish(hidden, true);
    await dispatch();
    expect(
      (
        await db.query(
          `SELECT suppressed FROM private.trial_flash_reopen_events WHERE sale_id=${q(sale.id)}`,
        )
      ).rows,
    ).toEqual([{ suppressed: true }]);
    expect(
      (
        await db.query(
          `SELECT count(*)::int n FROM private.trial_flash_deliveries d JOIN private.trial_flash_reopen_events e ON e.id=d.event_id WHERE e.sale_id=${q(sale.id)}`,
        )
      ).rows[0],
    ).toEqual({ n: 0 });
  });
  it("opens a distinct next round only after stopping the previous round", async () => {
    const sale = await active();
    await claim(sale);
    await expect(save(1, 1100, undefined, sale)).rejects.toThrow("FLASH_ROUND_CONFLICT");
    await publish(sale, false);
    const next = await save(2, 1100, undefined, sale);
    expect(next.seriesId).toBe(sale.seriesId);
    expect(next.round).toBe(2);
    await publish(next);
    await db.exec(
      `UPDATE private.trial_flash_sales SET starts_at=now()-interval '1 minute' WHERE id=${q(next.id)};SELECT private.trial_flash_sync(${q(next.id)})`,
    );
    expect(
      (
        await db.query(
          `SELECT reason,round_no FROM private.trial_flash_reopen_events WHERE sale_id=${q(next.id)}`,
        )
      ).rows,
    ).toEqual([{ reason: "new_round", round_no: 2 }]);
  });
  it("re-subscription skips an old queued transition but can receive the next one", async () => {
    const sale = await active(),
      first = await claim(sale);
    await cancel(first);
    const list = await rpc<{ items: { kind: string; revision: number }[] }>(
      IDS.customerA,
      "counselor_subscription_list",
    );
    const revision = list.items.find((s) => s.kind === "flash_trial")!.revision;
    await rpc(
      IDS.customerA,
      "counselor_subscription_set",
      `'${IDS.tarotistId}','flash_trial',false,${revision},${request()}`,
    );
    await rpc(
      IDS.customerA,
      "counselor_subscription_set",
      `'${IDS.tarotistId}','flash_trial',true,${revision + 1},${request()}`,
    );
    await dispatch();
    expect(
      (
        await db.query(
          `SELECT count(*)::int n FROM private.trial_flash_deliveries d JOIN private.trial_flash_reopen_events e ON e.id=d.event_id WHERE e.sale_id=${q(sale.id)}`,
        )
      ).rows[0],
    ).toEqual({ n: 0 });
    const second = await claim(sale);
    await cancel(second);
    await dispatch();
    expect(
      (
        await db.query(
          `SELECT count(*)::int n FROM private.trial_flash_deliveries d JOIN private.trial_flash_reopen_events e ON e.id=d.event_id WHERE e.sale_id=${q(sale.id)}`,
        )
      ).rows[0],
    ).toEqual({ n: 1 });
  });
  it("uses current profile ownership for management after a synthetic relink", async () => {
    const sale = await save();
    await db.exec(
      `UPDATE public.tarotists SET user_id='${IDS.unrelatedTarotist}' WHERE id='${IDS.tarotistId}'`,
    );
    try {
      await expect(publish(sale)).rejects.toThrow("FLASH_FORBIDDEN");
      expect((await publish(sale, true, IDS.unrelatedTarotist)).published).toBe(true);
      await expect(rpc(IDS.tarotist, "trial_flash_audit", q(sale.id))).rejects.toThrow(
        "FLASH_FORBIDDEN",
      );
    } finally {
      await db.exec(
        `UPDATE public.tarotists SET user_id='${IDS.tarotist}' WHERE id='${IDS.tarotistId}'`,
      );
    }
  });
  it("rejects a sale that ends after transaction start and expires elapsed holds using live time", async () => {
    const sale = await active(),
      c = await claim(sale);
    await db.exec(
      `BEGIN;UPDATE private.trial_flash_claims SET expires_at=clock_timestamp()+interval '100 milliseconds' WHERE id=${q(c.id)};SET LOCAL ROLE authenticated;SELECT set_config('request.jwt.claim.sub','${IDS.customerA}',true)`,
    );
    try {
      await new Promise((resolve) => setTimeout(resolve, 180));
      const result = await db.query<{ value: { sale: Sale } }>(
        `SELECT public.trial_flash_get(${q(sale.id)}) value`,
      );
      expect(result.rows[0].value.sale.remaining).toBe(1);
      expect(result.rows[0].value.sale.phase).toBe("available");
    } finally {
      await db.exec("ROLLBACK");
    }
    const open = await active();
    await db.exec(
      `BEGIN;UPDATE private.trial_flash_sales SET ends_at=clock_timestamp()+interval '100 milliseconds' WHERE id=${q(open.id)};SET LOCAL ROLE authenticated;SELECT set_config('request.jwt.claim.sub','${IDS.customerB}',true)`,
    );
    try {
      await new Promise((resolve) => setTimeout(resolve, 180));
      await expect(
        db.query(`SELECT public.trial_flash_claim(${q(open.id)},1,${request()})`),
      ).rejects.toThrow("FLASH_UNAVAILABLE");
    } finally {
      await db.exec("ROLLBACK");
    }
  });
  it("does not backdate a new hold to transaction start or publish/create an already elapsed window", async () => {
    const sale = await active();
    await db.exec(
      `BEGIN;SET LOCAL ROLE authenticated;SELECT set_config('request.jwt.claim.sub','${IDS.customerA}',true)`,
    );
    try {
      await new Promise((resolve) => setTimeout(resolve, 180));
      const result = await db.query<{ valid: boolean }>(
        `WITH c AS (SELECT public.trial_flash_claim(${q(sale.id)},1,${request()}) value) SELECT (value->'claim'->>'expiresAt')::timestamptz > now()+interval '120.1 seconds' valid FROM c`,
      );
      expect(result.rows[0].valid).toBe(true);
    } finally {
      await db.exec("ROLLBACK");
    }
    const hidden = await save();
    await db.exec(
      `BEGIN;UPDATE private.trial_flash_sales SET starts_at=clock_timestamp()-interval '1 minute',ends_at=clock_timestamp()+interval '100 milliseconds' WHERE id=${q(hidden.id)};SET LOCAL ROLE authenticated;SELECT set_config('request.jwt.claim.sub','${IDS.tarotist}',true)`,
    );
    try {
      await new Promise((resolve) => setTimeout(resolve, 180));
      await expect(
        db.query(
          `SELECT public.trial_flash_publish(${q(hidden.id)},true,${hidden.revision},${request()})`,
        ),
      ).rejects.toThrow("FLASH_UNAVAILABLE");
    } finally {
      await db.exec("ROLLBACK");
    }
    await db.exec(
      `BEGIN;SET LOCAL ROLE authenticated;SELECT set_config('request.jwt.claim.sub','${IDS.tarotist}',true)`,
    );
    try {
      await new Promise((resolve) => setTimeout(resolve, 180));
      await expect(
        db.query(
          `SELECT public.trial_flash_save(null,null,'${IDS.tarotistId}','경계 시험',now()+interval '100 milliseconds',now()+interval '1 day',1200,1,1,1,0,${request()})`,
        ),
      ).rejects.toThrow("FLASH_FUTURE_REQUIRED");
    } finally {
      await db.exec("ROLLBACK");
    }
  });
});
