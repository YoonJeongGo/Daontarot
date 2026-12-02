// Isolated PostgreSQL subset; this does not substitute for real Supabase Auth/browser evidence.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";
import type { NewsDetail, NewsPost } from "@/lib/news";
import type { PublicationDetail } from "@/lib/publication.types";
let db: PGlite;
const q = (value: string) => `'${value.replaceAll("'", "''")}'`;
const request = () => q(randomUUID());
async function rpc<T>(actor: string | null, name: string, args = ""): Promise<T> {
  return (
    (await asUser(db, actor, `SELECT public.${name}(${args}) AS result`)).rows[0] as { result: T }
  ).result;
}
async function post(publish = true) {
  const row = await rpc<NewsPost>(
    IDS.tarotist,
    "news_save_post",
    `null,'${IDS.tarotistId}','합성 소식','본문 비밀 아닌 테스트',0,${request()}`,
  );
  if (publish)
    await rpc(IDS.tarotist, "news_set_publication", `${q(row.id)},'publish',1,0,${request()}`);
  return row;
}
const comment = (postId: string, actor = IDS.customerA) =>
  rpc<{ commentId: string; revision: number }>(
    actor,
    "news_save_comment",
    `${q(postId)},null,'부모 댓글 민감 예시',0,false,${request()}`,
  );
const reply = (
  postId: string,
  parent: string,
  actor = IDS.customerB,
  id = request(),
  child: string | null = null,
  revision = 0,
  remove = false,
) =>
  rpc<{ commentId: string; revision: number }>(
    actor,
    "news_save_reply",
    `${q(postId)},${q(parent)},${child ? q(child) : "null"},'답글 민감 예시',${revision},${remove},${id}`,
  );
const notifications = async (actor: string, eventKey?: string) =>
  (
    await asUser(
      db,
      actor,
      `SELECT id,user_id,title,body,event_key,destination,read_at FROM public.notifications WHERE event_key IS NOT NULL${eventKey ? ` AND event_key=${q(eventKey)}` : ""}`,
    )
  ).rows as {
    id: string;
    user_id: string;
    title: string;
    body: string;
    event_key: string;
    destination: string;
    read_at: string | null;
  }[];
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
    "20261027120000_reference_questions.sql",
    "20261028010000_reference_publication.sql",
    "20261028020000_reference_replies_notifications.sql",
  ])
    await db.exec(migrationSql(file));
}, 60000);
afterAll(async () => {
  await db?.close();
});

