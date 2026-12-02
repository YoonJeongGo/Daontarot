// Partial in-memory SQL fixture; real Auth/Storage/browser evidence is separate.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";
import type { IntentDetail, IntentPage, IntentReport } from "@/lib/intents";
let db: PGlite;
const q = (s: string) => `'${s.replaceAll("'", "''")}'`;
const id = () => q(randomUUID());
async function rpc<T>(actor: string | null, name: string, args = ""): Promise<T> {
  return (
    (await asUser(db, actor, `SELECT public.${name}(${args}) result`)).rows[0] as { result: T }
  ).result;
}
const get = (post: string, actor: string | null = IDS.customerA) =>
  rpc<IntentDetail>(actor, "intent_get", `${q(post)},1`);
const list = (kind = "wish", actor: string | null = null, scope = "all", query = "") =>
  rpc<IntentPage>(actor, "intent_list", `${q(kind)},${q(scope)},'all','all',${q(query)},1`);
const save = (
  title: string,
  kind = "wish",
  visibility = "public",
  actor = IDS.customerA,
  request = id(),
  post: string | null = null,
  revision = 0,
  target = "2099-01-01",
) =>
  rpc<{ id: string; revision: number }>(
    actor,
    "intent_save",
    `${post ? q(post) : "null"},${q(kind)},${q(title)},'합성 본문', 'life',${q(visibility)},${kind === "prediction" ? q(target) : "null"},${revision},${request}`,
  );
const publish = (
  post: string,
  revision: number,
  actor = IDS.customerA,
  action = "publish",
  request = id(),
) =>
  rpc<{ id: string; revision: number }>(
    actor,
    "intent_publish",
    `${q(post)},${q(action)},${revision},${request}`,
  );
async function posted(title: string, kind = "wish", visibility = "public", actor = IDS.customerA) {
  const p = await save(title, kind, visibility, actor);
  await publish(p.id, p.revision, actor);
  return (await get(p.id, actor)).post;
}
const comment = (
  post: string,
  actor = IDS.customerB,
  parent: string | null = null,
  body = "합성 댓글",
) =>
  rpc<{ id: string; revision: number }>(
    actor,
    "intent_comment",
    `${q(post)},null,${parent ? q(parent) : "null"},${q(body)},false,0,${id()}`,
  );
