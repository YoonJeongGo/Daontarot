// Partial SQL fixture only. Official Supabase/Auth/browser proof is recorded separately.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";
import type { ForumPost, ForumDetail, ForumPage, ForumReports } from "@/lib/forum";
let db: PGlite;
const q = (s: string) => `'${s.replaceAll("'", "''")}'`;
const id = () => q(randomUUID());
async function rpc<T>(actor: string | null, name: string, args = ""): Promise<T> {
  return (
    (await asUser(db, actor, `SELECT public.${name}(${args}) result`)).rows[0] as { result: T }
  ).result;
}
const save = (
  title: string,
  post?: ForumPost,
  actor = IDS.customerA,
  board = "general",
  request = id(),
) =>
  rpc<ForumPost>(
    actor,
    "forum_save_post",
    `${post ? q(post.id) : "null"},${q(board)},'general','all',${q(title)},'합성 글 본문',${post?.revision ?? 0},${request}`,
  );
const publication = (p: ForumPost, action = "publish", actor = IDS.customerA, request = id()) =>
  rpc<{ revision: number }>(
    actor,
    "forum_set_publication",
    `${q(p.id)},${q(action)},${p.revision},${request}`,
  );
const detail = (p: ForumPost, actor: string | null = null, manage = false) =>
  rpc<ForumDetail>(actor, "forum_get_post", `${q(p.id)},1,${manage}`);
const list = (
  actor: string | null = null,
  query = "",
  scope = "all",
  board = "all",
  sort = "latest",
  page = 1,
) =>
  rpc<ForumPage>(
    actor,
    "forum_list_posts",
    `${q(board)},'all','all',${q(sort)},${q(query)},${page},${q(scope)}`,
  );
async function published(title: string, actor = IDS.customerA, board = "general") {
  const p = await save(title, undefined, actor, board);
  await publication(p, "publish", actor);
  return (await detail(p, actor, true)).post;
}
const comment = (
  p: ForumPost,
  body = "합성 댓글",
  parent: string | null = null,
  actor = IDS.customerB,
) =>
  rpc<{ commentId: string; revision: number }>(
    actor,
    "forum_save_comment",
    `${q(p.id)},null,${parent ? q(parent) : "null"},${q(body)},0,false,${id()}`,
  );
const report = (p: ForumPost, kind = "post", target = p.id, actor = IDS.customerB) =>
  rpc<{ reportId: string }>(
    actor,
    "forum_report",
    `${q(p.id)},${q(kind)},${q(target)},'privacy','합성 개인정보 노출 검토 요청',${id()}`,
  );
const moderate = (r: ForumReports["items"][number], hidden: boolean, actor = IDS.admin) =>
  rpc(
    actor,
    "forum_moderate",
    `${q(r.id)},${hidden},'합성 운영 검토 사유 기록',${r.revision},${r.targetRevision},${id()}`,
  );
