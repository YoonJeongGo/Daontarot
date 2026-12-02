// PGlite permission/transaction subset, not official Auth or browser evidence.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";
import type { Question, QuestionDetail, QuestionPage } from "@/lib/questions";
import type { QuestionComments } from "@/lib/question-comments";
import type { SearchResult } from "@/lib/unified-search";
let db: PGlite;
const quote = (s: string) => `'${s.replaceAll("'", "''")}'`,
  request = () => quote(randomUUID());
async function rpc<T>(actor: string | null, name: string, args = ""): Promise<T> {
  return (
    (await asUser(db, actor, `SELECT public.${name}(${args}) AS result`)).rows[0] as { result: T }
  ).result;
}
const create = (visibility = "public", publish = true, title = "검색합성 질문") =>
  rpc<Question>(
    IDS.customerA,
    "qna_save",
    `null,${quote(title)},'검색합성 본문','text','[]',${quote(visibility)},'${IDS.tarotistId}',true,${publish},0,${request()}`,
  );
const comment = (q: Question, actor = IDS.customerA, parent: string | null = null) =>
  rpc<{ commentId: string; revision: number }>(
    actor,
    "qna_save_comment",
    `${quote(q.id)},null,${parent ? quote(parent) : "null"},'검색합성 일반댓글',0,false,${request()}`,
  );
const comments = (q: Question, actor: string | null = IDS.customerA) =>
  rpc<QuestionComments>(actor, "qna_comments", quote(q.id));
const reaction = (q: Question, c: string, actor = IDS.customerB, liked = true, id = request()) =>
  rpc<{ liked: boolean; reactionCount: number }>(
    actor,
    "qna_react_comment",
    `${quote(q.id)},${quote(c)},${liked},${id}`,
  );
const search = (query: string, actor: string | null = null, group = "all", page = 1) =>
  rpc<SearchResult>(actor, "search_everywhere", `${quote(query)},${quote(group)},${page}`);
