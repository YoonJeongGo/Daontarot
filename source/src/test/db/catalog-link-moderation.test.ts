// Real migration SQL in PGlite with synthetic auth/storage substitutes.
// Not official Supabase Auth, native PostgreSQL concurrency or browser evidence.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  hiddenLinksResultSchema,
  linkModerateAckSchema,
  linkMyReportsResultSchema,
  linkReportAckSchema,
  linkReportGetResultSchema,
  linkReportsResultSchema,
  linkRestoreAckSchema,
} from "@/lib/link-moderation";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";

let db: PGlite;
const migration = "20261103010000_catalog_blog_link_moderation.sql";
const secondAdmin = "10000000-0000-4000-8000-000000000017";
const q = (s: string) => `'${s.replaceAll("'", "''")}'`;
const json = (v: unknown) => `${q(JSON.stringify(v))}::jsonb`;
type Link = {
  id: string;
  revision: number;
  label: string;
  url: string;
  hidden: boolean;
  moderationRevision: number;
};
type Profile = {
  id: string;
  revision: number;
  blogLinks: Link[];
  introduction: string;
  photoUrl: string | null;
};
type Managed = { actorId: string; selected: Profile };
type Report = {
  actorId: string;
  reportId: string;
  linkId: string;
  linkRevision: number;
  reportRevision: number;
  status: string;
  duplicate: boolean;
};
type Ack = {
  actorId: string;
  reportId: string;
  reportRevision: number;
  linkId: string;
  linkRevision: number;
  moderationRevision: number;
  action: string;
};
const duplicates = [
  { label: "같은 이름", url: "https://example.invalid/shared" },
  { label: "같은 이름", url: "https://example.invalid/shared" },
  { label: "다른 링크", url: "https://example.invalid/other" },
];
const originalProfile = (id = IDS.tarotistId) => ({
  counselorId: id,
  revision: 0,
  region: "서울",
  fields: ["tarot"],
  methods: ["booking"],
  concernTags: [],
  styleTags: [],
  introduction: "합성 소개입니다",
  photoUrl: "",
  cases: [],
  blogLinks: duplicates,
});
let originalRows: unknown, originalFunctions: unknown, originalMedia: unknown;
const metadata = () =>
  db.query(
    "SELECT oid::regprocedure::text name,proowner,prosecdef,proconfig,proacl FROM pg_proc WHERE oid IN ('public.get_catalog_counselor(uuid)'::regprocedure,'public.get_catalog_management(uuid)'::regprocedure,'public.save_catalog_profile(jsonb)'::regprocedure) ORDER BY name",
  );
const mediaMetadata = () =>
  db.query(
    "SELECT p.oid::regprocedure::text name,p.proowner,p.prosecdef,p.proconfig,p.proacl,p.prosrc FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='private' AND p.proname LIKE 'media_%' ORDER BY name",
  );
beforeAll(async () => {
  db = await createBookingDb({}, new PGlite({ extensions: { btree_gist, pgcrypto } }));
  for (const file of [
    "20261026010000_payment_sandbox.sql",
    "20261026020000_availability_customer_blocks.sql",
    "20261026030000_reviews_presence_rankings.sql",
    "20261027010000_rank_cache_safeupdate.sql",
    "20261027020000_reference_catalog.sql",
  ])
    await db.exec(migrationSql(file));
  await asUser(db, IDS.tarotist, `SELECT public.save_catalog_profile(${json(originalProfile())})`);
  await asUser(
    db,
    IDS.unrelatedTarotist,
    `SELECT public.save_catalog_profile(${json(originalProfile(IDS.otherTarotistId))})`,
  );
  // Same media prerequisites used by the dedicated media-attestations fixture.
  await db.exec(`CREATE SCHEMA extensions;CREATE EXTENSION pgcrypto WITH SCHEMA extensions;
    ALTER TABLE storage.buckets ADD COLUMN name text;
    CREATE TABLE storage.objects(bucket_id text,name text,metadata jsonb DEFAULT '{}',PRIMARY KEY(bucket_id,name));
    CREATE FUNCTION storage.foldername(text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$ SELECT string_to_array($1,'/') $$;
    GRANT USAGE ON SCHEMA storage TO authenticated;GRANT ALL ON storage.objects TO authenticated;ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    CREATE TABLE private.counselor_news(id uuid PRIMARY KEY,counselor_id uuid NOT NULL,author_id uuid NOT NULL,deleted_at timestamptz,hidden boolean NOT NULL DEFAULT false);
    INSERT INTO auth.users(id,email) VALUES(${q(secondAdmin)},'link-second-admin@fixture.invalid');
    INSERT INTO public.user_roles(user_id,role) VALUES(${q(secondAdmin)},'admin');`);
  for (const file of [
    "20260803080633_d6c67529-ff8d-44fc-b2fe-99118142d379.sql",
    "20261028040000_reference_media.sql",
    "20261028110000_reference_media_capability.sql",
    "20261028120000_reference_media_attestations.sql",
  ])
    await db.exec(migrationSql(file));
  originalRows = (
    await db.query("SELECT to_jsonb(p) row FROM private.catalog_profiles p ORDER BY counselor_id")
  ).rows;
  originalFunctions = (await metadata()).rows;
  originalMedia = (await mediaMetadata()).rows;
  await db.exec(migrationSql(migration));
}, 60000);
beforeEach(async () => {
  await db.exec("BEGIN");
});
afterEach(async () => {
  await db.exec("ROLLBACK");
});
afterAll(async () => {
  await db?.close();
});