const react = (
  post: string,
  actor = IDS.customerB,
  liked = true,
  kind = "post",
  target = post,
  request = id(),
) => rpc(actor, "intent_react", `${q(post)},${q(kind)},${q(target)},${liked},${request}`);
beforeAll(async () => {
  db = await createBookingDb();
  for (const file of [
    "20261027030000_reference_support.sql",
    "20261027040000_reference_support_guards.sql",
    "20261028030000_reference_content_flows.sql",
    "20261028090000_reference_predictions.sql",
    "20261028100000_reference_wishes.sql",
  ])
    await db.exec(migrationSql(file));
}, 60000);
afterAll(async () => {
  await db?.close();
});
describe("purpose-specific predictions and wishes SQL", () => {
  it("keeps private wishes and drafts absent from other roles, public search, counts and details", async () => {
    const p = await save("PRIVATE-WISH", "wish", "private");
    expect((await list("wish", null, "all", "PRIVATE-WISH")).total).toBe(0);
    expect((await list("wish", IDS.customerA, "mine", "PRIVATE-WISH")).total).toBe(1);
    await publish(p.id, 1);
    for (const actor of [
      null,
      IDS.customerB,
      IDS.tarotist,
      IDS.unrelatedTarotist,
      IDS.admin,
      IDS.ops,
    ]) {
      expect((await list("wish", actor, "all", "PRIVATE-WISH")).total).toBe(0);
      await expect(get(p.id, actor)).rejects.toThrow(/NOT_FOUND/);
      if (actor) await expect(comment(p.id, actor)).rejects.toThrow(/NOT_FOUND/);
    }
    const own = await get(p.id);
    expect(own.post.visibility).toBe("private");
    expect(own.post.canEdit).toBe(true);
    const serialized = JSON.stringify(own);
    expect(serialized).not.toContain(IDS.customerA);
    expect(serialized).not.toContain("owner_id");
    const privateComment = await comment(p.id, IDS.customerA, null, "PRIVATE-COMMENT");
    for (const [kind, target] of [
      ["post", p.id],
      ["comment", privateComment.id],
    ]) {
      await expect(
        rpc(
          IDS.customerA,
          "intent_report",
          `${q(p.id)},${q(kind)},${q(target)},'privacy','비공개 내용은 관리자에게 보내지 않음',${id()}`,
        ),
      ).rejects.toThrow(/NOT_FOUND/);
    }
    const adminReports = await rpc<{ items: IntentReport[] }>(IDS.admin, "intent_reports", "1");
    expect(JSON.stringify(adminReports)).not.toMatch(/PRIVATE-WISH|PRIVATE-COMMENT/);
  });
  it("requires an active counselor and a future initial target; freezes first-publication text and date", async () => {
    for (const actor of [IDS.customerA, IDS.admin, IDS.ops])
      await expect(save("전망 위조", "prediction", "public", actor)).rejects.toThrow(
        /COUNSELOR_REQUIRED/,
      );
    const old = await save(
      "지난 날짜 전망",
      "prediction",
      "public",
      IDS.tarotist,
      id(),
      null,
      0,
      "2000-01-01",
    );
    await expect(publish(old.id, 1, IDS.tarotist)).rejects.toThrow(/FUTURE_REQUIRED/);
    const p = await posted("독자 전망", "prediction", "public", IDS.tarotist);
    expect(p.counselorId).toBe(IDS.tarotistId);
    const before = await get(p.id, null);
    expect(before.versions).toHaveLength(1);
    await expect(
      save("사후 제목 변경", "prediction", "public", IDS.tarotist, id(), p.id, p.revision),
    ).rejects.toThrow(/CONTENT_LOCKED/);
    const stopped = await publish(p.id, p.revision, IDS.tarotist, "unpublish");
    await expect(get(p.id, null)).rejects.toThrow(/NOT_FOUND/);
    await expect(
      save(
        "중단 뒤 날짜 변경",
        "prediction",
        "public",
        IDS.tarotist,
        id(),
        p.id,
        stopped.revision,
        "2099-02-01",
      ),
    ).rejects.toThrow(/CONTENT_LOCKED/);
    await publish(p.id, stopped.revision, IDS.tarotist);
    expect((await get(p.id, null)).versions).toEqual(before.versions);
    await db.exec(`UPDATE public.tarotists SET is_active=false WHERE id=${q(IDS.tarotistId)}`);
    await expect(get(p.id, null)).rejects.toThrow(/NOT_FOUND/);
    expect((await get(p.id, IDS.tarotist)).post.id).toBe(p.id);
    await db.exec(`UPDATE public.tarotists SET is_active=true WHERE id=${q(IDS.tarotistId)}`);
  });
  it("retries one draft without duplicate rows and rejects payload reuse, stale CAS and foreign mutations", async () => {
    const request = id();
    const p = await save("재시도 소원", "wish", "public", IDS.customerA, request);
    expect(await save("재시도 소원", "wish", "public", IDS.customerA, request)).toEqual(p);
    await expect(save("다른 요청", "wish", "public", IDS.customerA, request)).rejects.toThrow(
      /CONFLICT/,
    );
    const updated = await save("초안 수정", "wish", "public", IDS.customerA, id(), p.id, 1);
    expect(updated.revision).toBe(2);
    await expect(
      save("오래된 초안", "wish", "public", IDS.customerA, id(), p.id, 1),
    ).rejects.toThrow(/CONFLICT/);
    for (const actor of [IDS.customerB, IDS.admin, IDS.ops])
      await expect(publish(p.id, 2, actor)).rejects.toThrow(/FORBIDDEN/);
    await publish(p.id, 2);
    await expect(
      save("공개범위 변경", "wish", "private", IDS.customerA, id(), p.id, 3),
    ).rejects.toThrow(/CONTENT_LOCKED/);
  });
  it("handles owned replies, visible counts, reactions and hidden-parent exclusion without mixing targets", async () => {
    const p = await posted("댓글 소원");
    const c = await comment(p.id);
    const reply = await comment(p.id, IDS.customerA, c.id, "소원 작성자의 답글");
    expect((await get(p.id)).total).toBe(2);
    expect((await list("wish", null, "all", "댓글 소원")).items[0].commentCount).toBe(2);
    await expect(comment(p.id, IDS.customerA, reply.id)).rejects.toThrow(/NOT_FOUND/);
    const key = id();
    await react(p.id, IDS.customerA, true, "comment", c.id, key);
    await react(p.id, IDS.customerA, true, "comment", c.id, key);
    expect((await get(p.id)).comments.find((x) => x.id === c.id)?.reactionCount).toBe(1);
    await expect(
      rpc(
        IDS.customerA,
        "intent_comment",
        `${q(p.id)},${q(c.id)},null,'타인 변경',false,1,${id()}`,
      ),
    ).rejects.toThrow(/FORBIDDEN/);
    await rpc(
      IDS.customerB,
      "intent_comment",
      `${q(p.id)},${q(c.id)},null,'댓글 수정',false,1,${id()}`,
    );
    await rpc(IDS.customerB, "intent_comment", `${q(p.id)},${q(c.id)},null,'',true,2,${id()}`);
    expect((await get(p.id)).total).toBe(0);
    expect((await list("wish", null, "all", "댓글 소원")).items[0].commentCount).toBe(0);
    await expect(react(p.id, IDS.customerA, true, "comment", reply.id)).rejects.toThrow(
      /NOT_FOUND/,
    );
  });
  it("uses one participation per actor and purpose, supports cancellation and private isolation", async () => {
    const p = await posted("참여 소원");
    await react(p.id);
    await react(p.id);
    expect((await get(p.id, IDS.customerB)).post.reactionCount).toBe(1);
    expect((await list("wish", IDS.customerB, "participated", "참여 소원")).total).toBe(1);
    await react(p.id, IDS.customerB, false);
    expect((await get(p.id)).post.reactionCount).toBe(0);
    expect((await list("wish", IDS.customerB, "participated", "참여 소원")).total).toBe(0);
    await expect(react(p.id, IDS.customerB, true, "post", randomUUID())).rejects.toThrow(
      /NOT_FOUND/,
    );
  });
  it("records reports once and requires admin CAS to hide/restore with audit and retained published snapshot", async () => {
    const p = await posted("신고 대상 소원");
    const request = id();
    const report = () =>
      rpc<{ id: string; duplicate: boolean }>(
        IDS.customerB,
        "intent_report",
        `${q(p.id)},'post',${q(p.id)},'privacy','합성 신고 검토 사유',${request}`,
      );
    const result = await report();
    expect(await report()).toEqual(result);
    for (const actor of [IDS.customerA, IDS.tarotist, IDS.ops])
      await expect(rpc(actor, "intent_reports")).rejects.toThrow(/FORBIDDEN/);
    let item = (await rpc<{ items: IntentReport[] }>(IDS.admin, "intent_reports")).items.find(
      (x) => x.id === result.id,
    )!;
    await rpc(
      IDS.admin,
      "intent_moderate",
      `${q(item.id)},true,'합성 숨김 처리 사유',${item.revision},${item.targetRevision},${id()}`,
    );
    await expect(get(p.id, IDS.customerB)).rejects.toThrow(/NOT_FOUND/);
    expect((await get(p.id)).post.hidden).toBe(true);
    await expect(publish(p.id, p.revision + 1)).rejects.toThrow(/UNAVAILABLE/);
    await expect(
      rpc(
        IDS.admin,
        "intent_moderate",
        `${q(item.id)},false,'오래된 처리 요청',${item.revision},${item.targetRevision},${id()}`,
      ),
    ).rejects.toThrow(/CONFLICT/);
    item = (await rpc<{ items: IntentReport[] }>(IDS.admin, "intent_reports")).items.find(
      (x) => x.id === result.id,
    )!;
    await rpc(
      IDS.admin,
      "intent_moderate",
      `${q(item.id)},false,'합성 복원 처리 사유',${item.revision},${item.targetRevision},${id()}`,
    );
    expect((await get(p.id, null)).versions).toHaveLength(1);
    const audit = await db.query<{ action: string }>(
      `SELECT action FROM private.intent_audit WHERE post_id=${q(p.id)} ORDER BY id`,
    );
    expect(audit.rows.map((x) => x.action)).toContain("moderate_restore");
  });
  it("blocks new participation when unavailable while retaining own records and deletion rights", async () => {
    const p = await posted("제공 중단 전 소원");
    await db.exec("UPDATE private.play_catalog SET enabled=false,visible=false WHERE key='wishes'");
    expect((await list("wish", null, "all", "제공 중단 전 소원")).total).toBe(0);
    expect((await list("wish", IDS.customerA, "mine", "제공 중단 전 소원")).total).toBe(1);
    await expect(comment(p.id)).rejects.toThrow(/NOT_FOUND/);
    expect((await get(p.id)).canInteract).toBe(false);
    await publish(p.id, p.revision, IDS.customerA, "delete");
    await expect(get(p.id)).rejects.toThrow(/NOT_FOUND/);
    await db.exec("UPDATE private.play_catalog SET enabled=true,visible=true WHERE key='wishes'");
  });
  it("denies every direct private table and service-role business function path", async () => {
    for (const table of [
      "intent_posts",
      "intent_versions",
      "intent_comments",
      "intent_reactions",
      "intent_reports",
      "intent_audit",
    ])
      for (const actor of [IDS.customerA, IDS.admin])
        await expect(asUser(db, actor, `SELECT * FROM private.${table}`)).rejects.toThrow(
          /permission denied/,
        );
    await db.exec("BEGIN; SET LOCAL ROLE service_role");
    await expect(db.query("SELECT public.intent_list('wish')")).rejects.toThrow(
      /permission denied/,
    );
    await db.exec("ROLLBACK");
  });
  it("orders future dates and real likes deterministically without turning votes into outcome certification", async () => {
    const far = await save(
      "정렬 전망 늦은 날",
      "prediction",
      "public",
      IDS.tarotist,
      id(),
      null,
      0,
      "2100-01-01",
    );
    const near = await save(
      "정렬 전망 이른 날",
      "prediction",
      "public",
      IDS.tarotist,
      id(),
      null,
      0,
      "2099-01-01",
    );
    await publish(far.id, 1, IDS.tarotist);
    await publish(near.id, 1, IDS.tarotist);
    const sorted = await rpc<IntentPage>(
      null,
      "intent_list",
      "'prediction','all','all','future','정렬 전망',1,'target'",
    );
    expect(sorted.items.map((p) => p.id)).toEqual([near.id, far.id]);
    await react(far.id);
    const popular = await rpc<IntentPage>(
      null,
      "intent_list",
      "'prediction','all','all','all','정렬 전망',1,'popular'",
    );
    expect(popular.items[0].id).toBe(far.id);
    expect(JSON.stringify(popular)).not.toMatch(/accuracy|correct|achievement|적중/);
    expect(
      (
        await rpc<IntentPage>(
          null,
          "intent_list",
          "'prediction','all','all','past','정렬 전망',1,'latest'",
        )
      ).total,
    ).toBe(0);
  });
  it("includes the Korean calendar day in the future list and excludes it from past results", async () => {
    // Historical reads only: create three already-published examples in the disposable fixture.
    // The first-publication RPC still requires a future date. No clock or existing row is changed.
    await db.query(
      `INSERT INTO private.intent_posts
        (kind, owner_id, counselor_id, title, body, topic, visibility, target_date,
         revision, created_at, first_published_at, published_at)
       SELECT 'prediction', $1, $2, '한국 날짜 경계 ' || label, '합성 전망', 'life', 'public',
         (now() AT TIME ZONE 'Asia/Seoul')::date + offset_days,
         2, now() - interval '4 days', now() - interval '3 days', now() - interval '3 days'
       FROM (VALUES (-1, '어제'), (0, '오늘'), (1, '내일')) AS dates(offset_days, label)`,
      [IDS.tarotist, IDS.tarotistId],
    );
    const read = (period: string) =>
      rpc<IntentPage>(
        null,
        "intent_list",
        `'prediction','all','life',${q(period)},'한국 날짜 경계',1,'target'`,
      );
    const future = await read("future");
    expect(future.items.map((p) => p.title)).toEqual([
      "한국 날짜 경계 오늘",
      "한국 날짜 경계 내일",
    ]);
    expect(future.total).toBe(2);
    expect((await get(future.items[0].id, null)).post.targetDate).toBe(future.items[0].targetDate);
    const past = await read("past");
    expect(past.items.map((p) => p.title)).toEqual(["한국 날짜 경계 어제"]);
    expect(past.total).toBe(1);
    expect((await read("all")).total).toBe(3);
  });
  it("preserves daily write quotas after deletion rather than counting only visible posts", async () => {
    const [{ count }] = (
      await db.query<{ count: number }>(
        `SELECT count(*)::integer count FROM private.intent_posts WHERE owner_id=${q(IDS.customerA)} AND created_at>now()-interval '24 hours'`,
      )
    ).rows;
    for (let index = count; index < 10; index++) await save(`한도 소원 ${index}`);
    await expect(save("한도를 넘는 소원")).rejects.toThrow(/RATE_LIMIT/);
    const mine = await list("wish", IDS.customerA, "mine");
    const p = mine.items[0];
    await publish(p.id, p.revision, IDS.customerA, "delete");
    await expect(save("삭제 후에도 같은 한도")).rejects.toThrow(/RATE_LIMIT/);
  });
});
