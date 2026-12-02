// Disposable PGlite with synthetic Auth/data; not a native Supabase/Auth acceptance.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";
import { popularTopicsSchema, type PopularTopics } from "@/lib/catalog-discovery";

let db: PGlite;
const actors = [
  IDS.customerA,
  IDS.customerB,
  IDS.tarotist,
  IDS.unrelatedTarotist,
  IDS.admin,
  IDS.ops,
];
const expression = "public.get_catalog_popular_topics()";
const metadata = () =>
  db.query(
    "SELECT proowner,proacl::text,prosecdef,provolatile,proconfig FROM pg_proc WHERE oid='public.get_catalog_popular_topics()'::regprocedure",
  );
async function rpc<T>(actor: string | null, sql = expression): Promise<T> {
  return ((await asUser(db, actor, `SELECT ${sql} value`)).rows[0] as { value: T }).value;
}
const select = (actor: string, topic = "진로") =>
  rpc(actor, `public.record_catalog_topic('${topic}')`);
let preserved: { metadata: boolean; selections: boolean; history: boolean };
let oldProjection: unknown;
beforeAll(async () => {
  db = await createBookingDb();
  for (const file of [
    "20261026010000_payment_sandbox.sql",
    "20261026020000_availability_customer_blocks.sql",
    "20261026030000_reviews_presence_rankings.sql",
    "20261027010000_rank_cache_safeupdate.sql",
    "20261027020000_reference_catalog.sql",
    "20261027050000_reference_catalog_extensions.sql",
  ])
    await db.exec(migrationSql(file));
  await select(actors[0]);
  await rpc(actors[0], "public.record_catalog_search('개인 연락처가 포함된 검색')");
  oldProjection = await rpc(null);
  const priorMetadata = (await metadata()).rows;
  const priorSelections = (
    await db.query(
      "SELECT * FROM private.catalog_topic_selections ORDER BY user_id,topic,selected_on",
    )
  ).rows;
  const priorHistory = (
    await db.query("SELECT * FROM private.catalog_search_history ORDER BY user_id,query")
  ).rows;
  await db.exec(migrationSql("20261102020000_catalog_popular_topic_snapshot.sql"));
  preserved = {
    metadata: JSON.stringify(priorMetadata) === JSON.stringify((await metadata()).rows),
    selections:
      JSON.stringify(priorSelections) ===
      JSON.stringify(
        (
          await db.query(
            "SELECT * FROM private.catalog_topic_selections ORDER BY user_id,topic,selected_on",
          )
        ).rows,
      ),
    history:
      JSON.stringify(priorHistory) ===
      JSON.stringify(
        (await db.query("SELECT * FROM private.catalog_search_history ORDER BY user_id,query"))
          .rows,
      ),
  };
});
beforeEach(async () => {
  await db.exec(
    "DELETE FROM private.catalog_topic_selections; DELETE FROM private.catalog_search_history",
  );
});
afterAll(async () => {
  await db?.close();
});