beforeAll(async () => {
  db = await createBookingDb();
  await db.exec(migrationSql("20261027030000_reference_support.sql"));
  await db.exec(migrationSql("20261027040000_reference_support_guards.sql"));
  try {
    await db.exec(migrationSql("20261027110000_reference_community.sql"));
  } catch (error) {
    const e = error as {
      message: string;
      position?: string;
      internalPosition?: string;
      where?: string;
    };
    throw new Error(
      `${e.message}; position=${e.position}; internal=${e.internalPosition}; where=${e.where}`,
    );
  }
}, 60000);
afterAll(async () => {
  await db?.close();
});
describe("forum SQL permissions, snapshots and visible aggregates", () => {
  it("keeps draft title/body absent from public lists/search/detail and from other users and admins", async () => {
    let p = await save("PRIVATE-DRAFT-ONLY");
    expect((await list(null, "PRIVATE-DRAFT-ONLY")).total).toBe(0);
    expect((await list(IDS.customerA, "PRIVATE-DRAFT-ONLY", "mine")).total).toBe(1);
    for (const actor of [null, IDS.customerB, IDS.tarotist, IDS.admin, IDS.ops]) {
      await expect(detail(p, actor)).rejects.toThrow(/NOT_FOUND/);
      await expect(detail(p, actor, true)).rejects.toThrow(/NOT_FOUND/);
    }
    await publication(p);
    p = (await detail(p, IDS.customerA, true)).post;
    const draft = await save("PRIVATE-EDIT-SNAPSHOT", p);
    expect((await detail(p)).post.title).toBe("PRIVATE-DRAFT-ONLY");
    expect((await list(null, "PRIVATE-EDIT-SNAPSHOT")).total).toBe(0);
    await expect(publication(p)).rejects.toThrow(/CONFLICT/);
    await publication(draft);
    expect((await detail(p)).post.title).toBe("PRIVATE-EDIT-SNAPSHOT");
  });
  it("retries lost responses once, rejects payload reuse and owner forgery", async () => {
    const request = id();
    const p = await save("재시도 글", undefined, IDS.customerA, "anonymous", request);
    expect((await save("재시도 글", undefined, IDS.customerA, "anonymous", request)).id).toBe(p.id);
    await expect(save("다른 내용", undefined, IDS.customerA, "anonymous", request)).rejects.toThrow(
      /CONFLICT/,
    );
    for (const actor of [IDS.customerB, IDS.tarotist, IDS.admin]) {
      await expect(save("타인 수정", p, actor, "anonymous")).rejects.toThrow(/FORBIDDEN/);
      await expect(publication(p, "publish", actor)).rejects.toThrow(/FORBIDDEN/);
    }
    await publication(p);
    const publicText = JSON.stringify(await detail(p));
    for (const forbidden of [IDS.customerA, "author_id", "alias_id", "email", "phone"])
      expect(publicText).not.toContain(forbidden);
    expect((await detail(p)).post.alias).toBe("익명");
  });
  it("guards editorial boards on save and publication, with no implicit counselor or admin impersonation", async () => {
    for (const board of ["magazine", "notice"]) {
      for (const actor of [IDS.customerA, IDS.tarotist, IDS.ops])
        await expect(save("운영 글 위조", undefined, actor, board)).rejects.toThrow(/FORBIDDEN/);
      const p = await published(`운영 ${board}`, IDS.admin, board);
      expect((await detail(p)).post.alias).toBe("다온 운영팀");
      expect((await list(null, "", "all", board)).items.every((x) => x.board === board)).toBe(true);
    }
    await expect(list(null, "", "mine")).rejects.toThrow(/AUTH_REQUIRED/);
    for (const table of [
      "forum_posts",
      "forum_comments",
      "forum_reactions",
      "forum_reports",
      "forum_audit",
    ]) {
      await expect(asUser(db, IDS.admin, `SELECT * FROM private.${table}`)).rejects.toThrow(
        /permission denied/,
      );
    }
    await expect(rpc(IDS.ops, "forum_list_reports")).rejects.toThrow(/FORBIDDEN/);
  });
  it("supports replies, own comments, stale writes and one reaction per account", async () => {
    const p = await published("댓글 대상 글");
    const c = await comment(p);
    const reply = await comment(p, "글쓴이의 답글", c.commentId, IDS.customerA);
    expect((await detail(p)).total).toBe(2);
    expect(
      (await detail(p, IDS.customerA)).comments.find((x) => x.id === reply.commentId)?.alias,
    ).toBe("글쓴이");
    expect((await list(IDS.customerB, "댓글 대상", "commented")).total).toBe(1);
    await expect(comment(p, "답글의 답글은 거부", reply.commentId)).rejects.toThrow(/NOT_FOUND/);
    const other = await published("다른 게시글");
    await expect(comment(other, "교차 글 답글 거부", c.commentId)).rejects.toThrow(/NOT_FOUND/);
    await expect(
      rpc(
        IDS.customerA,
        "forum_save_comment",
        `${q(p.id)},${q(c.commentId)},null,'수정 위조',1,false,${id()}`,
      ),
    ).rejects.toThrow(/FORBIDDEN/);
    await rpc(
      IDS.customerB,
      "forum_save_comment",
      `${q(p.id)},${q(c.commentId)},null,'댓글 변경',1,false,${id()}`,
    );
    await expect(
      rpc(
        IDS.customerB,
        "forum_save_comment",
        `${q(p.id)},${q(c.commentId)},null,'늦은 댓글',1,false,${id()}`,
      ),
    ).rejects.toThrow(/CONFLICT/);
    const request = id();
    const react = (liked: boolean, req = id()) =>
      rpc(
        IDS.customerA,
        "forum_set_reaction",
        `${q(p.id)},'comment',${q(c.commentId)},${liked},${req}`,
      );
    await react(true, request);
    await react(true, request);
    await react(true);
    expect((await detail(p)).comments.find((x) => x.id === c.commentId)?.reactionCount).toBe(1);
    await react(false);
    await react(true, request); // An old response retry cannot re-apply the obsolete action.
    expect((await detail(p)).comments.find((x) => x.id === c.commentId)?.reactionCount).toBe(0);
  });
  it("reports do not hide content; moderator hide/restore updates list, search, activity and child counts", async () => {
    const p = await published("숨김 검색 일치");
    const c = await comment(p);
    await comment(p, "부모를 따르는 답글", c.commentId, IDS.customerA);
    const rep = await report(p, "comment", c.commentId);
    expect((await detail(p)).total).toBe(2);
    let row = (await rpc<ForumReports>(IDS.admin, "forum_list_reports")).items.find(
      (x) => x.id === rep.reportId,
    )!;
    await expect(moderate(row, true, IDS.tarotist)).rejects.toThrow(/FORBIDDEN/);
    await moderate(row, true);
    expect((await detail(p)).total).toBe(0);
    expect((await detail(p)).post.commentCount).toBe(0);
    expect((await list(IDS.customerB, "숨김 검색", "commented")).total).toBe(0);
    await expect(moderate(row, false)).rejects.toThrow(/CONFLICT/);
    row = (await rpc<ForumReports>(IDS.admin, "forum_list_reports")).items.find(
      (x) => x.id === rep.reportId,
    )!;
    expect(row.history).toHaveLength(1);
    await moderate(row, false);
    expect((await detail(p)).post.commentCount).toBe(2);
    const postReport = await report(p);
    row = (await rpc<ForumReports>(IDS.admin, "forum_list_reports")).items.find(
      (x) => x.id === postReport.reportId,
    )!;
    await moderate(row, true);
    expect((await list(null, "숨김 검색")).total).toBe(0);
    await expect(detail(p)).rejects.toThrow(/NOT_FOUND/);
    const owner = (await detail(p, IDS.customerA, true)).post;
    await expect(publication(owner)).rejects.toThrow(/PUBLICATION_BLOCKED/);
    row = (await rpc<ForumReports>(IDS.admin, "forum_list_reports")).items.find(
      (x) => x.id === postReport.reportId,
    )!;
    await moderate(row, false);
    expect((await list(null, "숨김 검색")).total).toBe(1);
    const current = (await detail(p, IDS.customerA, true)).post;
    await publication(current, "delete");
    expect((await list(null, "숨김 검색")).total).toBe(0);
    expect((await list(IDS.customerA, "숨김 검색", "mine")).total).toBe(0);
    row = (await rpc<ForumReports>(IDS.admin, "forum_list_reports")).items.find(
      (x) => x.id === postReport.reportId,
    )!;
    expect(row.deleted).toBe(true);
    await expect(moderate(row, false)).rejects.toThrow(/NOT_FOUND/);
  });
  it("validates direct callers and caps reports without resetting existing records", async () => {
    await expect(
      rpc(
        IDS.customerA,
        "forum_save_post",
        `null,'general','general','all',E'\\t','body',0,${id()}`,
      ),
    ).rejects.toThrow(/INVALID/);
    await expect(
      rpc(null, "forum_list_posts", "'forged','all','all','latest','',1,'all'"),
    ).rejects.toThrow(/INVALID/);
    const p = await published("신고 속도 제한 대상");
    for (let i = 0; i < 5; i++) {
      const c = await comment(p, `신고 합성 댓글 ${i}`);
      await report(p, "comment", c.commentId, IDS.ops);
    }
    const extra = await comment(p, "제한 이후 합성 댓글");
    await expect(report(p, "comment", extra.commentId, IDS.ops)).rejects.toThrow(/RATE_LIMIT/);
    expect((await detail(p)).total).toBe(6);
  });
  it("ranks the same public posts by recent seven-day, thirty-day and lifetime reactions", async () => {
    // Synthetic history, created only in this in-memory database. All three posts are old
    // so a filter on publication date would produce the wrong ranking.
    const rows = await db.query<{ id: string; title: string }>(
      `INSERT INTO private.forum_posts
         (author_id,board,topic,specialty,title,body,published_topic,published_specialty,
          published_title,published_body,created_at,published_at)
       SELECT $1,'general','general','all',title,'합성 게시글','general','all',title,'합성 게시글',
          now()-interval '60 days', now()-interval '59 days'
       FROM (VALUES ('공감 기간 주간'), ('공감 기간 월간'), ('공감 기간 누적')) AS titles(title)
       RETURNING id,title`,
      [IDS.customerA],
    );
    const postId = (label: string) => rows.rows.find((p) => p.title === "공감 기간 " + label)!.id;
    for (const [label, age, voters] of [
      ["주간", 1, [IDS.customerB]],
      ["월간", 10, [IDS.customerB, IDS.tarotist]],
      ["누적", 40, [IDS.customerB, IDS.tarotist, IDS.admin]],
    ] as const) {
      for (const voter of voters) {
        await db.query(
          `INSERT INTO private.forum_reactions(actor_id,post_id,target_kind,target_id,created_at)
           VALUES($1,$2,'post',$2,now() - $3::int * interval '1 day')`,
          [voter, postId(label), age],
        );
      }
    }
    for (const [sort, first, totalReactions] of [
      ["week", "주간", 1],
      ["month", "월간", 2],
      ["popular", "누적", 3],
    ] as const) {
      const page = await list(null, "공감 기간", "all", "general", sort);
      expect(page.total).toBe(3);
      expect(page.items[0]).toMatchObject({ id: postId(first), reactionCount: totalReactions });
      expect((await detail(page.items[0])).post.id).toBe(postId(first));
    }
  });
});
