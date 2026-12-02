// PostgreSQL subset proof only. Real Supabase Auth/UI verification is recorded separately.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";
import type { Question, QuestionDetail } from "@/lib/questions";
import type { QuestionComments } from "@/lib/question-comments";
let db: PGlite;
const q = (value: string) => `'${value.replaceAll("'", "''")}'`;
const request = () => q(randomUUID());
async function rpc<T>(actor: string | null, name: string, args = ""): Promise<T> {
  return (
    (await asUser(db, actor, `SELECT public.${name}(${args}) AS result`)).rows[0] as { result: T }
  ).result;
}
const create = (visibility = "public", publish = true) =>
  rpc<Question>(
    IDS.customerA,
    "qna_save",
    `null,'합성 일반댓글 질문','합성 본문','text','[]',${q(visibility)},'${IDS.tarotistId}',true,${publish},0,${request()}`,
  );
const comment = (
  question: Question,
  actor = IDS.customerB,
  parent: string | null = null,
  id: string | null = null,
  revision = 0,
  remove = false,
  req = request(),
) =>
  rpc<{ commentId: string; revision: number }>(
    actor,
    "qna_save_comment",
    `${q(question.id)},${id ? q(id) : "null"},${parent ? q(parent) : "null"},'합성 일반댓글 비공개 문장',${revision},${remove},${req}`,
  );
const list = (question: Question, actor: string | null = null) =>
  rpc<QuestionComments>(actor, "qna_comments", q(question.id));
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
    "20261028060000_reference_question_comments.sql",
  ])
    await db.exec(migrationSql(file));
}, 60000);
afterAll(async () => {
  await db?.close();
});