async function rpc<T>(actor: string | null, name: string, args = ""): Promise<T> {
  await db.exec(
    `SAVEPOINT one_rpc;SET LOCAL ROLE ${actor ? "authenticated" : "anon"};SELECT set_config('request.jwt.claim.sub',${q(actor ?? "")},true)`,
  );
  try {
    const row = (await db.query<{ result: T }>(`SELECT public.${name}(${args}) result`)).rows[0];
    await db.exec("RESET ROLE;RELEASE SAVEPOINT one_rpc");
    return row.result;
  } catch (error) {
    await db.exec("ROLLBACK TO SAVEPOINT one_rpc;RELEASE SAVEPOINT one_rpc");
    throw error;
  }
}
const manage = (actor = IDS.tarotist, id = IDS.tarotistId) =>
  rpc<Managed>(actor, "get_catalog_management", q(id));
const pub = (id = IDS.tarotistId) => rpc<Profile>(null, "get_catalog_counselor", q(id));
const inputLink = ({ id, revision, label, url }: Link) => ({ id, revision, label, url });
async function save(
  links: unknown[],
  opts: { actor?: string; id?: string; revision?: number; introduction?: string } = {},
) {
  const current = (await manage(opts.actor ?? IDS.tarotist, opts.id ?? IDS.tarotistId)).selected;
  return rpc<Managed>(
    opts.actor ?? IDS.tarotist,
    "save_catalog_profile",
    json({
      ...originalProfile(opts.id),
      revision: opts.revision ?? current.revision,
      introduction: opts.introduction ?? current.introduction,
      blogLinks: links,
    }),
  );
}
const report = (
  l: Link,
  actor = IDS.customerA,
  request = randomUUID(),
  detail = "검토가 필요한 합성 링크입니다",
  reason = "other",
) =>
  rpc<Report>(
    actor,
    "catalog_link_report",
    `${q(l.id)},${l.revision},${q(reason)},${q(detail)},${q(request)}`,
  );
const getReport = (id: string, actor = IDS.admin, page = 1) =>
  rpc<ReturnType<typeof linkReportGetResultSchema.parse>>(
    actor,
    "catalog_link_report_get",
    `${q(id)},${page}`,
  );
const moderate = (
  r: Report,
  l: Link,
  action = "hide",
  opts: { actor?: string; request?: string; reason?: string; confirmed?: boolean } = {},
) =>
  rpc<Ack>(
    opts.actor ?? IDS.admin,
    "catalog_link_moderate",
    `${q(r.reportId)},${r.reportRevision},${l.revision},${l.moderationRevision},${q(action)},${q(opts.reason ?? "합성 신고를 확인한 처리입니다")},${opts.confirmed ?? true},${q(opts.request ?? randomUUID())}`,
  );

