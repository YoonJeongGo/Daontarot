import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";
import type {
  CatalogManagement,
  CatalogMutationResult,
  CounselorLibrary,
  CounselorPage,
  CounselorProfile,
  CounselorProfileInput,
} from "@/lib/catalog.types";

let db: PGlite;
beforeEach(async () => {
  db = await createBookingDb();
  await db.exec(migrationSql("20261026010000_payment_sandbox.sql"));
  await db.exec(migrationSql("20261026020000_availability_customer_blocks.sql"));
  await db.exec(migrationSql("20261026030000_reviews_presence_rankings.sql"));
  await db.exec(migrationSql("20261027010000_rank_cache_safeupdate.sql"));
  await db.exec(migrationSql("20261027020000_reference_catalog.sql"));
});
afterEach(async () => {
  await db?.close();
});

const literal = (value: unknown) => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`;
async function rpc<T>(user: string | null, statement: string): Promise<T> {
  const result = await asUser(db, user, `SELECT ${statement} value`);
  return (result.rows[0] as { value: T }).value;
}
function profile(overrides: Partial<CounselorProfileInput> = {}): CounselorProfileInput {
  return {
    counselorId: IDS.tarotistId,
    revision: 0,
    region: "서울",
    fields: ["tarot"],
    methods: ["booking"],
    concernTags: ["진로", "관계"],
    styleTags: ["차분한"],
    introduction: "다온 합성 소개입니다.",
    photoUrl: "https://example.invalid/counselor.png",
    cases: [{ title: "진로 사례", body: "개인정보 없는 합성 사례" }],
    blogLinks: [{ label: "자체 블로그", url: "https://example.invalid/blog" }],
    ...overrides,
  };
}
const save = (user: string, value = profile()) =>
  rpc<CatalogManagement>(user, `public.save_catalog_profile(${literal(value)})`);
const list = (query: Record<string, unknown> = {}) =>
  rpc<CounselorPage>(null, `public.list_catalog_counselors(${literal(query)})`);
const library = (user: string) => rpc<CounselorLibrary>(user, "public.get_my_counselor_library()");

describe("reference catalog — real subset SQL, not official Supabase service proof", () => {
  it("REF-CATALOG-PUBLIC: searches registered name/region/concern, sorts and pages without private identities", async () => {
    await db.query("UPDATE public.tarotists SET public_photo_url=$1 WHERE id=$2", [
      "https://example.invalid/previous-photo.png",
      IDS.otherTarotistId,
    ]);
    expect(
      (await rpc<CounselorProfile>(null, `public.get_catalog_counselor('${IDS.otherTarotistId}')`))
        .photoUrl,
    ).toBe("https://example.invalid/previous-photo.png");
    await save(IDS.tarotist);
    await save(
      IDS.admin,
      profile({
        counselorId: IDS.otherTarotistId,
        region: "부산",
        concernTags: ["사업"],
        photoUrl: "",
        introduction: "둘째 소개",
      }),
    );
    await db.query("UPDATE public.tarotists SET price_30min=10000 WHERE id=$1", [
      IDS.otherTarotistId,
    ]);
    const all = await list();
    expect(all.items.find((row) => row.id === IDS.otherTarotistId)?.photoUrl).toBeNull();
    expect(all.total).toBe(2);
    expect(all.regions).toEqual(["부산", "서울"]);
    expect(all.concerns).toContain("진로");
    expect((await list({ query: "서울" })).items.map((row) => row.id)).toEqual([IDS.tarotistId]);
    expect(
      (
        await list({
          query: "진로",
          region: "서울",
          concern: "진로",
          field: "tarot",
          method: "booking",
        })
      ).total,
    ).toBe(1);
    expect((await list({ query: "%" })).total).toBe(0);
    expect((await list({ query: "사업", region: "서울" })).total).toBe(0);
    expect((await list({ sort: "price_asc", page: 1, size: 1 })).items[0].id).toBe(
      IDS.otherTarotistId,
    );
    expect((await list({ sort: "price_asc", page: 2, size: 1 })).items[0].id).toBe(IDS.tarotistId);
    expect((await list({ page: 3, size: 1 })).items).toEqual([]);
    const detail = await rpc<CounselorProfile>(
      null,
      `public.get_catalog_counselor('${IDS.tarotistId}')`,
    );
    expect(detail).toMatchObject({
      introduction: "다온 합성 소개입니다.",
      region: "서울",
      fields: ["tarot"],
      methods: ["booking"],
    });
    expect(detail.cases[0].title).toBe("진로 사례");
    const serialized = JSON.stringify({ all, detail });
    expect(serialized).not.toContain(IDS.tarotist);
    expect(serialized).not.toContain(IDS.customerA);
    expect(serialized).not.toContain("synthetic-");
    expect(serialized).not.toMatch(/user_id|phone|kakao_id|updated_by|actor_id/);
    await db.query("UPDATE public.tarotists SET is_active=false WHERE id=$1", [
      IDS.otherTarotistId,
    ]);
    expect((await list()).total).toBe(1);
    await expect(
      rpc(null, `public.get_catalog_counselor('${IDS.otherTarotistId}')`),
    ).rejects.toThrow(/unavailable/);
  });

  it("REF-CATALOG-PRESENCE-SLOT: uses real presence and existing availability, never online as a slot guarantee", async () => {
    await rpc(
      IDS.tarotist,
      `public.heartbeat_tarotist_presence('70000000-0000-4000-8000-000000000001','${IDS.tarotistId}','online')`,
    );
    expect((await list({ online: true })).items.map((row) => row.id)).toEqual([IDS.tarotistId]);
    const direct = await db.query<{ available: boolean }>(
      `SELECT EXISTS(SELECT 1 FROM public.get_available_booking_slots('${IDS.tarotistId}',(now() AT TIME ZONE 'Asia/Seoul')::date,30) WHERE available) available`,
    );
    expect((await list({ query: "합성 상담사 A" })).items[0].todayAvailable).toBe(
      direct.rows[0].available,
    );
    await db.query(
      `INSERT INTO public.tarotist_schedule_exceptions(tarotist_id,schedule_date,kind,reason,updated_by) VALUES($1,(now() AT TIME ZONE 'Asia/Seoul')::date,'closed','합성 휴무',$2)`,
      [IDS.tarotistId, IDS.tarotist],
    );
    const online = await list({ online: true });
    expect(online.items[0].presence).toBe("online");
    expect(online.items[0].todayAvailable).toBe(false);
    expect((await list({ today: true })).items.some((row) => row.id === IDS.tarotistId)).toBe(
      false,
    );
    await expect(list({ method: "phone" })).rejects.toThrow(/Unsupported/);
    await expect(list({ field: "saju" })).rejects.toThrow(/Unsupported/);
    await expect(list({ sort: "waiting" })).rejects.toThrow(/Unsupported/);
    await expect(list({ page: 0 })).rejects.toThrow(/Unsupported/);
  });

  it("REF-CATALOG-OWNER: allows only counselor owner/admin and rejects stale revisions/unsupported public claims", async () => {
    for (const user of [IDS.customerA, IDS.customerB, IDS.unrelatedTarotist, IDS.ops]) {
      await expect(save(user)).rejects.toThrow(/management access/);
    }
    await expect(rpc(null, `public.save_catalog_profile(${literal(profile())})`)).rejects.toThrow(
      /permission denied/,
    );
    const first = await save(IDS.tarotist);
    expect(first.actorId).toBe(IDS.tarotist);
    expect(first.selected?.revision).toBe(1);
    expect(first.counselors.map((item) => item.id)).toEqual([IDS.tarotistId]);
    await expect(save(IDS.tarotist)).rejects.toThrow(/reload/);
    const second = await save(
      IDS.admin,
      profile({ revision: 1, introduction: "관리자 검토 후 소개" }),
    );
    expect(second.selected?.revision).toBe(2);
    expect(second.isAdmin).toBe(true);
    expect(second.counselors).toHaveLength(2);
    await expect(
      rpc(IDS.tarotist, `public.get_catalog_management('${IDS.otherTarotistId}')`),
    ).rejects.toThrow(/management access/);
    await expect(rpc(IDS.ops, "public.get_catalog_management()")).rejects.toThrow(
      /management access/,
    );
    await expect(
      rpc(
        IDS.tarotist,
        `public.save_catalog_profile(${literal({ ...profile(), revision: 2, methods: ["chat"] })})`,
      ),
    ).rejects.toThrow(/Unsupported/);
    await expect(
      save(IDS.tarotist, profile({ revision: 2, photoUrl: "https://secret@example.invalid/a" })),
    ).rejects.toThrow(/URL/);
    await expect(
      save(
        IDS.tarotist,
        profile({ revision: 2, blogLinks: [{ label: "오류", url: "javascript:alert(1)" }] }),
      ),
    ).rejects.toThrow(/external link/);
    await expect(
      save(IDS.tarotist, profile({ revision: 2, styleTags: ["중복", "중복"] })),
    ).rejects.toThrow(/Duplicate/);
    expect(
      (await db.query("SELECT count(*)::int n FROM private.catalog_profile_audit")).rows[0],
    ).toEqual({ n: 2 });
  });

  it("REF-CATALOG-FAVORITES: caller-only idempotent add/remove, direct writes denied and inactive cleanup allowed", async () => {
    const statement = `public.set_counselor_favorite('${IDS.tarotistId}',true)`;
    expect(await rpc<CatalogMutationResult>(IDS.customerA, statement)).toEqual({
      actorId: IDS.customerA,
      changed: true,
    });
    expect(await rpc<CatalogMutationResult>(IDS.customerA, statement)).toEqual({
      actorId: IDS.customerA,
      changed: false,
    });
    await rpc(IDS.customerB, statement);
    expect((await library(IDS.customerA)).favorites).toHaveLength(1);
    expect((await library(IDS.customerB)).favorites).toHaveLength(1);
    expect((await library(IDS.admin)).favorites).toHaveLength(0);
    await expect(rpc(null, statement)).rejects.toThrow(/permission denied/);
    await expect(
      asUser(db, IDS.customerA, "SELECT * FROM private.counselor_favorites"),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asUser(
        db,
        IDS.customerA,
        `INSERT INTO private.counselor_favorites(user_id,counselor_id) VALUES('${IDS.customerB}','${IDS.otherTarotistId}')`,
      ),
    ).rejects.toThrow(/permission denied/);
    await db.query("UPDATE public.tarotists SET is_active=false WHERE id=$1", [IDS.tarotistId]);
    expect((await library(IDS.customerA)).favorites).toHaveLength(0);
    await rpc(IDS.customerA, `public.set_counselor_favorite('${IDS.tarotistId}',false)`);
    expect(
      (
        await db.query("SELECT count(*)::int n FROM private.counselor_favorites WHERE user_id=$1", [
          IDS.customerB,
        ])
      ).rows[0],
    ).toEqual({ n: 1 });
    expect(
      await rpc<CatalogMutationResult>(
        IDS.customerA,
        `public.set_counselor_favorite('${IDS.tarotistId}',false)`,
      ),
    ).toMatchObject({ changed: false });
  });

  it("REF-CATALOG-HISTORY: per-account search/view persistence, normalized dedupe, retention and targeted/all deletion", async () => {
    await rpc(IDS.customerA, "public.record_catalog_search('  진로   상담  ')");
    await rpc(IDS.customerA, "public.record_catalog_search('진로 상담')");
    await rpc(IDS.customerB, "public.record_catalog_search('고객 B 비공개 검색')");
    expect((await library(IDS.customerA)).recentSearches).toHaveLength(1);
    expect((await library(IDS.customerA)).recentSearches[0].query).toBe("진로 상담");
    for (let i = 0; i < 22; i++)
      await rpc(IDS.customerA, `public.record_catalog_search('합성 검색 ${i}')`);
    const first = await library(IDS.customerA);
    expect(first.recentSearches).toHaveLength(20);
    expect(first.recentSearches[0].query).toBe("합성 검색 21");
    await db.query(
      "UPDATE private.catalog_search_history SET created_at='2026-01-01' WHERE user_id=$1",
      [IDS.customerA],
    );
    expect((await library(IDS.customerA)).recentSearches.map((row) => row.query)).toEqual(
      first.recentSearches.map((row) => row.query),
    );
    const b = (await library(IDS.customerB)).recentSearches[0];
    expect(
      await rpc<CatalogMutationResult>(IDS.customerA, `public.delete_catalog_search('${b.id}')`),
    ).toMatchObject({ changed: false });
    expect((await library(IDS.customerB)).recentSearches).toHaveLength(1);
    await rpc(IDS.customerA, `public.delete_catalog_search('${first.recentSearches[0].id}')`);
    expect((await library(IDS.customerA)).recentSearches).toHaveLength(19);
    for (const id of [IDS.tarotistId, IDS.otherTarotistId, IDS.tarotistId])
      await rpc(IDS.customerA, `public.record_counselor_view('${id}')`);
    expect((await library(IDS.customerA)).recentViews).toHaveLength(2);
    await db.query(
      "UPDATE private.counselor_recent_views SET viewed_at='2026-01-01' WHERE user_id=$1",
      [IDS.customerA],
    );
    expect((await library(IDS.customerA)).recentViews[0].counselor.id).toBe(IDS.tarotistId);
    expect((await library(IDS.customerB)).recentViews).toEqual([]);
    await rpc(IDS.customerA, `public.delete_counselor_views('${IDS.otherTarotistId}')`);
    expect((await library(IDS.customerA)).recentViews).toHaveLength(1);
    await rpc(IDS.customerA, "public.delete_catalog_search(NULL)");
    await rpc(IDS.customerA, "public.delete_counselor_views(NULL)");
    expect(await library(IDS.customerA)).toMatchObject({
      actorId: IDS.customerA,
      recentViews: [],
      recentSearches: [],
    });
    expect((await library(IDS.customerB)).recentSearches[0].query).toBe("고객 B 비공개 검색");
    await expect(rpc(null, "public.get_my_counselor_library()")).rejects.toThrow(
      /permission denied/,
    );
  });

  it("REF-CATALOG-ACL: private tables have RLS/no client grants and public wrappers have pinned execution", async () => {
    const acl = await db.query<{ tablename: string; rowsecurity: boolean }>(
      "SELECT tablename,rowsecurity FROM pg_tables WHERE schemaname='private' AND tablename IN ('catalog_profiles','counselor_favorites','counselor_recent_views','catalog_search_history','catalog_profile_audit')",
    );
    expect(acl.rows).toHaveLength(5);
    expect(acl.rows.every((row) => row.rowsecurity)).toBe(true);
    for (const role of ["anon", "authenticated", "service_role"]) {
      const permissions = await db.query<{ granted: boolean }>(
        `SELECT has_table_privilege('${role}','private.catalog_profiles','INSERT,UPDATE,DELETE,SELECT') granted`,
      );
      expect(permissions.rows[0].granted).toBe(false);
    }
    const p = await db.query<{ ok: boolean }>(
      "SELECT NOT has_function_privilege('anon','public.set_counselor_favorite(uuid,boolean)','EXECUTE') AND has_function_privilege('authenticated','public.set_counselor_favorite(uuid,boolean)','EXECUTE') AND NOT has_function_privilege('authenticated','private.catalog_card(uuid)','EXECUTE') ok",
    );
    expect(p.rows[0].ok).toBe(true);
    await expect(asUser(db, IDS.admin, "SELECT * FROM private.catalog_profiles")).rejects.toThrow(
      /permission denied/,
    );
  });
});
