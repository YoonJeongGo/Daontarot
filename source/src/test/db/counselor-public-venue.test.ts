import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";
import type { VenueState } from "@/lib/counselor-venue";

let db: PGlite;
const id = IDS.tarotistId,
  other = IDS.otherTarotistId;
const quote = (v: string) => "'" + v.replaceAll("'", "''") + "'";
async function rpc<T>(actor: string | null, sql: string) {
  const row = (await asUser(db, actor, "SELECT public." + sql + " AS v")).rows[0] as { v: T };
  return row.v;
}
const get = (actor: string | null, counselorId = id) =>
  rpc<VenueState>(actor, `get_managed_counselor_venue('${counselorId}')`);
const change = (
  actor: string,
  action: string,
  revision: number,
  value?: string,
  counselorId = id,
) =>
  rpc<VenueState>(
    actor,
    `change_counselor_venue('${counselorId}',${quote(action)},${revision},${value === undefined ? "NULL" : quote(value)})`,
  );
const profile = (counselorId = id) =>
  rpc<Record<string, unknown>>(null, `get_catalog_counselor('${counselorId}')`);

beforeAll(async () => {
  db = await createBookingDb({}, new PGlite({ extensions: { btree_gist, pgcrypto } }));
  await db.exec("CREATE SCHEMA extensions; CREATE EXTENSION pgcrypto WITH SCHEMA extensions");
  for (const file of [
    "20261026010000_payment_sandbox.sql",
    "20261026020000_availability_customer_blocks.sql",
    "20261026030000_reviews_presence_rankings.sql",
    "20261027010000_rank_cache_safeupdate.sql",
    "20261027020000_reference_catalog.sql",
    "20261103010000_catalog_blog_link_moderation.sql",
    "20261130050000_counselor_public_venue.sql",
  ])
    await db.exec(migrationSql(file));
}, 60000);
afterAll(async () => await db?.close());

describe("public venue consent and separate private drafts in disposable SQL", () => {
  it("keeps staged drafts separate, requires explicit publication and withdraws without deleting the draft", async () => {
    const fresh = await get(IDS.tarotist);
    expect(fresh).toEqual({
      counselorId: id,
      actorId: IDS.tarotist,
      draft: "",
      published: null,
      revision: 0,
    });
    expect((await profile()).venueNote).toBeNull();
    const first = await change(IDS.tarotist, "save", 0, "가온센터 1층 안내대");
    expect(first.revision).toBe(1);
    expect(await profile()).toMatchObject({ id, venueNote: null });
    await expect(change(IDS.tarotist, "publish", 0)).rejects.toThrow("Venue changed; reload");
    expect(await change(IDS.admin, "publish", 1)).toMatchObject({
      published: first.draft,
      actorId: IDS.admin,
      revision: 2,
    });
    expect((await profile()).venueNote).toBe(first.draft);
    await change(IDS.tarotist, "save", 2, "나래센터 2층");
    expect((await profile()).venueNote).toBe(first.draft);
    expect(await profile(other)).toMatchObject({ id: other, venueNote: null });
    await expect(change(IDS.admin, "withdraw", 2)).rejects.toThrow("Venue changed; reload");
    expect(await change(IDS.admin, "withdraw", 3)).toMatchObject({
      draft: "나래센터 2층",
      published: null,
      revision: 4,
    });
    expect(await get(IDS.tarotist)).toMatchObject({
      draft: "나래센터 2층",
      published: null,
      revision: 4,
    });
    expect(JSON.stringify(await profile())).not.toContain("나래센터");
    expect(await change(IDS.tarotist, "withdraw", 4)).toMatchObject({ revision: 4 });
  });
  it("hides inactive profiles and exposes only the published note in an active profile", async () => {
    await change(IDS.unrelatedTarotist, "save", 0, "별관 입구", other);
    await change(IDS.unrelatedTarotist, "publish", 1, undefined, other);
    const visible = await profile(other);
    expect(visible.venueNote).toBe("별관 입구");
    expect(visible).not.toHaveProperty("draft");
    expect(visible).not.toHaveProperty("updated_by");
    await db.query("UPDATE public.tarotists SET is_active=false WHERE id=$1", [other]);
    await expect(profile(other)).rejects.toThrow("Counselor unavailable");
    expect(await get(IDS.unrelatedTarotist, other)).toMatchObject({ published: "별관 입구" });
  });
  it("rejects guest reads of drafts, other counselors, customers, ops and direct table access", async () => {
    await expect(get(null)).rejects.toThrow(/permission denied/);
    for (const who of [IDS.unrelatedTarotist, IDS.customerA, IDS.ops]) {
      await expect(get(who)).rejects.toThrow("Counselor management access required");
      await expect(change(who, "save", 0, "사적 입력")).rejects.toThrow(
        "Counselor management access required",
      );
    }
    for (const who of [null, IDS.admin, IDS.tarotist])
      await expect(asUser(db, who, "SELECT * FROM private.counselor_venue_notes")).rejects.toThrow(
        /permission denied/,
      );
  });
  it("rejects invalid action data and allows only a bounded independent text", async () => {
    const cur = await get(IDS.tarotist);
    for (const val of ["<span>", "본문\n다음줄", "가".repeat(201)])
      await expect(change(IDS.tarotist, "save", cur.revision, val)).rejects.toThrow(
        "Invalid settings",
      );
    await expect(change(IDS.tarotist, "publish", cur.revision, "임의 문구")).rejects.toThrow(
      "Invalid settings",
    );
    await expect(change(IDS.tarotist, "other", cur.revision)).rejects.toThrow("Invalid settings");
    expect(await get(IDS.tarotist)).toEqual(cur);
  });
});