describe("fixed-topic snapshot append SQL", () => {
  it("preserves old projection compatibility, ACL/security metadata and existing private data", () => {
    expect(popularTopicsSchema.parse(oldProjection)).toEqual({
      days: 7,
      minimumMembers: 5,
      items: [],
    });
    expect(preserved).toEqual({ metadata: true, selections: true, history: true });
  });
  it("returns server statement time and the same inclusive seven Korean dates even when empty", async () => {
    const row = (
      await asUser(
        db,
        null,
        `SELECT ${expression} value,statement_timestamp()::text now,(statement_timestamp() AT TIME ZONE 'Asia/Seoul')::date::text today`,
      )
    ).rows[0] as { value: PopularTopics; now: string; today: string };
    const value = popularTopicsSchema.parse(row.value);
    expect(Date.parse(value.computedAt!)).toBe(Date.parse(row.now));
    expect(value.windowEnd).toBe(row.today);
    expect(Date.parse(value.windowEnd!) - Date.parse(value.windowStart!)).toBe(6 * 86_400_000);
    expect(value.items).toEqual([]);
    expect(value.timeZone).toBe("Asia/Seoul");
  });
  it("preserves distinct-member threshold, same-day dedup, stable rank order and public projection", async () => {
    for (const actor of actors.slice(0, 4)) await select(actor);
    await select(actors[0]);
    expect((await rpc<PopularTopics>(null)).items).toEqual([]);
    await select(actors[4]);
    for (const actor of actors) await select(actor, "연애");
    for (const actor of actors.slice(0, 5)) await select(actor, "가족");
    const publicResult = popularTopicsSchema.parse(await rpc(null));
    expect(publicResult.items).toEqual([{ topic: "연애" }, { topic: "가족" }, { topic: "진로" }]);
    expect((await rpc<PopularTopics>(actors[0])).items).toEqual(publicResult.items);
    expect(Object.keys(publicResult).sort()).toEqual([
      "computedAt",
      "days",
      "items",
      "minimumMembers",
      "timeZone",
      "windowEnd",
      "windowStart",
    ]);
    expect(
      (
        await db.query(
          "SELECT count(*)::integer n FROM private.catalog_topic_selections WHERE topic='진로'",
        )
      ).rows[0],
    ).toEqual({ n: 5 });
  });
  it("includes the first Korean date and excludes expired or future dates without changing thresholds", async () => {
    for (const actor of actors.slice(0, 5)) await select(actor);
    await db.query(
      "UPDATE private.catalog_topic_selections SET selected_on=(statement_timestamp() AT TIME ZONE 'Asia/Seoul')::date-6",
    );
    expect((await rpc<PopularTopics>(null)).items).toEqual([{ topic: "진로" }]);
    await db.query(
      "UPDATE private.catalog_topic_selections SET selected_on=(statement_timestamp() AT TIME ZONE 'Asia/Seoul')::date-7 WHERE user_id=$1",
      [actors[0]],
    );
    expect((await rpc<PopularTopics>(null)).items).toEqual([]);
    await db.query(
      "UPDATE private.catalog_topic_selections SET selected_on=(statement_timestamp() AT TIME ZONE 'Asia/Seoul')::date+1 WHERE user_id=$1",
      [actors[0]],
    );
    expect((await rpc<PopularTopics>(null)).items).toEqual([]);
  });
  it("does not turn private free searches into public topics or add private-table access", async () => {
    await rpc(actors[0], "public.record_catalog_search('개인 연락처가 포함된 검색')");
    await expect(select(actors[0], "개인 연락처가 포함된 검색")).rejects.toThrow(/Unsupported/);
    await expect(rpc(null, "public.record_catalog_topic('진로')")).rejects.toThrow(
      /permission denied/,
    );
    for (const actor of [null, actors[0], IDS.admin]) {
      await expect(
        asUser(db, actor, "SELECT * FROM private.catalog_topic_selections"),
      ).rejects.toThrow(/permission denied/);
      await expect(
        asUser(db, actor, "SELECT * FROM private.catalog_search_history"),
      ).rejects.toThrow(/permission denied/);
    }
    const result = await rpc<PopularTopics>(null);
    expect(result.items).toEqual([]);
    expect(JSON.stringify(result)).not.toContain("개인 연락처");
  });
  it("does not publish nonfixed topics even if a legacy private row bypassed the recording RPC", async () => {
    // Deliberate corrupt data in this disposable DB only, never native fixture preparation.
    for (const actor of actors.slice(0, 5))
      await db.query(
        "INSERT INTO private.catalog_topic_selections(user_id,topic,selected_on) VALUES($1,'개인 연락처가 포함된 검색',(statement_timestamp() AT TIME ZONE 'Asia/Seoul')::date)",
        [actor],
      );
    expect((await rpc<PopularTopics>(null)).items).toEqual([]);
  });
});
