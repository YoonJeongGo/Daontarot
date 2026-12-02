import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";
import type {
  CatalogExtensionManagement,
  CatalogExtensions,
  CatalogPreferences,
  DiscoveryPage,
  PopularTopics,
} from "@/lib/catalog-discovery";
let db: PGlite;
beforeEach(async () => {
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
});
afterEach(async () => {
  await db?.close();
});
const json = (value: unknown) => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`;
async function rpc<T>(actor: string | null, expression: string): Promise<T> {
  return ((await asUser(db, actor, `SELECT ${expression} result`)).rows[0] as { result: T }).result;
}
const settings = {
  counselorId: IDS.tarotistId,
  revision: 0,
  area: "seoul",
  faqs: [{ question: "어떤 상담인가요?", answer: "등록된 예약 상담입니다." }],
};
const getPublic = () =>
  rpc<CatalogExtensions>(null, `public.get_catalog_extensions('${IDS.tarotistId}')`);
describe("catalog extensions SQL — isolated subset, real Auth proof is separate", () => {
  it("CAT-EXT-PREFERENCES: saves only caller choices, reloads, clears and rejects stale/foreign payloads", async () => {
    expect(
      await rpc<CatalogPreferences>(IDS.customerA, "public.get_my_catalog_preferences()"),
    ).toMatchObject({ actorId: IDS.customerA, concerns: [], revision: 0 });
    expect(
      await rpc<CatalogPreferences>(
        IDS.customerA,
        `public.save_my_catalog_preferences(${json(["진로", "관계"])},0)`,
      ),
    ).toMatchObject({ concerns: ["진로", "관계"], revision: 1 });
    expect(
      await rpc<CatalogPreferences>(IDS.customerB, "public.get_my_catalog_preferences()"),
    ).toMatchObject({ concerns: [], revision: 0 });
    await expect(
      rpc(IDS.customerA, `public.save_my_catalog_preferences(${json(["진로"])},0)`),
    ).rejects.toThrow(/reload/);
    for (const input of [
      ["개인 질병 상세"],
      ["진로", "진로"],
      null,
      { userId: IDS.customerB },
      [5],
    ])
      await expect(
        rpc(IDS.customerA, `public.save_my_catalog_preferences(${json(input)},1)`),
      ).rejects.toThrow(/Invalid/);
    await expect(rpc(null, "public.get_my_catalog_preferences()")).rejects.toThrow(
      /permission denied/,
    );
    await rpc(IDS.customerA, `public.save_my_catalog_preferences('[]',1)`);
    expect(
      await rpc<CatalogPreferences>(IDS.customerA, "public.get_my_catalog_preferences()"),
    ).toMatchObject({ concerns: [], revision: 2 });
    for (const table of [
      "catalog_preferences",
      "catalog_topic_selections",
      "catalog_extensions",
      "catalog_extension_audit",
    ])
      await expect(asUser(db, IDS.admin, `SELECT * FROM private.${table}`)).rejects.toThrow(
        /permission denied/,
      );
  });
  it("CAT-EXT-POPULAR: never publishes free text or a below-threshold topic; counts distinct members over bounded days", async () => {
    await rpc(IDS.customerA, "public.record_catalog_search('개인 연락처와 비공개 고민')");
    await rpc(IDS.customerA, "public.record_catalog_topic('진로')");
    await rpc(IDS.customerA, "public.record_catalog_topic('진로')");
    expect(
      (
        await db.query<{ n: number }>(
          "SELECT count(*)::integer n FROM private.catalog_topic_selections",
        )
      ).rows[0].n,
    ).toBe(1);
    expect((await rpc<PopularTopics>(null, "public.get_catalog_popular_topics()")).items).toEqual(
      [],
    );
    await expect(
      rpc(IDS.customerA, "public.record_catalog_topic('비공개 상세 질문')"),
    ).rejects.toThrow(/Unsupported/);
    for (const actor of [IDS.customerB, IDS.tarotist, IDS.unrelatedTarotist, IDS.admin])
      await rpc(actor, "public.record_catalog_topic('진로')");
    expect(await rpc<PopularTopics>(null, "public.get_catalog_popular_topics()")).toMatchObject({
      items: [{ topic: "진로" }],
      minimumMembers: 5,
      days: 7,
    });
    await db.exec(
      `UPDATE private.catalog_topic_selections SET selected_on=current_date-10 WHERE user_id='${IDS.admin}'`,
    );
    expect((await rpc<PopularTopics>(null, "public.get_catalog_popular_topics()")).items).toEqual(
      [],
    );
  });
  it("CAT-EXT-FAQ: owner/admin draft-publication separation, stale tabs and unpublish keep drafts private", async () => {
    for (const actor of [IDS.customerA, IDS.unrelatedTarotist, IDS.ops])
      await expect(rpc(actor, `public.save_catalog_extensions(${json(settings)})`)).rejects.toThrow(
        /management/,
      );
    const saved = await rpc<CatalogExtensionManagement>(
      IDS.tarotist,
      `public.save_catalog_extensions(${json(settings)})`,
    );
    expect(saved).toMatchObject({ revision: 1, published: false, publicationRevision: 0 });
    expect(await getPublic()).toMatchObject({
      area: { label: "서울" },
      faqs: [],
      waitingStatus: "not_offered",
    });
    await rpc(IDS.admin, `public.publish_catalog_faqs('${IDS.tarotistId}',1,0,true)`);
    expect((await getPublic()).faqs).toEqual(settings.faqs);
    await rpc(
      IDS.tarotist,
      `public.save_catalog_extensions(${json({ ...settings, revision: 1, faqs: [{ question: "초안 질문", answer: "비공개 변경" }] })})`,
    );
    expect((await getPublic()).faqs).toEqual(settings.faqs);
    await expect(
      rpc(IDS.tarotist, `public.publish_catalog_faqs('${IDS.tarotistId}',1,1,true)`),
    ).rejects.toThrow(/reload/);
    await rpc(IDS.tarotist, `public.publish_catalog_faqs('${IDS.tarotistId}',2,1,false)`);
    expect((await getPublic()).faqs).toEqual([]);
    await expect(
      rpc(IDS.admin, `public.publish_catalog_faqs('${IDS.tarotistId}',2,1,true)`),
    ).rejects.toThrow(/reload/);
    const visible = JSON.stringify(await getPublic());
    expect(visible).not.toContain("비공개 변경");
    expect(visible).not.toContain(IDS.tarotist);
    expect(
      (
        await rpc<CatalogExtensionManagement>(
          IDS.tarotist,
          `public.get_catalog_extension_management('${IDS.tarotistId}')`,
        )
      ).faqs[0].answer,
    ).toBe("비공개 변경");
  });
  it("CAT-EXT-FAQ-INPUT: rejects unpublished address leakage, unknown keys, whitespace and excessive FAQ content", async () => {
    for (const patch of [
      { area: "서울 비공개 상세 주소" },
      { faqs: [{ question: " ", answer: "내용" }] },
      { faqs: [{ question: "\t\n", answer: "내용" }] },
      { faqs: [{ question: "질문", answer: "\t\n" }] },
      { faqs: [{ question: "질문", answer: " " }] },
      { faqs: Array(11).fill(settings.faqs[0]) },
      { latitude: 37.1234 },
      { faqs: [{ ...settings.faqs[0], internalNote: "secret" }] },
    ])
      await expect(
        rpc(IDS.tarotist, `public.save_catalog_extensions(${json({ ...settings, ...patch })})`),
      ).rejects.toThrow(/Invalid/);
    expect((await getPublic()).faqs).toEqual([]);
  });
  it("CAT-EXT-DISCOVERY: explains exact topic matching, location sort and missing dataset without inventing wait counts", async () => {
    await rpc(
      IDS.tarotist,
      `public.save_catalog_profile(${json({ counselorId: IDS.tarotistId, revision: 0, region: "서울", fields: ["tarot"], methods: ["booking"], concernTags: ["진로"], styleTags: [], introduction: "소개", photoUrl: "", cases: [], blogLinks: [] })})`,
    );
    await rpc(IDS.tarotist, `public.save_catalog_extensions(${json(settings)})`);
    await rpc(
      IDS.admin,
      `public.save_catalog_extensions(${json({ ...settings, counselorId: IDS.otherTarotistId, area: "busan" })})`,
    );
    const matched = await rpc<DiscoveryPage>(
      null,
      `public.list_catalog_discovery(${json({ mode: "concerns", concerns: ["진로", "가족"], origin: null, page: 1 })})`,
    );
    expect(matched.items.map((row) => [row.id, row.matchedConcerns])).toEqual([
      [IDS.tarotistId, ["진로"]],
    ]);
    const near = await rpc<DiscoveryPage>(
      null,
      `public.list_catalog_discovery(${json({ mode: "nearby", concerns: [], origin: { latitude: 37.6, longitude: 127 }, page: 1 })})`,
    );
    expect(near.items.map((row) => row.id)).toEqual([IDS.tarotistId, IDS.otherTarotistId]);
    expect(near.items[0].distanceKm).toBe(0);
    expect(near.items[1].distanceKm).toBeGreaterThan(200);
    expect(
      (
        await rpc<DiscoveryPage>(
          null,
          `public.list_catalog_discovery(${json({ mode: "regular", concerns: [], origin: null, page: 1 })})`,
        )
      ).items,
    ).toEqual([]);
    for (const input of [
      { mode: "nearby" },
      { mode: "nearby", origin: { latitude: 37.12345, longitude: 127.1 } },
      { origin: { latitude: 91, longitude: 127 } },
      { concerns: ["자유 질문"] },
      { mode: "waiting" },
      { page: 0 },
    ])
      await expect(rpc(null, `public.list_catalog_discovery(${json(input)})`)).rejects.toThrow();
    expect((await getPublic()).regularRatio).toMatchObject({
      status: "insufficient_data",
      percentage: null,
    });
  });
  it("CAT-EXT-RATIO: derives 365-day distinct repeat customers, excludes test/self/future and does not change ratings", async () => {
    // Synthetic historical fixtures in this disposable subset DB only. No actual payment evidence.
    await db.exec("ALTER TABLE public.bookings DISABLE TRIGGER USER");
    const customers = [IDS.customerA, IDS.customerB, IDS.admin, IDS.ops, IDS.unrelatedTarotist];
    let counter = 0;
    const add = async (user: string, environment = "live", observed = "now()-interval '1 day'") => {
      counter += 1;
      await db.query(
        `INSERT INTO public.bookings(id,user_id,tarotist_id,booking_date,booking_time,duration_min,price,party_size,status,payment_status,payment_environment,completed_at) VALUES($1,$2,$3,current_date-$4::integer,'10:00',30,30000,1,'completed','paid',$5,${observed})`,
        [
          `30000000-0000-4000-9000-${String(counter).padStart(12, "0")}`,
          user,
          IDS.tarotistId,
          counter + 10,
          environment,
        ],
      );
    };
    try {
      for (const user of customers) await add(user);
      await add(IDS.customerA);
      await add(IDS.customerB);
      await add(IDS.tarotist);
      await add(IDS.tarotist);
      await add(IDS.admin, "simulation");
      await add(IDS.ops, "live", "now()-interval '366 days'");
      await add(IDS.unrelatedTarotist, "live", "now()+interval '1 day'");
    } finally {
      await db.exec("ALTER TABLE public.bookings ENABLE TRIGGER USER");
    }
    expect((await getPublic()).regularRatio).toMatchObject({ status: "available", percentage: 40 });
    expect(
      (
        await rpc<DiscoveryPage>(
          null,
          `public.list_catalog_discovery(${json({ mode: "regular" })})`,
        )
      ).items[0].regularRatio.percentage,
    ).toBe(40);
    expect(
      (
        await db.query<{ n: number }>(
          "SELECT count(*)::integer n FROM private.consultation_reviews",
        )
      ).rows[0].n,
    ).toBe(0);
    expect(
      (await db.query<{ n: number }>("SELECT count(*)::integer n FROM private.catalog_preferences"))
        .rows[0].n,
    ).toBe(0);
  });
});
