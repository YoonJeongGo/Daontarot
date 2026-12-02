// Real migration SQL in PGlite. This is a partial DB fixture, not Supabase Auth.
import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { createBookingDb, asUser, IDS, migrationSql } from "./booking-db";
let db: PGlite;
const q = (s: string) => "'" + s.replaceAll("'", "''") + "'";
async function rpc<T = Record<string, unknown>>(user: string | null, fn: string, args = "") {
  const result = await asUser(db, user, `select public.${fn}(${args}) value`);
  return (result.rows[0] as { value: T }).value;
}
type Saved = { id: string; revision: number; publicationRevision: number };
function save(
  user: string,
  request = randomUUID(),
  id: string | null = null,
  revision = 0,
  title = "합성 행사",
  start = "2026-01-01T00:00:00Z",
  end = "2099-01-01T00:00:00Z",
) {
  return rpc<Saved>(
    user,
    "site_event_save",
    `${id ? q(id) : "null"},${q(title)},'짧은 소개','공개 합성 본문','실제 보상 없음','stars',${q(start)},${q(end)},${revision},'합성 행사 작성',${q(request)}`,
  );
}
const publish = (row: Saved, value = true, request = randomUUID(), user = IDS.admin) =>
  rpc<Saved>(
    user,
    "site_event_publish",
    `${q(row.id)},${value},${row.revision},${row.publicationRevision},'시험 게시 변경',${q(request)}`,
  );