describe("general Q&A comments distinct from official answers", () => {
  it("connects existing forum comment/reply events once per owner with a protected internal destination", async () => {
    const post = await rpc<{ id: string; revision: number }>(
      IDS.customerA,
      "forum_save_post",
      `null,'anonymous','general','all','합성 익명 글','익명 민감 본문',0,${request()}`,
    );
    const published = await rpc<{ revision: number }>(
      IDS.customerA,
      "forum_set_publication",
      `${q(post.id)},'publish',1,${request()}`,
    );
    const parent = await rpc<{ commentId: string }>(
      IDS.customerB,
      "forum_save_comment",
      `${q(post.id)},null,null,'익명 댓글 본문',0,false,${request()}`,
    );
    const args = `${q(post.id)},null,${q(parent.commentId)},'익명 답글 본문',0,false,${request()}`;
    const reply = await rpc<{ commentId: string }>(IDS.tarotist, "forum_save_comment", args);
    expect(await rpc(IDS.tarotist, "forum_save_comment", args)).toEqual(reply);
    const query = `SELECT title,body,destination FROM public.notifications WHERE event_key='forum-comment:${reply.commentId}'`;
    for (const actor of [IDS.customerA, IDS.customerB]) {
      const rows = (await asUser(db, actor, query)).rows;
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ destination: `/community/post/${post.id}` });
      expect(JSON.stringify(rows)).not.toMatch(/익명|민감|10000000-/);
    }
    expect((await asUser(db, IDS.admin, query)).rows).toEqual([]);
    await rpc(
      IDS.customerA,
      "forum_set_publication",
      `${q(post.id)},'unpublish',${published.revision},${request()}`,
    );
    await expect(rpc(IDS.customerB, "forum_get_post", `${q(post.id)},1,false`)).rejects.toThrow(
      "FORUM_NOT_FOUND",
    );
    expect((await asUser(db, IDS.customerB, query)).rows).toHaveLength(1);
  });
  it("lets an ordinary member discuss without official-answer or choice count effects, deduplicating requests and notifications", async () => {
    const question = await create();
    const retry = request();
    const c = await comment(question, IDS.customerB, null, null, 0, false, retry);
    expect(await comment(question, IDS.customerB, null, null, 0, false, retry)).toEqual(c);
    const detail = await rpc<QuestionDetail>(IDS.customerA, "qna_get", q(question.id));
    expect(detail.question.answerCount).toBe(0);
    expect(detail.answers).toEqual([]);
    expect(await list(question)).toMatchObject({ total: 1, canWrite: false, closed: false });
    expect((await list(question, IDS.customerB)).items[0]).toMatchObject({
      id: c.commentId,
      isOwner: true,
    });
    expect(JSON.stringify(await list(question))).not.toContain(IDS.customerB);
    const event = `question-comment:${c.commentId}`;
    const rows = (
      await asUser(
        db,
        IDS.customerA,
        `SELECT title,body,destination FROM public.notifications WHERE event_key=${q(event)}`,
      )
    ).rows;
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain("비공개 문장");
    await expect(
      rpc(
        IDS.customerB,
        "qna_answer",
        `${q(question.id)},null,'일반 회원의 공식 답변 위장',${request()}`,
      ),
    ).rejects.toThrow("QNA_COUNSELOR_REQUIRED");
  });
  it("uses exact private question access for comment reads, writes and notifications including admins", async () => {
    const question = await create("private");
    for (const actor of [null, IDS.customerB, IDS.unrelatedTarotist, IDS.admin, IDS.ops]) {
      await expect(list(question, actor)).rejects.toThrow("QNA_NOT_FOUND");
      if (actor) await expect(comment(question, actor)).rejects.toThrow("QNA_NOT_FOUND");
    }
    const c = await comment(question, IDS.customerA);
    const reply = await comment(question, IDS.tarotist, c.commentId);
    expect((await list(question, IDS.customerA)).total).toBe(2);
    expect(
      (await list(question, IDS.tarotist)).items.find((item) => item.id === reply.commentId)
        ?.parentId,
    ).toBe(c.commentId);
    for (const actor of [IDS.customerB, IDS.unrelatedTarotist, IDS.admin, IDS.ops]) {
      expect(
        (
          await asUser(
            db,
            actor,
            `SELECT id FROM public.notifications WHERE event_key IN ('question-comment:${c.commentId}','question-comment:${reply.commentId}')`,
          )
        ).rows,
      ).toEqual([]);
      await expect(asUser(db, actor, "SELECT * FROM private.qna_comments")).rejects.toThrow(
        "permission denied",
      );
    }
    expect(
      (
        await asUser(
          db,
          IDS.tarotist,
          `SELECT id FROM public.notifications WHERE event_key='question-comment:${c.commentId}'`,
        )
      ).rows,
    ).toHaveLength(1);
    expect(
      (
        await asUser(
          db,
          IDS.customerA,
          `SELECT id FROM public.notifications WHERE event_key='question-comment:${reply.commentId}'`,
        )
      ).rows,
    ).toHaveLength(1);
  });
  it("rejects root/child reassignment, cross-question parents, second reply depth and foreign edits", async () => {
    const first = await create();
    const other = await create();
    const parent = await comment(first);
    const child = await comment(first, IDS.customerA, parent.commentId);
    await expect(comment(other, IDS.tarotist, parent.commentId)).rejects.toThrow("QNA_NOT_FOUND");
    await expect(comment(first, IDS.tarotist, child.commentId)).rejects.toThrow("QNA_NOT_FOUND");
    await expect(comment(first, IDS.customerA, null, child.commentId, 1)).rejects.toThrow(
      "QNA_FORBIDDEN",
    );
    for (const actor of [IDS.customerB, IDS.tarotist, IDS.admin])
      await expect(
        comment(first, actor, parent.commentId, child.commentId, 1, true),
      ).rejects.toThrow("QNA_FORBIDDEN");
    expect(
      (await comment(first, IDS.customerA, parent.commentId, child.commentId, 1)).revision,
    ).toBe(2);
    await expect(
      comment(first, IDS.customerA, parent.commentId, child.commentId, 1),
    ).rejects.toThrow("QNA_CONFLICT");
    await comment(first, IDS.customerB, null, parent.commentId, 1, true);
    expect(await list(first)).toMatchObject({ total: 0, items: [] });
    await expect(
      comment(first, IDS.customerA, parent.commentId, child.commentId, 2),
    ).rejects.toThrow("QNA_NOT_FOUND");
    expect(
      (await comment(first, IDS.customerA, parent.commentId, child.commentId, 2, true)).revision,
    ).toBe(3);
  });
  it("preserves readable discussion after close while allowing only author deletion", async () => {
    const question = await create();
    const c = await comment(question);
    await rpc(IDS.customerA, "qna_set_status", `${q(question.id)},'close',1,${request()}`);
    expect(await list(question, IDS.customerB)).toMatchObject({
      total: 1,
      closed: true,
      canWrite: false,
    });
    await expect(comment(question, IDS.customerB)).rejects.toThrow("QNA_CLOSED");
    await expect(comment(question, IDS.customerB, null, c.commentId, 1)).rejects.toThrow(
      "QNA_CLOSED",
    );
    await comment(question, IDS.customerB, null, c.commentId, 1, true);
    expect((await list(question)).total).toBe(0);
  });
  it("blocks all discussion on drafts or hidden/deleted parents and restores counts with parent visibility", async () => {
    const draft = await create("private", false);
    await expect(list(draft, IDS.customerA)).rejects.toThrow("QNA_NOT_FOUND");
    await expect(comment(draft, IDS.customerA)).rejects.toThrow("QNA_NOT_FOUND");
    const question = await create();
    await comment(question);
    const report = await rpc<{ reportId: string }>(
      IDS.customerB,
      "qna_report",
      `${q(question.id)},null,'합성 부모 숨김 확인',${request()}`,
    );
    await rpc(
      IDS.admin,
      "qna_moderate",
      `${q(report.reportId)},true,'합성 숨김 조치',1,${request()}`,
    );
    for (const actor of [null, IDS.customerA, IDS.customerB, IDS.admin])
      await expect(list(question, actor)).rejects.toThrow("QNA_NOT_FOUND");
    const hidden = await rpc<QuestionDetail>(IDS.customerA, "qna_get", q(question.id));
    await rpc(
      IDS.admin,
      "qna_moderate",
      `${q(report.reportId)},false,'합성 숨김 복원',${hidden.question.revision},${request()}`,
    );
    expect((await list(question)).total).toBe(1);
    const restored = await rpc<QuestionDetail>(IDS.customerA, "qna_get", q(question.id));
    await rpc(
      IDS.customerA,
      "qna_set_status",
      `${q(question.id)},'delete',${restored.question.revision},${request()}`,
    );
    await expect(list(question, IDS.customerA)).rejects.toThrow("QNA_NOT_FOUND");
  });
  it("prevents a private discussion from becoming public or moving recipient, without changing parent text rules", async () => {
    const question = await create("private");
    await comment(question, IDS.tarotist);
    const save = (visibility: string, recipient: string) =>
      rpc<Question>(
        IDS.customerA,
        "qna_save",
        `${q(question.id)},'변경 제목','변경 본문','text','[]',${q(visibility)},${q(recipient)},true,true,1,${request()}`,
      );
    await expect(save("public", IDS.tarotistId)).rejects.toThrow("QNA_DISCUSSION_PRIVACY_LOCKED");
    await expect(save("private", IDS.otherTarotistId)).rejects.toThrow(
      "QNA_DISCUSSION_PRIVACY_LOCKED",
    );
    expect((await save("private", IDS.tarotistId)).body).toBe("변경 본문");
    expect((await list(question, IDS.tarotist)).total).toBe(1);
  });
});
