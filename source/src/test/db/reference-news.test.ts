// Deliberately partial SQL fixture. Actual Auth/application coverage is separate.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";
import type { NewsDetail, NewsPage, NewsPost, NewsReports } from "@/lib/news";
let db: PGlite;
const q = (s: string) => `'${s.replaceAll("'", "''")}'`;
const id = () => q(randomUUID());
async function rpc<T>(actor: string | null, name: string, args = ""): Promise<T> {
  return (
    (await asUser(db, actor, `SELECT public.${name}(${args}) result`)).rows[0] as { result: T }
  ).result;
}
const save = (title: string, post?: NewsPost, actor = IDS.tarotist, request = id()) =>
  rpc<NewsPost>(
    actor,
    "news_save_post",
    `${post ? q(post.id) : "null"},'${IDS.tarotistId}',${q(title)},'합성 본문입니다',${post?.revision ?? 0},${request}`,
  );
const publish = (post: NewsPost, action = "publish", actor = IDS.tarotist) =>
  rpc(
    actor,
    "news_set_publication",
    `${q(post.id)},${q(action)},${post.revision},${post.publicationRevision},${id()}`,
  );
const detail = (post: NewsPost, actor: string | null = null, manage = false) =>
  rpc<NewsDetail>(actor, "news_get_post", `${q(post.id)},1,${manage}`);
const report = (post: NewsPost, kind = "post", target = post.id, actor = IDS.customerA) =>
  rpc<{ reportId: string }>(
    actor,
    "news_report",
    `${q(post.id)},${q(kind)},${q(target)},'privacy','합성 개인정보 노출 검토 요청',${id()}`,
  );