describe("stable catalog links and caller-owned moderation SQL", () => {
  it("backfills separate duplicate identities without rewriting existing profile JSON, revisions or media protection", async () => {
    expect(
      (
        await db.query(
          "SELECT to_jsonb(p) row FROM private.catalog_profiles p ORDER BY counselor_id",
        )
      ).rows,
    ).toEqual(originalRows);
    expect((await metadata()).rows).toEqual(originalFunctions);
    expect((await mediaMetadata()).rows).toEqual(originalMedia);
    const links = (await manage()).selected.blogLinks;
    expect(links.map(({ label, url }) => ({ label, url }))).toEqual(duplicates);
    expect(new Set(links.map((l) => l.id)).size).toBe(3);
    expect(links.every((l) => l.revision === 1 && !l.hidden && l.moderationRevision === 0)).toBe(
      true,
    );
    expect(
      (await db.query("SELECT count(*)::int n FROM private.catalog_profile_audit")).rows[0],
    ).toEqual({ n: 2 });
  });
  it("keeps identities on reordering, increments content revision only on label or URL changes", async () => {
    const old = (await manage()).selected.blogLinks;
    const reordered = (await save([old[2], old[0], old[1]].map(inputLink))).selected.blogLinks;
    expect(reordered.map((l) => [l.id, l.revision])).toEqual(
      [old[2], old[0], old[1]].map((l) => [l.id, l.revision]),
    );
    const changed = (
      await save(
        reordered.map((l, i) => ({
          ...inputLink(l),
          ...(i === 0 ? { label: "새 이름", url: "https://example.invalid/new" } : {}),
        })),
      )
    ).selected.blogLinks;
    expect(changed[0]).toMatchObject({ id: old[2].id, revision: 2 });
    expect(changed.slice(1).map((l) => l.revision)).toEqual([1, 1]);
    expect(
      (
        await db.query<{ links: unknown }>(
          "SELECT blog_links links FROM private.catalog_profiles WHERE counselor_id=$1",
          [IDS.tarotistId],
        )
      ).rows[0].links,
    ).toEqual(changed.map(({ label, url }) => ({ label, url })));
  });
  it("permits exact legacy duplicate no-op but rejects ambiguous duplicate edits atomically", async () => {
    const old = (await manage()).selected;
    expect((await save(duplicates)).selected.blogLinks.map((l) => l.id)).toEqual(
      old.blogLinks.map((l) => l.id),
    );
    const before = (await manage()).selected;
    await expect(save([duplicates[0], duplicates[2]])).rejects.toThrow("LINK_CONFLICT");
    expect((await manage()).selected).toEqual(before);
  });
  it("permits unambiguous legacy append, deletion and unique URL title edit while rejecting ambiguous URL replacement", async () => {
    const old = (await manage()).selected.blogLinks;
    await save([inputLink(old[2])]);
    const renamed = (await save([{ label: "이름 수정", url: old[2].url }])).selected.blogLinks[0];
    expect(renamed).toMatchObject({ id: old[2].id, revision: 2 });
    const added = (
      await save([
        { label: renamed.label, url: renamed.url },
        { label: "새 링크", url: "https://example.invalid/new" },
      ])
    ).selected.blogLinks;
    expect(added[0].id).toBe(renamed.id);
    await expect(
      save([{ label: "모호한 교체", url: "https://example.invalid/replaced" }]),
    ).rejects.toThrow("LINK_CONFLICT");
    expect(
      (await save([{ label: renamed.label, url: renamed.url }])).selected.blogLinks[0].id,
    ).toBe(renamed.id);
  });
  it("rejects foreign, duplicated, stale and deleted IDs and server-owned input fields", async () => {
    const old = (await manage()).selected.blogLinks;
    const foreign = (await manage(IDS.unrelatedTarotist, IDS.otherTarotistId)).selected
      .blogLinks[0];
    for (const links of [
      [inputLink(foreign)],
      [inputLink(old[0]), inputLink(old[0])],
      [{ ...inputLink(old[0]), revision: 99 }],
      [{ ...inputLink(old[0]), hidden: false }],
      [{ label: "잘못됨", url: old[0].url, id: old[0].id }],
      [{ ...inputLink(old[0]), revision: 1.5 }],
    ])
      await expect(save(links)).rejects.toThrow();
    await save([]);
    await expect(save([inputLink(old[0])])).rejects.toThrow("LINK_CONFLICT");
    const replacement = (await save([duplicates[0]])).selected.blogLinks[0];
    expect(replacement.id).not.toBe(old[0].id);
  });
  it("preserves profile ownership, CAS and all-or-nothing profile/link changes", async () => {
    const old = (await manage()).selected;
    await expect(
      rpc(
        IDS.customerA,
        "save_catalog_profile",
        json({ ...originalProfile(), revision: old.revision }),
      ),
    ).rejects.toThrow("Counselor management access required");
    await save(old.blogLinks.map(inputLink), { introduction: "먼저 저장한 합성 소개" });
    await expect(
      save([{ label: "새 항목", url: "https://example.invalid/new" }], { revision: old.revision }),
    ).rejects.toThrow("Profile changed");
    expect((await manage()).selected.blogLinks.map((l) => l.id)).toEqual(
      old.blogLinks.map((l) => l.id),
    );
  });
  it("uses immutable server snapshots, exact retry binding and own reporter/link/version deduplication", async () => {
    const l = (await manage()).selected.blogLinks[0],
      request = randomUUID();
    const first = await report(l, IDS.customerA, request);
    expect(linkReportAckSchema.parse(first)).toEqual(first);
    expect(await report(l, IDS.customerA, request)).toEqual(first);
    await expect(report(l, IDS.customerA, request, "서로 다른 신고 내용입니다")).rejects.toThrow(
      "LINK_REQUEST_CONFLICT",
    );
    expect(await report(l)).toMatchObject({ reportId: first.reportId, duplicate: true });
    const own = await rpc<ReturnType<typeof linkMyReportsResultSchema.parse>>(
      IDS.customerA,
      "catalog_link_my_reports",
      q(IDS.tarotistId),
    );
    expect(linkMyReportsResultSchema.parse(own)).toEqual(own);
    expect(own.items[0]).toMatchObject({
      label: l.label,
      url: l.url,
      detail: "검토가 필요한 합성 링크입니다",
    });
    expect(own.total).toBe(1);
    expect(
      (await rpc<{ total: number }>(IDS.customerB, "catalog_link_my_reports", q(IDS.tarotistId)))
        .total,
    ).toBe(0);
  });
  it("rejects anonymous and private-table access while allowing only admin or ops review reads", async () => {
    const l = (await manage()).selected.blogLinks[0],
      r = await report(l);
    await expect(rpc(null, "catalog_link_my_reports", q(IDS.tarotistId))).rejects.toThrow();
    for (const actor of [IDS.customerA, IDS.customerB, IDS.tarotist, IDS.unrelatedTarotist]) {
      await expect(rpc(actor, "catalog_link_reports")).rejects.toThrow("LINK_FORBIDDEN");
      await expect(getReport(r.reportId, actor)).rejects.toThrow("LINK_FORBIDDEN");
      await expect(moderate(r, l, "hide", { actor })).rejects.toThrow("LINK_FORBIDDEN");
    }
    const ops = await rpc<ReturnType<typeof linkReportsResultSchema.parse>>(
      IDS.ops,
      "catalog_link_reports",
    );
    expect(linkReportsResultSchema.parse(ops)).toEqual(ops);
    expect(ops.canModerate).toBe(false);
    await expect(moderate(r, l, "hide", { actor: IDS.ops })).rejects.toThrow("LINK_FORBIDDEN");
    expect(linkReportGetResultSchema.parse(await getReport(r.reportId))).toMatchObject({
      canModerate: true,
    });
  });
  it("rejects invalid direct SQL arguments without accepting a forged URL or snapshot", async () => {
    const l = (await manage()).selected.blogLinks[0];
    for (const args of [
      `null,1,'other','정상 길이 설명',${q(randomUUID())}`,
      `${q(l.id)},null,'other','정상 길이 설명',${q(randomUUID())}`,
      `${q(l.id)},1,'made-up','정상 길이 설명',${q(randomUUID())}`,
      `${q(l.id)},1,'other','짧음',${q(randomUUID())}`,
    ])
      await expect(rpc(IDS.customerA, "catalog_link_report", args)).rejects.toThrow("LINK_INVALID");
    await expect(report({ ...l, revision: 99 })).rejects.toThrow("LINK_CONFLICT");
    await expect(report({ ...l, id: randomUUID() })).rejects.toThrow("LINK_UNAVAILABLE");
    await expect(rpc(IDS.admin, "catalog_link_reports", "'all',null,'',0")).rejects.toThrow(
      "LINK_INVALID",
    );
  });
  it("hides all exact-URL duplicates in one counselor and removes their raw public fields", async () => {
    const l = (await manage()).selected.blogLinks[0],
      r = await report(l);
    const hidden = await moderate(r, l);
    expect(linkModerateAckSchema.parse(hidden)).toEqual(hidden);
    const publicValue = await pub();
    expect(publicValue.blogLinks.map((v) => v.url)).toEqual([duplicates[2].url]);
    expect(JSON.stringify(publicValue)).not.toContain(l.url);
    expect(JSON.stringify(publicValue)).not.toContain("검토가 필요한");
    expect((await pub(IDS.otherTarotistId)).blogLinks).toHaveLength(3);
    const own = (await manage()).selected.blogLinks;
    expect(own.slice(0, 2).every((v) => v.hidden && v.moderationRevision === 1)).toBe(true);
    expect(Object.keys(own[0]).sort()).toEqual([
      "hidden",
      "id",
      "label",
      "moderationRevision",
      "revision",
      "url",
    ]);
    await expect(report(l, IDS.customerB)).rejects.toThrow("LINK_UNAVAILABLE");
  });
  it("keeps counselor-scoped hidden URL memory after rename, reorder, deletion and re-add", async () => {
    let links = (await manage()).selected.blogLinks;
    await moderate(await report(links[0]), links[0]);
    links = (
      await save(links.map((v, i) => ({ ...inputLink(v), label: `수정 이름 ${i}` })).reverse())
    ).selected.blogLinks;
    expect(links.filter((v) => v.url === duplicates[0].url).every((v) => v.hidden)).toBe(true);
    await save([]);
    const fresh = (await save([{ label: "새 항목", url: duplicates[0].url }])).selected
      .blogLinks[0];
    expect(fresh.hidden).toBe(true);
    expect(links.map((v) => v.id)).not.toContain(fresh.id);
    expect((await pub()).blogLinks).toEqual([]);
  });
  it("does not extend an exact URL decision to a domain, another path, case or other counselor", async () => {
    const old = (await manage()).selected.blogLinks;
    await moderate(await report(old[0]), old[0]);
    const result = (
      await save([
        inputLink(old[0]),
        { label: "다른 경로", url: "https://example.invalid/shared?x=1" },
        { label: "대소문자 별도", url: "https://example.invalid/Shared" },
      ])
    ).selected.blogLinks;
    expect(result.map((l) => l.hidden)).toEqual([true, false, false]);
    expect((await pub()).blogLinks).toHaveLength(2);
  });
  it("keeps a hidden identity hidden across URL replacement until an explicit latest admin review", async () => {
    const links = (await manage()).selected.blogLinks,
      r = await report(links[0]);
    await moderate(r, links[0]);
    const changed = (
      await save(
        links.map((l, i) => ({
          ...inputLink(l),
          ...(i === 0 ? { url: "https://example.invalid/replaced-hidden" } : {}),
        })),
      )
    ).selected.blogLinks[0];
    expect(changed.hidden).toBe(true);
    expect((await pub()).blogLinks.map((v) => v.id)).not.toContain(changed.id);
    const detail = (await getReport(r.reportId)).item;
    await moderate({ ...r, reportRevision: detail.revision }, changed, "restore");
    expect((await manage()).selected.blogLinks[0].hidden).toBe(false);
    // The old URL remains hidden, including the untouched duplicate.
    expect((await manage()).selected.blogLinks[1].hidden).toBe(true);
  });
  it("restores an active re-added hidden identity independently of deleted old reports", async () => {
    const old = (await manage()).selected.blogLinks[0],
      r = await report(old);
    await moderate(r, old);
    await save([]);
    const fresh = (await save([{ label: "다시 추가한 링크", url: old.url }])).selected.blogLinks[0];
    const hidden = await rpc<{
      items: (Link & { counselorId: string; auditTotal: number })[];
      total: number;
      canModerate: boolean;
    }>(IDS.ops, "catalog_hidden_links");
    expect(hidden).toMatchObject({ total: 1, canModerate: false });
    expect(hiddenLinksResultSchema.parse(hidden)).toEqual(hidden);
    expect(hidden.items[0]).toMatchObject({ id: fresh.id, hidden: true, auditTotal: 1 });
    const args = `${q(fresh.id)},${fresh.revision},${fresh.moderationRevision},'현재 링크 확인 후 복구합니다',true,${q(randomUUID())}`;
    for (const actor of [IDS.ops, IDS.customerA, IDS.tarotist])
      await expect(rpc(actor, "catalog_link_restore", args)).rejects.toThrow("LINK_FORBIDDEN");
    const before = (await getReport(r.reportId)).item;
    const result = await rpc(IDS.admin, "catalog_link_restore", args);
    expect(linkRestoreAckSchema.parse(result)).toEqual(result);
    expect(result).toMatchObject({
      linkId: fresh.id,
      action: "restore",
      moderationRevision: fresh.moderationRevision + 1,
    });
    expect(await rpc(IDS.admin, "catalog_link_restore", args)).toEqual(result);
    await expect(rpc(secondAdmin, "catalog_link_restore", args)).rejects.toThrow("LINK_CONFLICT");
    expect((await getReport(r.reportId)).item).toEqual(before);
    expect((await pub()).blogLinks[0].id).toBe(fresh.id);
    expect((await rpc<{ total: number }>(IDS.admin, "catalog_hidden_links")).total).toBe(0);
  });
  it("accepts long UTF8 URLs without a wide-index failure and still binds visibility to the exact URL", async () => {
    const url = `https://example.invalid/${"가".repeat(1000)}`;
    expect(Buffer.byteLength(url)).toBeGreaterThan(2704);
    const old = (await manage()).selected.blogLinks;
    const l = (await save([{ ...inputLink(old[2]), url, label: "긴 주소" }])).selected.blogLinks[0];
    const r = await report(l);
    await moderate(r, l);
    const hidden = await rpc<ReturnType<typeof hiddenLinksResultSchema.parse>>(
      IDS.admin,
      "catalog_hidden_links",
    );
    expect(hiddenLinksResultSchema.parse(hidden)).toEqual(hidden);
    expect(hidden.items[0].audit[0].url).toBe(url);
    const current = hidden.items[0];
    await rpc(
      IDS.admin,
      "catalog_link_restore",
      `${q(current.id)},${current.revision},${current.moderationRevision},'긴 주소 확인 후 복구',true,${q(randomUUID())}`,
    );
    expect((await pub()).blogLinks[0].url).toBe(url);
  });
  it("rejects a stale URL decision but permits explicit latest-target review with immutable report and decision snapshots", async () => {
    const links = (await manage()).selected.blogLinks,
      r = await report(links[2]);
    const changed = (
      await save(
        links.map((l, i) => ({
          ...inputLink(l),
          ...(i === 2 ? { url: "https://example.invalid/changed" } : {}),
        })),
      )
    ).selected.blogLinks[2];
    await expect(moderate(r, links[2])).rejects.toThrow("LINK_CONFLICT");
    const ack = await moderate(r, changed, "hide");
    expect(ack.moderationRevision).toBe(1);
    const detail = await getReport(r.reportId);
    expect(detail.item).toMatchObject({
      url: links[2].url,
      resolution: "hide",
      current: { url: changed.url, hidden: true },
    });
    expect(detail.item.audit[0]).toMatchObject({ label: changed.label, url: changed.url });
  });
  it("serializes two distinct administrator decisions with report, link and moderation CAS", async () => {
    const l = (await manage()).selected.blogLinks[0],
      r = await report(l),
      request = randomUUID();
    const ack = await moderate(r, l, "hide", { request });
    await expect(moderate(r, l, "restore", { actor: secondAdmin })).rejects.toThrow(
      "LINK_CONFLICT",
    );
    expect(await moderate(r, l, "hide", { request })).toEqual(ack);
    await expect(moderate(r, l, "restore", { request })).rejects.toThrow("LINK_REQUEST_CONFLICT");
    const current = (await getReport(r.reportId)).item;
    const restored = await moderate(
      { ...r, reportRevision: current.revision },
      { ...l, moderationRevision: current.current.moderationRevision },
      "restore",
      { actor: secondAdmin },
    );
    expect(restored).toMatchObject({ moderationRevision: 2, reportRevision: 3 });
    const detail = await getReport(r.reportId);
    expect(detail.item.auditTotal).toBe(2);
    expect((await pub()).blogLinks).toHaveLength(3);
  });
  it("protects one URL state against decisions on different duplicate-link reports", async () => {
    const links = (await manage()).selected.blogLinks;
    const r1 = await report(links[0]),
      r2 = await report(links[1]);
    await moderate(r1, links[0]);
    await expect(moderate(r2, links[1], "restore")).rejects.toThrow("LINK_CONFLICT");
    expect((await getReport(r2.reportId)).item.status).toBe("open");
  });
  it("never restores deleted links or inactive counselors and preserves receipts", async () => {
    const links = (await manage()).selected.blogLinks,
      r = await report(links[0]);
    await moderate(r, links[0]);
    await save([]);
    const deleted = (await getReport(r.reportId)).item;
    await expect(
      moderate(
        { ...r, reportRevision: deleted.revision },
        {
          ...links[0],
          revision: deleted.current.revision,
          moderationRevision: deleted.current.moderationRevision,
        },
        "restore",
      ),
    ).rejects.toThrow("LINK_UNAVAILABLE");
    const receipt = await rpc<{ total: number }>(
      IDS.customerA,
      "catalog_link_my_reports",
      q(IDS.tarotistId),
    );
    expect(receipt.total).toBe(1);
    const newLink = (
      await save([{ label: "새 비공개 검사", url: "https://example.invalid/inactive" }])
    ).selected.blogLinks[0];
    const other = await report(newLink);
    await db.query("UPDATE public.tarotists SET is_active=false WHERE id=$1", [IDS.tarotistId]);
    await expect(moderate(other, newLink, "restore")).rejects.toThrow("LINK_UNAVAILABLE");
    await expect(pub()).rejects.toThrow("Counselor unavailable");
  });
  it("requires an explicit confirmation and reason and does not auto-hide from repeated reports", async () => {
    const l = (await manage()).selected.blogLinks[0],
      r = await report(l);
    await report(l, IDS.customerB);
    for (const opts of [{ confirmed: false }, { reason: "짧음" }])
      await expect(moderate(r, l, "hide", opts)).rejects.toThrow("LINK_INVALID");
    expect((await pub()).blogLinks).toHaveLength(3);
    expect((await getReport(r.reportId)).item.auditTotal).toBe(0);
  });
  it("limits ten new reports per hour, exempts exact replay/duplicates, and does not count failures", async () => {
    let links = (await manage()).selected.blogLinks;
    let first: Report | undefined;
    const request = randomUUID(),
      original = links[2];
    for (let i = 0; i < 10; i++) {
      const row = await report(links[2], IDS.customerA, i === 0 ? request : randomUUID());
      first ??= row;
      links = (
        await save(
          links.map((l, j) => ({
            ...inputLink(l),
            ...(j === 2 ? { label: `합성 버전 ${i}` } : {}),
          })),
        )
      ).selected.blogLinks;
    }
    await expect(report(links[2])).rejects.toThrow("LINK_RATE_LIMIT");
    expect(await report(original, IDS.customerA, request)).toEqual(first);
    expect(await report(original)).toMatchObject({ reportId: first!.reportId, duplicate: true });
    const other = await report(links[2], IDS.customerB);
    expect(other.duplicate).toBe(false);
    expect(
      (await rpc<{ total: number }>(IDS.customerA, "catalog_link_my_reports", q(IDS.tarotistId)))
        .total,
    ).toBe(10);
  });
  it("orders and pages own/admin reports and audit rows deterministically without leaking another owner", async () => {
    let links = (await manage()).selected.blogLinks;
    for (let i = 0; i < 11; i++) {
      await report(links[2], i < 10 ? IDS.customerA : IDS.customerB);
      links = (
        await save(
          links.map((l, j) => ({
            ...inputLink(l),
            ...(j === 2 ? { label: `조회 버전 ${i}` } : {}),
          })),
        )
      ).selected.blogLinks;
    }
    const one = await rpc<ReturnType<typeof linkReportsResultSchema.parse>>(
      IDS.admin,
      "catalog_link_reports",
      "'all',null,'',1",
    );
    const two = await rpc<ReturnType<typeof linkReportsResultSchema.parse>>(
      IDS.admin,
      "catalog_link_reports",
      "'all',null,'',2",
    );
    expect(one.total).toBe(11);
    expect(one.items).toHaveLength(10);
    expect(two.items).toHaveLength(1);
    expect(new Set([...one.items, ...two.items].map((r) => r.id)).size).toBe(11);
    expect(one.counselors).toEqual([{ id: IDS.tarotistId, name: "합성 상담사 A" }]);
    expect(
      (
        await rpc<{ total: number }>(
          IDS.admin,
          "catalog_link_reports",
          `'all',${q(IDS.otherTarotistId)},'',1`,
        )
      ).total,
    ).toBe(0);
    expect(
      (await rpc<{ total: number }>(IDS.customerB, "catalog_link_my_reports", q(IDS.tarotistId)))
        .total,
    ).toBe(1);
    const r = one.items[0],
      l = (await manage()).selected.blogLinks[2];
    let revision = r.revision;
    for (let i = 0; i < 21; i++)
      revision = (
        await moderate(
          {
            actorId: IDS.customerA,
            reportId: r.id,
            reportRevision: revision,
            linkId: l.id,
            linkRevision: r.linkRevision,
            duplicate: false,
            status: "open",
          },
          l,
          "keep",
        )
      ).reportRevision;
    const audit1 = await getReport(r.id),
      audit2 = await getReport(r.id, IDS.admin, 2);
    expect(audit1.item.auditTotal).toBe(21);
    expect(audit1.item.audit).toHaveLength(20);
    expect(audit2.item.audit).toHaveLength(1);
  });
  it("retains existing media enforcement and does not provision or relax image signing", async () => {
    expect((await mediaMetadata()).rows).toEqual(originalMedia);
    await db.exec("SAVEPOINT media_denial;SET LOCAL ROLE authenticated");
    await db.query("SELECT set_config('request.jwt.claim.sub',$1,true)", [IDS.tarotist]);
    await expect(
      db.query("UPDATE public.profiles SET avatar_url='unverified.png' WHERE user_id=$1", [
        IDS.tarotist,
      ]),
    ).rejects.toThrow("MEDIA_AVATAR_UNVERIFIED");
    await db.exec("ROLLBACK TO SAVEPOINT media_denial;RELEASE SAVEPOINT media_denial");
    expect(
      (await db.query("SELECT count(*)::int n FROM private.media_attestation_keys")).rows[0],
    ).toEqual({ n: 0 });
  });
  it("locks down all new relations/helpers and keeps only authenticated RPC execution", async () => {
    const names = [
      "catalog_link_report(uuid,integer,text,text,uuid)",
      "catalog_link_my_reports(uuid,uuid,integer)",
      "catalog_link_reports(text,uuid,text,integer)",
      "catalog_link_report_get(uuid,integer)",
      "catalog_link_moderate(uuid,integer,integer,integer,text,text,boolean,uuid)",
      "catalog_hidden_links(uuid,text,integer)",
      "catalog_link_restore(uuid,integer,integer,text,boolean,uuid)",
    ];
    for (const name of names) {
      const row = (
        await db.query<{ anon: boolean; caller: boolean; service: boolean }>(
          "SELECT has_function_privilege('anon',$1,'EXECUTE') anon,has_function_privilege('authenticated',$1,'EXECUTE') caller,has_function_privilege('service_role',$1,'EXECUTE') service",
          [`public.${name}`],
        )
      ).rows[0];
      expect(row).toEqual({ anon: false, caller: true, service: false });
    }
    for (const name of [
      "catalog_blog_links",
      "catalog_link_url_states",
      "catalog_link_reports",
      "catalog_link_moderation_audit",
      "catalog_link_requests",
      "catalog_link_visibility_audit",
    ]) {
      expect(
        (
          await db.query<{ allowed: boolean }>(
            "SELECT has_table_privilege('authenticated',$1,'SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('anon',$1,'SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('service_role',$1,'SELECT,INSERT,UPDATE,DELETE') allowed",
            [`private.${name}`],
          )
        ).rows[0].allowed,
      ).toBe(false);
    }
    for (const name of [
      "catalog_link_projection(uuid,boolean)",
      "sync_catalog_blog_links(uuid,jsonb)",
      "catalog_link_report_json(uuid,boolean,integer)",
      "catalog_hidden_link_json(uuid)",
    ])
      expect(
        (
          await db.query<{ allowed: boolean }>(
            "SELECT has_function_privilege('authenticated',$1,'EXECUTE') OR has_function_privilege('anon',$1,'EXECUTE') OR has_function_privilege('service_role',$1,'EXECUTE') allowed",
            [`private.${name}`],
          )
        ).rows[0].allowed,
      ).toBe(false);
  });
  it("contains the same live permission assertions in the rollback-only permission script", () => {
    const script = readFileSync(
      resolve(process.cwd(), "scripts/verify-admin-rpc-permissions.sql"),
      "utf8",
    );
    expect(script).toContain("SQL164");
    expect(script).toContain(
      "public.catalog_link_moderate(uuid,integer,integer,integer,text,text,boolean,uuid)",
    );
    expect(script.trim().endsWith("ROLLBACK;")).toBe(true);
  });
  it("executes the SQL164 live permission block on the owned synthetic fixture", async () => {
    const script = readFileSync(
      resolve(process.cwd(), "scripts/verify-admin-rpc-permissions.sql"),
      "utf8",
    );
    const block = script.slice(
      script.indexOf("-- SQL164:"),
      script.indexOf("-- SQL165:") >= 0
        ? script.indexOf("-- SQL165:")
        : script.lastIndexOf("ROLLBACK;"),
    );
    await expect(db.exec(block)).resolves.toBeDefined();
  });
});