describe("news replies and in-app notification boundaries", () => {
  it("notifies each post/parent owner once and retries without duplicate replies or events", async () => {
    const p = await post();
    const c = await comment(p.id);
    const retry = request();
    const r = await reply(p.id, c.commentId, IDS.customerB, retry);
    expect(await reply(p.id, c.commentId, IDS.customerB, retry)).toEqual(r);
    const event = `news-comment:${r.commentId}`;
    expect(await notifications(IDS.customerA, event)).toHaveLength(1);
    expect(await notifications(IDS.tarotist, event)).toHaveLength(1);
    for (const actor of [IDS.customerB, IDS.unrelatedTarotist, IDS.admin, IDS.ops])
      expect(await notifications(actor, event)).toEqual([]);
    const detail = await rpc<NewsDetail>(IDS.customerA, "news_get_post", q(p.id));
    expect(detail.post.commentCount).toBe(2);
    expect(detail.comments.find((row) => row.id === r.commentId)).toMatchObject({
      parentId: c.commentId,
      canEdit: false,
    });
    expect(JSON.stringify(await notifications(IDS.customerA, event))).not.toMatch(
      /민감|10000000-0000-4000-8000-000000000002/,
    );
    // Post owner and parent owner are the same recipient here, not two notifications.
    const own = await comment(p.id, IDS.tarotist);
    const same = await reply(p.id, own.commentId);
    expect(await notifications(IDS.tarotist, `news-comment:${same.commentId}`)).toHaveLength(1);
  });
  it("rejects drafts, cross-post parents, second reply depth and non-owner modifications", async () => {
    const p = await post();
    const c = await comment(p.id);
    const r = await reply(p.id, c.commentId);
    const draft = await post(false);
    await expect(reply(draft.id, c.commentId)).rejects.toThrow("NEWS_NOT_FOUND");
    await expect(reply(p.id, r.commentId)).rejects.toThrow("NEWS_NOT_FOUND");
    for (const actor of [IDS.customerA, IDS.tarotist, IDS.admin, IDS.ops])
      await expect(
        reply(p.id, c.commentId, actor, request(), r.commentId, 1, true),
      ).rejects.toThrow("NEWS_FORBIDDEN");
    const edited = await reply(p.id, c.commentId, IDS.customerB, request(), r.commentId, 1);
    expect(edited.revision).toBe(2);
    await expect(
      reply(p.id, c.commentId, IDS.customerB, request(), r.commentId, 1),
    ).rejects.toThrow("NEWS_CONFLICT");
  });
  it("keeps parent hide/restore/delete, reply counts and mutation permission consistent", async () => {
    const p = await post();
    const c = await comment(p.id);
    const r = await reply(p.id, c.commentId);
    const report = await rpc<{ reportId: string }>(
      IDS.customerB,
      "news_report",
      `${q(p.id)},'comment',${q(c.commentId)},'privacy','합성 신고 확인 사유',${request()}`,
    );
    await rpc(
      IDS.admin,
      "news_moderate",
      `${q(report.reportId)},true,'합성 숨김 확인',1,1,${request()}`,
    );
    const hidden = await rpc<NewsDetail>(IDS.customerB, "news_get_post", q(p.id));
    expect(hidden.comments).toEqual([]);
    expect(hidden.post.commentCount).toBe(0);
    await expect(reply(p.id, c.commentId)).rejects.toThrow("NEWS_NOT_FOUND");
    await expect(
      reply(p.id, c.commentId, IDS.customerB, request(), r.commentId, 1),
    ).rejects.toThrow("NEWS_NOT_FOUND");
    await expect(
      rpc(
        IDS.customerB,
        "news_save_comment",
        `${q(p.id)},${q(r.commentId)},'기존 RPC 우회 검사',1,false,${request()}`,
      ),
    ).rejects.toThrow("NEWS_NOT_FOUND");
    await expect(
      rpc(IDS.customerB, "news_set_reaction", `${q(p.id)},'comment',${q(r.commentId)},true`),
    ).rejects.toThrow("NEWS_NOT_FOUND");
    await expect(
      rpc(
        IDS.tarotist,
        "news_report",
        `${q(p.id)},'comment',${q(r.commentId)},'privacy','합성 신고 확인 사유',${request()}`,
      ),
    ).rejects.toThrow("NEWS_NOT_FOUND");
    await rpc(
      IDS.admin,
      "news_moderate",
      `${q(report.reportId)},false,'합성 복원 확인',2,2,${request()}`,
    );
    expect((await rpc<NewsDetail>(null, "news_get_post", q(p.id))).post.commentCount).toBe(2);
    await rpc(
      IDS.customerA,
      "news_save_comment",
      `${q(p.id)},${q(c.commentId)},'',3,true,${request()}`,
    );
    expect((await rpc<NewsDetail>(null, "news_get_post", q(p.id))).post.commentCount).toBe(0);
    // The author may remove their own retained reply even when its parent is gone.
    expect(
      (await reply(p.id, c.commentId, IDS.customerB, request(), r.commentId, 1, true)).revision,
    ).toBe(2);
  });
  it("retains only generic notification text after unpublish and destination rechecks visibility", async () => {
    const p = await post();
    const c = await comment(p.id);
    const r = await reply(p.id, c.commentId);
    await rpc(IDS.tarotist, "news_set_publication", `${q(p.id)},'unpublish',1,1,${request()}`);
    await expect(rpc(IDS.customerA, "news_get_post", q(p.id))).rejects.toThrow("NEWS_NOT_FOUND");
    const rows = await notifications(IDS.customerA, `news-comment:${r.commentId}`);
    expect(rows[0]).toMatchObject({
      destination: `/news/${p.id}`,
      body: "자세한 내용은 해당 화면에서 확인해 주세요.",
    });
  });
  it("stores private-question answer notifications only for the owner without exposing a private excerpt", async () => {
    const question = await rpc<{ id: string }>(
      IDS.customerA,
      "qna_save",
      `null,'비공개 질문 제목','비공개 질문 본문','text','[]'::jsonb,'private','${IDS.tarotistId}',true,true,0,${request()}`,
    );
    const retry = request();
    const args = `${q(question.id)},null,'비공개 공식 답변',${retry}`;
    const a = await rpc<{ answerId: string }>(IDS.tarotist, "qna_answer", args);
    expect(await rpc(IDS.tarotist, "qna_answer", args)).toEqual(a);
    const event = `question-answer:${a.answerId}`;
    const rows = await notifications(IDS.customerA, event);
    expect(rows).toHaveLength(1);
    expect(rows[0].destination).toBe(`/questions/${question.id}`);
    expect(JSON.stringify(rows)).not.toMatch(/비공개|공식 답변/);
    for (const actor of [IDS.customerB, IDS.admin, IDS.ops]) {
      expect(await notifications(actor, event)).toEqual([]);
      await expect(rpc(actor, "qna_get", q(question.id))).rejects.toThrow("QNA_NOT_FOUND");
    }
  });
  it("permits own read state only, rejects content/recipient edits and forged destinations", async () => {
    const own = (await notifications(IDS.customerA))[0];
    expect(own).toBeDefined();
    expect(
      (
        await asUser(
          db,
          IDS.customerB,
          `UPDATE public.notifications SET read_at=now() WHERE id=${q(own.id as string)} RETURNING id`,
        )
      ).rows,
    ).toEqual([]);
    await asUser(
      db,
      IDS.customerA,
      `UPDATE public.notifications SET read_at=now() WHERE id=${q(own.id as string)} AND read_at IS NULL`,
    );
    expect((await notifications(IDS.customerA, own.event_key as string))[0].read_at).not.toBeNull();
    for (const patch of [
      "title='위조 제목'",
      `user_id='${IDS.customerB}'`,
      "destination='https://evil.invalid'",
    ])
      await expect(
        asUser(
          db,
          IDS.customerA,
          `UPDATE public.notifications SET ${patch} WHERE id=${q(own.id as string)}`,
        ),
      ).rejects.toThrow("permission denied");
    await expect(
      asUser(
        db,
        IDS.admin,
        `INSERT INTO public.notifications(user_id,title,event_key,destination) VALUES('${IDS.customerA}','위조','forged','/counselor-apply')`,
      ),
    ).rejects.toThrow("permission denied");
    await expect(
      asUser(
        db,
        IDS.customerA,
        `SELECT private.reference_notify('${IDS.customerA}','forged','publication_on',null)`,
      ),
    ).rejects.toThrow("permission denied");
    await expect(
      db.exec(
        `INSERT INTO public.notifications(user_id,title,event_key,destination) VALUES('${IDS.customerA}','실패해야 함','bad-url','//evil.invalid')`,
      ),
    ).rejects.toThrow("notifications_internal_destination");
  });
  it("links real onboarding and explicit publication state changes with deduplicated safe events", async () => {
    const draft = {
      publicName: "합성 신청자",
      publicTitle: "소개 제목",
      publicIntroduction: "공개 소개 본문입니다.",
      contactName: "비공개 담당자",
      contactEmail: "secret@example.invalid",
      contactPhone: "010-0000-0000",
      experience: "비공개 심사 경력",
      field: "tarot",
      method: "booking",
    };
    const a = await rpc<{ id: string; revision: number }>(
      IDS.customerB,
      "onboarding_save_draft",
      `${q(JSON.stringify(draft))}::jsonb,0,${request()}`,
    );
    const s = await rpc<{ revision: number }>(
      IDS.customerB,
      "onboarding_submit",
      `${q(a.id)},${a.revision},true,${request()}`,
    );
    const retry = request();
    const args = `${q(a.id)},${s.revision},30000,true,'비공개 승인 심사 사유',${retry}`;
    const approved = await rpc<{ counselorId: string }>(IDS.admin, "onboarding_approve", args);
    expect(await rpc(IDS.admin, "onboarding_approve", args)).toEqual(approved);
    const view = await rpc<PublicationDetail>(
      IDS.admin,
      "publication_get",
      q(approved.counselorId),
    );
    const pubArgs = `${q(view.counselorId)},true,${view.revision},${q(view.reviewToken)},'비공개 공개 수행 사유',true,${request()}`;
    await rpc(IDS.admin, "publication_set_state", pubArgs);
    await rpc(IDS.admin, "publication_set_state", pubArgs);
    const rows = await notifications(IDS.customerB);
    expect(rows.filter((row) => (row.event_key as string).startsWith("onboarding:"))).toHaveLength(
      1,
    );
    expect(
      rows.filter((row) => (row.event_key as string).startsWith("counselor-publication:")),
    ).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toMatch(/비공개|secret@example/);
    expect(rows.map((row) => row.destination)).toEqual(
      expect.arrayContaining(["/counselor-apply", "/counselor-profile"]),
    );
  });
});