beforeAll(async () => {
  db = await createBookingDb();
  await db.exec(migrationSql("20261027030000_reference_support.sql"));
  await db.exec(migrationSql("20261027040000_reference_support_guards.sql"));
  try {
    await db.exec(migrationSql("20261027080000_reference_counselor_news.sql"));
  } catch (error) {
    const e = error as {
      message: string;
      position?: string;
      internalPosition?: string;
      where?: string;
    };
    throw new Error(
      `${e.message}; SQL position=${e.position}; internal=${e.internalPosition}; context=${e.where}`,
    );
  }
}, 60000);
afterAll(async () => {
  await db?.close();
});
describe("counselor news SQL authorization and publication", () => {
  it("keeps drafts private, separates saved draft from public snapshot and rejects stale publication", async () => {
    let post = await save("초안은 비공개");
    for (const actor of [null, IDS.customerA, IDS.unrelatedTarotist, IDS.ops]) {
      await expect(detail(post, actor)).rejects.toThrow(/NEWS_NOT_FOUND/);
      await expect(detail(post, actor, true)).rejects.toThrow(/NEWS_NOT_FOUND/);
    }
    await publish(post);
    post = (await detail(post, IDS.tarotist, true)).post;
    const updated = await save("수정 초안은 아직 비공개", post);
    expect((await detail(updated)).post.title).toBe("초안은 비공개");
    await expect(publish(post)).rejects.toThrow(/NEWS_CONFLICT/);
    await publish(updated);
    expect((await detail(updated)).post.title).toBe("수정 초안은 아직 비공개");
  });
  it("deduplicates lost-response create, rejects payload reuse and denies customers and other counselors", async () => {
    const request = id();
    const post = await save("재시도", undefined, IDS.tarotist, request);
    expect((await save("재시도", undefined, IDS.tarotist, request)).id).toBe(post.id);
    await expect(save("다른 본문", undefined, IDS.tarotist, request)).rejects.toThrow(/CONFLICT/);
    for (const actor of [IDS.customerA, IDS.unrelatedTarotist, IDS.ops, IDS.admin]) {
      await expect(save("권한 없는 수정", post, actor)).rejects.toThrow(/FORBIDDEN/);
      await expect(publish(post, "publish", actor)).rejects.toThrow(/FORBIDDEN/);
    }
    expect(
      (await rpc<NewsPage>(IDS.tarotist, "news_list_posts", "'',1,true")).items.filter(
        (p) => p.id === post.id,
      ),
    ).toHaveLength(1);
  });
  it("validates SQL direct callers and protects private tables even from application admins", async () => {
    await expect(
      rpc(IDS.tarotist, "news_save_post", `null,'${IDS.tarotistId}',E'\\t',E'\\n',0,${id()}`),
    ).rejects.toThrow(/INVALID/);
    for (const table of [
      "counselor_news",
      "news_comments",
      "news_reactions",
      "news_reports",
      "news_audit",
    ])
      await expect(asUser(db, IDS.admin, `SELECT * FROM private.${table}`)).rejects.toThrow(
        /permission denied/,
      );
    await expect(rpc(IDS.ops, "news_list_reports")).rejects.toThrow(/FORBIDDEN/);
  });
  it("keeps one reaction per account and denies foreign comment writes", async () => {
    const post = await save("댓글과 공감");
    await publish(post);
    const request = id();
    const args = `${q(post.id)},null,'합성 댓글',0,false,${request}`;
    const comment = await rpc<{ commentId: string }>(IDS.customerA, "news_save_comment", args);
    expect(
      (await rpc<{ commentId: string }>(IDS.customerA, "news_save_comment", args)).commentId,
    ).toBe(comment.commentId);
    await expect(
      rpc(
        IDS.customerB,
        "news_save_comment",
        `${q(post.id)},${q(comment.commentId)},'타인 수정',1,false,${id()}`,
      ),
    ).rejects.toThrow(/FORBIDDEN/);
    for (let i = 0; i < 2; i++)
      await rpc(
        IDS.customerB,
        "news_set_reaction",
        `${q(post.id)},'comment',${q(comment.commentId)},true`,
      );
    expect((await detail(post)).comments[0].reactionCount).toBe(1);
    const mine = await detail(post, IDS.customerA);
    expect(mine.comments[0].canEdit).toBe(true);
    const publicText = JSON.stringify(await detail(post));
    expect(publicText).not.toContain(IDS.customerA);
    expect(publicText).not.toContain("reporter_id");
    await rpc(
      IDS.customerB,
      "news_set_reaction",
      `${q(post.id)},'comment',${q(comment.commentId)},false`,
    );
    expect((await detail(post)).comments[0].reactionCount).toBe(0);
    await rpc(
      IDS.customerA,
      "news_save_comment",
      `${q(post.id)},${q(comment.commentId)},'',1,true,${id()}`,
    );
    expect((await detail(post)).post.commentCount).toBe(0);
    await expect(
      rpc(
        IDS.customerB,
        "news_set_reaction",
        `${q(post.id)},'comment',${q(comment.commentId)},true`,
      ),
    ).rejects.toThrow(/NOT_FOUND/);
  });
  it("reports alone do not hide content; admin hide and restore update public visibility and block republish bypass", async () => {
    let post = await save("신고와 운영 관리");
    await publish(post);
    const r = await report(post);
    expect((await detail(post)).post.title).toBe(post.title);
    await rpc(
      IDS.admin,
      "news_moderate",
      `${q(r.reportId)},true,'개인정보 확인으로 합성 숨김',1,1,${id()}`,
    );
    await expect(detail(post)).rejects.toThrow(/NOT_FOUND/);
    post = (await detail(post, IDS.tarotist, true)).post;
    await expect(publish(post)).rejects.toThrow(/PUBLICATION_BLOCKED/);
    await rpc(
      IDS.admin,
      "news_moderate",
      `${q(r.reportId)},false,'확인 후 합성 복원 처리',2,2,${id()}`,
    );
    expect((await detail(post)).post.title).toBe(post.title);
    const reports = await rpc<NewsReports>(IDS.admin, "news_list_reports");
    expect(reports.items.find((x) => x.id === r.reportId)).toMatchObject({
      hidden: false,
      status: "resolved",
      revision: 3,
    });
  });
  it("unpublish/delete remove list, detail, comments and reactions without pretending external notifications were sent", async () => {
    let post = await save("미게시와 삭제");
    await publish(post);
    post = (await detail(post, IDS.tarotist, true)).post;
    await publish(post, "unpublish");
    await expect(detail(post)).rejects.toThrow(/NOT_FOUND/);
    expect((await rpc<NewsPage>(null, "news_list_posts", `'미게시와 삭제',1,false`)).total).toBe(0);
    post = (await detail(post, IDS.tarotist, true)).post;
    await publish(post, "delete");
    await expect(detail(post, IDS.tarotist, true)).rejects.toThrow(/NOT_FOUND/);
    await expect(
      rpc(IDS.customerA, "news_save_comment", `${q(post.id)},null,'삭제 글 댓글',0,false,${id()}`),
    ).rejects.toThrow(/NOT_FOUND/);
    await expect(
      rpc(
        IDS.tarotist,
        "news_set_publication",
        `${q(post.id)},'publish',${post.revision},${post.publicationRevision! + 1},${id()}`,
      ),
    ).rejects.toThrow(/FORBIDDEN|NOT_FOUND/);
    expect(
      (
        await db.query(
          `SELECT deleted_at IS NOT NULL AS deleted FROM private.counselor_news WHERE id=${q(post.id)}`,
        )
      ).rows[0],
    ).toMatchObject({ deleted: true });
  });
  it("rejects stale moderation from another report for the same post and preserves the reported body", async () => {
    let post = await save("여러 신고의 동일 대상 CAS");
    await publish(post);
    const first = await report(post);
    const second = await report(post, "post", post.id, IDS.customerB);
    const before = await rpc<NewsReports>(IDS.admin, "news_list_reports");
    const a = before.items.find((item) => item.id === first.reportId)!;
    const b = before.items.find((item) => item.id === second.reportId)!;
    expect(a.targetText).toContain("합성 본문입니다");
    expect(a.reportedText).toContain("합성 본문입니다");
    expect(a.targetRevision).toBe(1);
    expect(b.targetRevision).toBe(1);
    const request = id();
    const hideArgs = `${q(a.id)},true,'첫 신고로 숨김 처리',${a.revision},${a.targetRevision},${request}`;
    await rpc(IDS.admin, "news_moderate", hideArgs);
    await rpc(IDS.admin, "news_moderate", hideArgs);
    await expect(
      rpc(
        IDS.admin,
        "news_moderate",
        `${q(b.id)},false,'오래된 다른 신고로 복원',${b.revision},${b.targetRevision},${id()}`,
      ),
    ).rejects.toThrow("NEWS_CONFLICT");
    await expect(detail(post)).rejects.toThrow("NEWS_NOT_FOUND");
    const fresh = (await rpc<NewsReports>(IDS.admin, "news_list_reports")).items.find(
      (item) => item.id === b.id,
    )!;
    await rpc(
      IDS.admin,
      "news_moderate",
      `${q(fresh.id)},false,'현재 대상을 재검토 후 복원',${fresh.revision},${fresh.targetRevision},${id()}`,
    );
    post = (await detail(post, IDS.tarotist, true)).post;
    await publish(post, "unpublish");
    const unpub = (await rpc<NewsReports>(IDS.admin, "news_list_reports")).items.find(
      (item) => item.id === a.id,
    )!;
    expect(unpub.targetText).toBe("현재 게시본 없음");
    expect(unpub.reportedText).toContain("여러 신고의 동일 대상 CAS\n합성 본문입니다");
  });
  it("compares the reported comment revision and will not restore comments under a deleted post", async () => {
    let post = await save("댓글 변경과 신고 CAS");
    await publish(post);
    const comment = await rpc<{ commentId: string }>(
      IDS.customerA,
      "news_save_comment",
      `${q(post.id)},null,'최초 신고 대상 합성 댓글',0,false,${id()}`,
    );
    const receipt = await report(post, "comment", comment.commentId);
    const before = (await rpc<NewsReports>(IDS.admin, "news_list_reports")).items.find(
      (item) => item.id === receipt.reportId,
    )!;
    await rpc(
      IDS.customerA,
      "news_save_comment",
      `${q(post.id)},${q(comment.commentId)},'수정된 합성 댓글',1,false,${id()}`,
    );
    await expect(
      rpc(
        IDS.admin,
        "news_moderate",
        `${q(before.id)},true,'오래된 본문 기준 숨김',${before.revision},${before.targetRevision},${id()}`,
      ),
    ).rejects.toThrow("NEWS_CONFLICT");
    const fresh = (await rpc<NewsReports>(IDS.admin, "news_list_reports")).items.find(
      (item) => item.id === receipt.reportId,
    )!;
    expect(fresh.targetText).toBe("수정된 합성 댓글");
    expect(fresh.reportedText).toBe("최초 신고 대상 합성 댓글");
    await rpc(
      IDS.admin,
      "news_moderate",
      `${q(fresh.id)},true,'수정된 댓글 검토 후 숨김',${fresh.revision},${fresh.targetRevision},${id()}`,
    );
    expect((await detail(post)).post.commentCount).toBe(0);
    post = (await detail(post, IDS.tarotist, true)).post;
    await publish(post, "delete");
    const deleted = (await rpc<NewsReports>(IDS.admin, "news_list_reports")).items.find(
      (item) => item.id === receipt.reportId,
    )!;
    expect(deleted.deleted).toBe(true);
    await expect(
      rpc(
        IDS.admin,
        "news_moderate",
        `${q(deleted.id)},false,'상위 삭제 글의 댓글 복원',${deleted.revision},${deleted.targetRevision},${id()}`,
      ),
    ).rejects.toThrow("NEWS_NOT_FOUND");
  });
});