beforeAll(async () => {
  db = await createBookingDb();
  for (const file of [
    "20261026010000_payment_sandbox.sql",
    "20261026020000_availability_customer_blocks.sql",
    "20261026030000_reviews_presence_rankings.sql",
    "20261027010000_rank_cache_safeupdate.sql",
    "20261027020000_reference_catalog.sql",
    "20261027050000_reference_catalog_extensions.sql",
    "20261027030000_reference_support.sql",
    "20261027040000_reference_support_guards.sql",
    "20261027080000_reference_counselor_news.sql",
    "20261027100000_reference_onboarding.sql",
    "20261027110000_reference_community.sql",
    "20261027120000_reference_questions.sql",
    "20261028010000_reference_publication.sql",
    "20261028020000_reference_replies_notifications.sql",
    "20261028050000_reference_community_connections.sql",
    "20261028060000_reference_question_comments.sql",
    "20261028070000_reference_qna_reactions.sql",
    "20261028080000_reference_unified_search.sql",
  ])
    await db.exec(migrationSql(file));
}, 60000);
afterAll(async () => {
  await db?.close();
});
describe("general-comment reactions and search visibility", () => {
  it("counts visible roots/replies identically in list/detail without adding answers or question likes", async () => {
    const q = await create(),
      root = await comment(q),
      reply = await comment(q, IDS.customerB, root.commentId);
    const result = await reaction(q, reply.commentId, IDS.customerA);
    expect(result).toEqual({ liked: true, reactionCount: 1 });
    expect(await reaction(q, reply.commentId, IDS.customerA)).toEqual(result);
    const detail = await rpc<QuestionDetail>(IDS.customerA, "qna_get", quote(q.id)),
      list = await rpc<QuestionPage>(null, "qna_list");
    expect(detail.question).toMatchObject({ commentCount: 2, answerCount: 0, reactionCount: 0 });
    expect(list.items.find((x) => x.id === q.id)?.commentCount).toBe(2);
    expect((await comments(q, null)).total).toBe(2);
    expect(
      (await comments(q, IDS.customerA)).items.find((x) => x.id === reply.commentId),
    ).toMatchObject({ liked: true, reactionCount: 1 });
  });
  it("replays the same request without undoing a later cancellation and rejects payload reuse", async () => {
    const q = await create(),
      c = await comment(q),
      id = request();
    expect(await reaction(q, c.commentId, IDS.customerB, true, id)).toEqual({
      liked: true,
      reactionCount: 1,
    });
    expect(await reaction(q, c.commentId, IDS.customerB, false)).toEqual({
      liked: false,
      reactionCount: 0,
    });
    expect(await reaction(q, c.commentId, IDS.customerB, true, id)).toEqual({
      liked: true,
      reactionCount: 1,
    });
    expect((await comments(q, IDS.customerB)).items[0]).toMatchObject({
      liked: false,
      reactionCount: 0,
    });
    await expect(reaction(q, c.commentId, IDS.customerB, false, id)).rejects.toThrow(
      /REQUEST_CONFLICT/,
    );
  });
  it("protects private reaction contents and counts including from an unrelated admin", async () => {
    const q = await create("private"),
      c = await comment(q),
      id = request();
    await reaction(q, c.commentId, IDS.tarotist, true, id);
    for (const actor of [IDS.customerB, IDS.unrelatedTarotist, IDS.admin, IDS.ops]) {
      await expect(comments(q, actor)).rejects.toThrow(/NOT_FOUND/);
      await expect(reaction(q, c.commentId, actor)).rejects.toThrow(/NOT_FOUND/);
      await expect(
        asUser(db, actor, "SELECT * FROM private.qna_comment_reactions"),
      ).rejects.toThrow(/permission denied/);
    }
    expect((await comments(q, IDS.tarotist)).items[0]).toMatchObject({
      reactionCount: 1,
      liked: true,
    });
    await db.exec(`UPDATE private.qna_questions SET hidden=true WHERE id=${quote(q.id)}`);
    await expect(reaction(q, c.commentId, IDS.tarotist, true, id)).rejects.toThrow(/NOT_FOUND/);
    expect(
      (await rpc<QuestionDetail>(IDS.customerA, "qna_get", quote(q.id))).question.commentCount,
    ).toBe(0);
  });
  it("rejects closed or deleted discussions, and does not expose deleted descendant reactions", async () => {
    const q = await create(),
      c = await comment(q),
      child = await comment(q, IDS.customerB, c.commentId),
      id = request();
    await reaction(q, child.commentId, IDS.tarotist, true, id);
    await rpc(
      IDS.customerA,
      "qna_save_comment",
      `${quote(q.id)},${quote(c.commentId)},null,'',1,true,${request()}`,
    );
    expect(await comments(q)).toMatchObject({ items: [], total: 0 });
    await expect(reaction(q, child.commentId, IDS.tarotist, true, id)).rejects.toThrow(/NOT_FOUND/);
    const q2 = await create(),
      c2 = await comment(q2);
    await reaction(q2, c2.commentId);
    await rpc(IDS.customerA, "qna_set_status", `${quote(q2.id)},'close',1,${request()}`);
    expect(await comments(q2)).toMatchObject({ total: 1, canWrite: false, closed: true });
    await expect(reaction(q2, c2.commentId, IDS.customerB, false)).rejects.toThrow(/CLOSED/);
  });
  it("search keeps private question title/summary/count limited to allowed actors and excludes owner drafts/hidden data", async () => {
    const q = await create("private", true, "비밀검색표식"),
      draft = await create("private", false, "초안검색표식");
    for (const actor of [null, IDS.customerB, IDS.unrelatedTarotist, IDS.admin, IDS.ops]) {
      const result = await search("비밀검색표식", actor, "questions");
      expect(result.groups[0]).toMatchObject({ items: [], total: 0 });
      expect(JSON.stringify(result)).not.toContain(q.id);
    }
    for (const actor of [IDS.customerA, IDS.tarotist])
      expect((await search("비밀검색표식", actor, "questions")).groups[0]).toMatchObject({
        total: 1,
        items: [{ id: q.id, private: true }],
      });
    expect((await search("초안검색표식", IDS.customerA, "questions")).groups[0].total).toBe(0);
    await db.exec(`UPDATE private.qna_questions SET hidden=true WHERE id=${quote(q.id)}`);
    expect((await search("비밀검색표식", IDS.customerA, "questions")).groups[0].total).toBe(0);
    expect(draft.status).toBe("draft");
  });
  it("search composes published forum/news snapshots, safe links and literal news wildcard input", async () => {
    const news = await rpc<{ id: string }>(
      IDS.tarotist,
      "news_save_post",
      `null,'${IDS.tarotistId}','통합표식 소식','공개 소식 본문',0,${request()}`,
    );
    await rpc(IDS.tarotist, "news_set_publication", `${quote(news.id)},'publish',1,0,${request()}`);
    await rpc(
      IDS.tarotist,
      "news_save_post",
      `${quote(news.id)},'${IDS.tarotistId}','미공개소식표식','소식 수정 초안',1,${request()}`,
    );
    const post = await rpc<{ id: string }>(
      IDS.customerB,
      "forum_save_post",
      `null,'anonymous','general','all','통합표식 게시글','게시된 본문',0,${request()}`,
    );
    await rpc(IDS.customerB, "forum_set_publication", `${quote(post.id)},'publish',1,${request()}`);
    await rpc(
      IDS.customerB,
      "forum_save_post",
      `${quote(post.id)},'anonymous','general','all','미공개표식','수정 중 비공개 본문',2,${request()}`,
    );
    const result = await search("통합표식");
    const group = result.groups.find((g) => g.kind === "community")!;
    expect(group.items[0]).toMatchObject({
      id: post.id,
      href: `/community/post/${post.id}`,
      summary: "게시된 본문",
    });
    expect(JSON.stringify(result)).not.toMatch(new RegExp(`${IDS.customerB}|alias|미공개표식`));
    expect(result.groups.find((g) => g.kind === "news")?.items).toEqual([
      expect.objectContaining({
        id: news.id,
        title: "통합표식 소식",
        summary: "공개 소식 본문",
        href: `/news/${news.id}`,
      }),
    ]);
    expect((await search("미공개소식표식", IDS.tarotist, "news")).groups[0].total).toBe(0);
    expect((await search("미공개표식", IDS.customerB, "community")).groups[0].total).toBe(0);
    expect((await search("%", null, "news")).groups[0].total).toBe(0);
    await db.exec(`UPDATE private.forum_posts SET hidden=true WHERE id=${quote(post.id)}`);
    expect((await search("통합표식", IDS.customerB, "community")).groups[0].total).toBe(0);
  });
  it("uses deterministic grouping and rejects invalid pagination without writing search history", async () => {
    const before = await db.query(
      "SELECT count(*)::int AS total FROM private.catalog_search_history",
    );
    expect((await search("검색합성")).groups.map((g) => g.kind)).toEqual([
      "counselors",
      "community",
      "questions",
      "news",
    ]);
    expect((await search("검색합성", null, "questions", 2)).groups[0]).toMatchObject({
      page: 2,
      size: 10,
      items: [],
    });
    expect(await search("  ")).toMatchObject({ groups: [] });
    await expect(search("x", null, "all", 2)).rejects.toThrow(/INVALID/);
    await expect(search("x", null, "private")).rejects.toThrow(/INVALID/);
    expect(
      (await db.query("SELECT count(*)::int AS total FROM private.catalog_search_history")).rows,
    ).toEqual(before.rows);
  });
});