beforeAll(async () => {
  db = await createBookingDb();
  await db.exec(migrationSql("20261027030000_reference_support.sql"));
  await db.exec(migrationSql("20261027040000_reference_support_guards.sql"));
  await db.exec(migrationSql("20261030030000_reference_site_events.sql"));
}, 60000);
afterAll(async () => {
  await db?.close();
});
describe("site event publication through existing caller permissions", () => {
  it("starts empty and denies every non-admin write, direct table access and forged admin lists", async () => {
    expect(await rpc(null, "site_event_list")).toMatchObject({
      items: [],
      total: 0,
      page: 1,
      size: 20,
    });
    for (const user of [IDS.customerA, IDS.customerB, IDS.tarotist, IDS.ops]) {
      await expect(save(user)).rejects.toThrow("SUPPORT_FORBIDDEN");
      await expect(rpc(user, "site_event_list", "'all','',1,true")).rejects.toThrow(
        "SUPPORT_FORBIDDEN",
      );
      await expect(rpc(user, "site_event_get", `${q(randomUUID())},true`)).rejects.toThrow(
        "SUPPORT_FORBIDDEN",
      );
      await expect(asUser(db, user, "select * from private.site_events")).rejects.toThrow(
        /permission denied/,
      );
      await expect(
        asUser(db, user, "insert into private.site_events default values"),
      ).rejects.toThrow(/permission denied/);
    }
    await expect(rpc(null, "site_event_list", "'all','',1,true")).rejects.toThrow(
      "SUPPORT_AUTH_REQUIRED",
    );
  });
  it("reuses same-request save and does not leak a draft title, count, actor or audit", async () => {
    const request = randomUUID(),
      item = await save(IDS.admin, request, null, 0, "비공개 초안");
    expect(await save(IDS.admin, request, null, 0, "비공개 초안")).toEqual(item);
    await expect(save(IDS.admin, request, null, 0, "바뀐 내용")).rejects.toThrow(
      "SUPPORT_REQUEST_CONFLICT",
    );
    expect(await rpc(null, "site_event_list", "'all','비공개 초안',1")).toMatchObject({
      items: [],
      total: 0,
    });
    await expect(rpc(null, "site_event_get", q(item.id))).rejects.toThrow("EVENT_NOT_FOUND");
    const admin = await rpc(IDS.admin, "site_event_get", `${q(item.id)},true`);
    expect(admin).toMatchObject({
      event: { title: "비공개 초안", published: false, revision: 1 },
      history: [{ action: "saved" }],
    });
    expect(JSON.stringify(admin)).not.toContain(IDS.admin);
  });
  it("publishes immutable snapshot, keeps edited drafts private and blocks stale save/publication", async () => {
    const draft = await save(IDS.admin, randomUUID(), null, 0, "첫 게시 제목"),
      posted = await publish(draft);
    const first = await rpc(null, "site_event_get", q(draft.id));
    expect(first).toMatchObject({
      event: { title: "첫 게시 제목", body: "공개 합성 본문", phase: "ongoing", trialOnly: true },
      history: [],
    });
    expect(JSON.stringify(first)).not.toMatch(
      /actor_id|actorId|publicationRevision|publishedRevision|hasUnpublishedChanges/,
    );
    const next = await save(IDS.admin, randomUUID(), draft.id, 1, "새 비공개 제목");
    expect(next.publicationRevision).toBe(posted.publicationRevision);
    expect(await rpc(null, "site_event_get", q(draft.id))).toMatchObject({
      event: { title: "첫 게시 제목" },
    });
    await expect(publish(posted)).rejects.toThrow("EVENT_CONFLICT");
    await expect(save(IDS.admin, randomUUID(), draft.id, 1)).rejects.toThrow("EVENT_CONFLICT");
    await publish(next);
    expect(await rpc(null, "site_event_get", q(draft.id))).toMatchObject({
      event: { title: "새 비공개 제목" },
    });
  });
  it("publication CAS rejects stale actor requests and old request replay never restores hidden content", async () => {
    const item = await save(IDS.admin),
      request = randomUUID(),
      posted = await publish(item, true, request);
    await expect(publish(item, false)).rejects.toThrow("EVENT_CONFLICT");
    const hidden = await publish(posted, false);
    expect(hidden.publicationRevision).toBe(2);
    expect(await publish(item, true, request)).toEqual(posted);
    await expect(rpc(null, "site_event_get", q(item.id))).rejects.toThrow("EVENT_NOT_FOUND");
    expect(await rpc(IDS.admin, "site_event_get", `${q(item.id)},true`)).toMatchObject({
      history: [{ action: "unpublished" }, { action: "published" }, { action: "saved" }],
    });
  });
  it("uses server time to distinguish upcoming, ongoing and ended without mutating clock or rows", async () => {
    const future = await save(
      IDS.admin,
      randomUUID(),
      null,
      0,
      "기간 미래",
      "2098-01-01T00:00:00Z",
      "2099-01-01T00:00:00Z",
    );
    const ended = await save(
      IDS.admin,
      randomUUID(),
      null,
      0,
      "기간 과거",
      "2000-01-01T00:00:00Z",
      "2001-01-01T00:00:00Z",
    );
    await publish(future);
    await publish(ended);
    expect(await rpc(null, "site_event_list", "'upcoming','기간',1")).toMatchObject({
      total: 1,
      items: [{ id: future.id, phase: "upcoming" }],
    });
    expect(await rpc(null, "site_event_list", "'ended','기간',1")).toMatchObject({
      total: 1,
      items: [{ id: ended.id, phase: "ended" }],
    });
    const list = await rpc<{ items: Record<string, unknown>[] }>(null, "site_event_list");
    expect(list.items.every((x) => !("body" in x) && !("terms" in x))).toBe(true);
  });
  it("does not hardcode a single event and has stable 20-item paging, search and empty-page clamp", async () => {
    for (let i = 0; i < 21; i++)
      await publish(await save(IDS.admin, randomUUID(), null, 0, `목록 합성 ${i}`));
    const first = await rpc<{ items: { id: string }[]; total: number }>(
      null,
      "site_event_list",
      "'all','목록 합성',1",
    );
    const second = await rpc<{ items: { id: string }[]; total: number }>(
      null,
      "site_event_list",
      "'all','목록 합성',2",
    );
    expect(first.total).toBe(21);
    expect(first.items).toHaveLength(20);
    expect(second.items).toHaveLength(1);
    expect(new Set([...first.items, ...second.items].map((x) => x.id)).size).toBe(21);
    expect(await rpc(null, "site_event_list", "'all','목록 합성',1")).toMatchObject({
      items: first.items,
    });
    expect(await rpc(null, "site_event_list", "'all','없는 검색어',999")).toMatchObject({
      items: [],
      total: 0,
      page: 1,
    });
  });
  it("rejects malformed/blank periods and cannot accept an arbitrary external banner or real rewards", async () => {
    await expect(save(IDS.admin, randomUUID(), null, 0, " ")).rejects.toThrow("EVENT_INVALID");
    await expect(
      save(IDS.admin, randomUUID(), null, 0, "기간 오류", "2099-01-01", "2098-01-01"),
    ).rejects.toThrow("EVENT_INVALID");
    await expect(
      rpc(
        IDS.admin,
        "site_event_save",
        `null,'제목','소개','본문','유의사항','https://external.invalid/x','2026-01-01','2099-01-01',0,'사유',${q(randomUUID())}`,
      ),
    ).rejects.toThrow("EVENT_INVALID");
    await expect(rpc(null, "site_event_list", "null")).rejects.toThrow("EVENT_INVALID");
    await expect(rpc(null, "site_event_get", "null")).rejects.toThrow("EVENT_INVALID");
    const [count] = (
      await db.query<{ count: number }>(
        "select count(*)::int count from private.site_event_revisions where trial_only=false",
      )
    ).rows;
    expect(count.count).toBe(0);
  });
});
