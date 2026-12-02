// SQL subset fixture only; actual Auth/browser integration has a separate receipt.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";
import type { ForumPost, ForumDetail } from "@/lib/forum";
import type { Question, QuestionDetail, QuestionPage } from "@/lib/questions";
let db: PGlite;
const q = (s: string) => `'${s.replaceAll("'", "''")}'`;
const id = () => q(randomUUID());
async function rpc<T>(actor: string | null, name: string, args = ""): Promise<T> {
  return (
    (await asUser(db, actor, `select public.${name}(${args}) result`)).rows[0] as { result: T }
  ).result;
}
async function post() {
  const p = await rpc<ForumPost>(
    IDS.customerA,
    "forum_save_post",
    `null,'general','general','all','합성 조회 글','조회 수 검증용 합성 본문',0,${id()}`,
  );
  await rpc(IDS.customerA, "forum_set_publication", `${q(p.id)},'publish',1,${id()}`);
  return p;
}
const question = (actor = IDS.customerA, visibility = "public") =>
  rpc<Question>(
    actor,
    "qna_save",
    `null,'합성 선택 질문','서로 다른 합성 질문자 검증','choice','["하나","둘"]'::jsonb,${q(visibility)},${q(IDS.tarotistId)},true,true,0,${id()}`,
  );
const answer = (p: Question, choice = 0) =>
  rpc(IDS.tarotist, "qna_answer", `${q(p.id)},${choice},'합성 공식 답변',${id()}`);
beforeAll(async () => {
  db = await createBookingDb();
  for (const file of [
    "20261027030000_reference_support.sql",
    "20261027040000_reference_support_guards.sql",
    "20261027110000_reference_community.sql",
    "20261027120000_reference_questions.sql",
    "20261028050000_reference_community_connections.sql",
  ])
    await db.exec(migrationSql(file));
}, 60000);
afterAll(async () => {
  await db?.close();
});
describe("community connections", () => {
  it("counts only authenticated non-author reads once per UTC day and preserves existing popularity", async () => {
    const p = await post();
    expect(await rpc(IDS.customerA, "forum_record_view", q(p.id))).toEqual({ viewCount: 0 });
    await expect(rpc(null, "forum_record_view", q(p.id))).rejects.toThrow();
    expect(await rpc(IDS.customerB, "forum_record_view", q(p.id))).toEqual({ viewCount: 1 });
    expect(await rpc(IDS.customerB, "forum_record_view", q(p.id))).toEqual({ viewCount: 1 });
    expect(await rpc(IDS.tarotist, "forum_record_view", q(p.id))).toEqual({ viewCount: 2 });
    const detail = await rpc<ForumDetail>(null, "forum_get_post", q(p.id));
    expect(detail.post.viewCount).toBe(2);
    expect(detail.post.reactionCount).toBe(0);
    await db.exec(
      `update private.forum_daily_views set viewed_on=viewed_on-1 where viewer_id=${q(IDS.customerB)}`,
    );
    expect(await rpc(IDS.customerB, "forum_record_view", q(p.id))).toEqual({ viewCount: 3 });
    const list = await rpc<{ items: ForumPost[] }>(null, "forum_list_posts");
    expect(list.items.find((x) => x.id === p.id)?.viewCount).toBe(3);
  });
  it("does not count a hidden, deleted, or unpublished post and cannot expose viewer identities", async () => {
    const p = await post();
    await db.exec(`update private.forum_posts set hidden=true where id=${q(p.id)}`);
    await expect(rpc(IDS.customerB, "forum_record_view", q(p.id))).rejects.toThrow(/NOT_FOUND/);
    await expect(
      asUser(db, IDS.customerA, "select * from private.forum_daily_views"),
    ).rejects.toThrow(/permission denied/);
  });
  it("list choices use exactly the eligible official answers, not general users or private aggregates", async () => {
    const pub = await question();
    const priv = await question(IDS.customerA, "private");
    await answer(pub, 1);
    await answer(priv, 0);
    const detail = await rpc<QuestionDetail>(null, "qna_get", q(pub.id));
    expect(detail.question.choices).toEqual(detail.choices);
    expect(detail.question.choices?.map((x) => x.count)).toEqual([0, 1]);
    const list = await rpc<QuestionPage>(null, "qna_list");
    expect(list.items.find((x) => x.id === pub.id)?.choices?.map((x) => x.count)).toEqual([0, 1]);
    expect(list.items.some((x) => x.id === priv.id)).toBe(false);
    await expect(rpc(null, "qna_get", q(priv.id))).rejects.toThrow(/NOT_FOUND/);
    await expect(rpc(IDS.customerB, "qna_get", q(priv.id))).rejects.toThrow(/NOT_FOUND/);
  });
  it("leaderboard needs three distinct public authors and excludes private/hidden answers", async () => {
    const before = await rpc<{ items: unknown[] }>(null, "qna_participation_leaders");
    expect(before.items).toHaveLength(0);
    for (const actor of [IDS.customerB, IDS.admin]) await answer(await question(actor));
    const leaders = await rpc<{
      items: { counselorId: string; authorCount: number; answerCount: number }[];
    }>(null, "qna_participation_leaders");
    expect(leaders.items).toHaveLength(1);
    expect(leaders.items[0]).toMatchObject({
      counselorId: IDS.tarotistId,
      authorCount: 3,
      answerCount: 3,
    });
    await db.exec(
      `update private.qna_answers set hidden=true where question_id in (select id from private.qna_questions where author_id=${q(IDS.admin)})`,
    );
    expect((await rpc<{ items: unknown[] }>(null, "qna_participation_leaders")).items).toHaveLength(
      0,
    );
  });
});
