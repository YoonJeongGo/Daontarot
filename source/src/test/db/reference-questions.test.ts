// PGlite subset fixture; not official Supabase/Auth or browser evidence.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";
import type { Question, QuestionDetail, QuestionPage, QuestionReports } from "@/lib/questions";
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
  {
    actor = IDS.customerA,
    question = null as Question | null,
    visibility = "public",
    publish = true,
    kind = "text",
    options = "[]",
    request = id(),
    recipient = IDS.tarotistId,
    anonymous = true,
  } = {},
) =>
  rpc<Question>(
    actor,
    "qna_save",
    `${question ? q(question.id) : "null"},${q(title)},'합성 질문 내용',${q(kind)},${q(options)}::jsonb,${q(visibility)},'${recipient}',${anonymous},${publish},${question?.revision ?? 0},${request}`,
  );
const detail = (post: Question, actor: string | null = null) =>
  rpc<QuestionDetail>(actor, "qna_get", q(post.id));
const answer = (
  post: Question,
  actor = IDS.tarotist,
  choice: number | null = null,
  request = id(),
  body = "합성 상담사 답변",
) =>
  rpc<{ answerId: string }>(
    actor,
    "qna_answer",
    `${q(post.id)},${choice ?? "null"},${q(body)},${request}`,
  );
const report = (post: Question, answerId: string | null = null, actor = IDS.customerB) =>
  rpc<{ reportId: string }>(
    actor,
    "qna_report",
    `${q(post.id)},${answerId ? q(answerId) : "null"},'합성 신고 사유 확인',${id()}`,
  );
beforeAll(async () => {
  db = await createBookingDb();
  await db.exec(migrationSql("20261027030000_reference_support.sql"));
  await db.exec(migrationSql("20261027040000_reference_support_guards.sql"));
  await db.exec(migrationSql("20261027120000_reference_questions.sql"));
}, 60000);
afterAll(async () => {
  await db?.close();
});
describe("Q&A authorization, free workflow and real aggregates", () => {
  it("keeps drafts and private recipient questions out of unrelated readers and admin ordinary routes", async () => {
    const draft = await save("초안", { publish: false });
    for (const actor of [null, IDS.customerB, IDS.tarotist, IDS.admin, IDS.ops])
      await expect(detail(draft, actor)).rejects.toThrow("QNA_NOT_FOUND");
    const p = await save("비공개 질문", { visibility: "private" });
    for (const actor of [null, IDS.customerB, IDS.unrelatedTarotist, IDS.admin, IDS.ops])
      await expect(detail(p, actor)).rejects.toThrow("QNA_NOT_FOUND");
    expect((await detail(p, IDS.tarotist)).question.title).toBe(p.title);
    expect((await detail(p, IDS.customerA)).question.isOwner).toBe(true);
    const publicList = await rpc<QuestionPage>(null, "qna_list");
    expect(publicList.items.some((x) => [draft.id, p.id].includes(x.id))).toBe(false);
    expect(
      (await rpc<QuestionPage>(IDS.customerA, "qna_list", "'','all','all','mine'")).items.map(
        (x) => x.id,
      ),
    ).toContain(draft.id);
    expect(
      (await rpc<QuestionPage>(IDS.tarotist, "qna_list", "'','all','all','inbox'")).items.map(
        (x) => x.id,
      ),
    ).toContain(p.id);
    await expect(rpc(null, "qna_list", "'','all','all','mine'")).rejects.toThrow();
  });
  it("deduplicates create retry and protects direct SQL inputs/private tables", async () => {
    const request = id();
    const post = await save("재시도", { request });
    expect((await save("재시도", { request })).id).toBe(post.id);
    await expect(save("다른 내용", { request })).rejects.toThrow("CONFLICT");
    await expect(save("중복 선택지", { kind: "choice", options: '["네","네"]' })).rejects.toThrow(
      "INVALID",
    );
    await expect(save("숫자 선택지", { kind: "choice", options: "[1,2]" })).rejects.toThrow(
      "INVALID",
    );
    await expect(save(" ")).rejects.toThrow("INVALID");
    for (const table of [
      "qna_questions",
      "qna_answers",
      "qna_reactions",
      "qna_reports",
      "qna_audit",
    ])
      await expect(asUser(db, IDS.admin, `SELECT * FROM private.${table}`)).rejects.toThrow(
        "permission denied",
      );
    await expect(rpc(IDS.ops, "qna_admin_reports")).rejects.toThrow();
  });
  it("allows current verified counselors only, blocks duplicate answers and freezes content after answer", async () => {
    let post = await save("객관식 응답", { kind: "choice", options: '["먼저 대화","기다리기"]' });
    for (const actor of [IDS.customerA, IDS.customerB, IDS.admin, IDS.ops])
      await expect(answer(post, actor, 0)).rejects.toThrow("COUNSELOR_REQUIRED");
    await expect(answer(post, IDS.tarotist, 9)).rejects.toThrow("INVALID");
    const request = id();
    const saved = await answer(post, IDS.tarotist, 0, request);
    expect((await answer(post, IDS.tarotist, 0, request)).answerId).toBe(saved.answerId);
    await expect(answer(post, IDS.tarotist, 1)).rejects.toThrow("ALREADY_ANSWERED");
    await answer(post, IDS.unrelatedTarotist, 1);
    const result = await detail(post, IDS.customerA);
    post = result.question;
    expect(result.choices.map((c) => c.count)).toEqual([1, 1]);
    expect(post.answerCount).toBe(2);
    expect(post.canEdit).toBe(false);
    await expect(
      save("응답 후 변경", { question: post, kind: "choice", options: '["다른 해석","기다리기"]' }),
    ).rejects.toThrow("LOCKED");
    expect(JSON.stringify(await detail(post))).not.toMatch(
      new RegExp(`${IDS.customerA}|${IDS.tarotist}|author_id|email|reporter_id`),
    );
  });
  it("enforces current counselor active state and selected recipient at answer time", async () => {
    const p = await save("수신인 확인", { visibility: "private" });
    await expect(answer(p, IDS.unrelatedTarotist)).rejects.toThrow("NOT_FOUND");
    await db.exec(`UPDATE public.tarotists SET is_active=false WHERE id='${IDS.tarotistId}'`);
    try {
      await expect(answer(p)).rejects.toThrow("COUNSELOR_REQUIRED");
      await expect(detail(p, IDS.tarotist)).rejects.toThrow("NOT_FOUND");
    } finally {
      await db.exec(`UPDATE public.tarotists SET is_active=true WHERE id='${IDS.tarotistId}'`);
    }
    await answer(p);
    expect((await detail(p, IDS.customerA)).question.answerCount).toBe(1);
  });
  it("rejects stale owner edits, closing/answer races and foreign status mutation", async () => {
    let p = await save("마감 CAS", { actor: IDS.customerB });
    const updated = await save("수정한 제목", { question: p, actor: IDS.customerB });
    await expect(save("오래된 제목", { question: p, actor: IDS.customerB })).rejects.toThrow(
      "CONFLICT",
    );
    p = updated;
    await expect(
      rpc(IDS.customerA, "qna_set_status", `${q(p.id)},'close',${p.revision},${id()}`),
    ).rejects.toThrow("FORBIDDEN");
    await rpc(IDS.customerB, "qna_set_status", `${q(p.id)},'close',${p.revision},${id()}`);
    await expect(answer(p)).rejects.toThrow("CLOSED");
    expect((await detail(p)).question.status).toBe("closed");
  });
  it("uses actual reaction rows, filtered URL-compatible list parameters and deterministic sorts", async () => {
    const p = await save("공감순 검사", {
      actor: IDS.customerB,
      kind: "choice",
      options: '["찬성","반대"]',
    });
    await rpc(IDS.customerA, "qna_react", `${q(p.id)},true`);
    await rpc(IDS.customerA, "qna_react", `${q(p.id)},true`);
    expect((await detail(p)).question.reactionCount).toBe(1);
    const list = await rpc<QuestionPage>(
      null,
      "qna_list",
      "'공감순','choice','public','all','popular',1",
    );
    expect(list.items.map((x) => x.id)).toEqual([p.id]);
    await rpc(IDS.customerA, "qna_react", `${q(p.id)},false`);
    expect((await detail(p)).question.reactionCount).toBe(0);
  });
  it("records reasons for private inspection and hides/restores reported answers with revision conflict protection", async () => {
    const p = await save("비공개 신고", { actor: IDS.customerB, visibility: "private" });
    const a = await answer(p);
    const r = await report(p, a.answerId, IDS.customerB);
    await expect(rpc(IDS.admin, "qna_admin_inspect", `${q(p.id)},'짧음'`)).rejects.toThrow(
      "INVALID",
    );
    await expect(
      rpc(IDS.ops, "qna_admin_inspect", `${q(p.id)},'합성 검토 사유'`),
    ).rejects.toThrow();
    const reports = await rpc<QuestionReports>(IDS.admin, "qna_admin_reports");
    expect(JSON.stringify(reports)).not.toContain(p.body);
    expect(JSON.stringify(reports)).not.toContain(IDS.customerB);
    const inspected = await rpc<QuestionDetail>(
      IDS.admin,
      "qna_admin_inspect",
      `${q(p.id)},'합성 검토 사유'`,
    );
    expect(inspected.question.body).toBe(p.body);
    expect(inspected.reportedItems).toEqual([{ id: r.reportId, text: "\n합성 상담사 답변" }]);
    const rev = inspected.question.revision;
    const args = `${q(r.reportId)},true,'합성 개인정보 숨김',${rev},${id()}`;
    await rpc(IDS.admin, "qna_moderate", args);
    await rpc(IDS.admin, "qna_moderate", args);
    expect((await detail(p, IDS.customerB)).question.answerCount).toBe(0);
    await expect(
      rpc(IDS.admin, "qna_moderate", `${q(r.reportId)},false,'오래된 복원 요청',${rev},${id()}`),
    ).rejects.toThrow("CONFLICT");
    await rpc(
      IDS.admin,
      "qna_moderate",
      `${q(r.reportId)},false,'검토 후 복원 처리',${rev + 1},${id()}`,
    );
    expect((await detail(p, IDS.customerB)).question.answerCount).toBe(1);
    expect(
      (await db.query(`SELECT count(*)::int n FROM private.qna_audit WHERE question_id=${q(p.id)}`))
        .rows[0],
    ).toMatchObject({ n: 3 });
  });
  it("removes deleted question and answers from every public and recipient entry without destroying records", async () => {
    let p = await save("삭제 보존", { actor: IDS.customerB });
    await answer(p);
    p = (await detail(p, IDS.customerB)).question;
    await rpc(IDS.customerB, "qna_set_status", `${q(p.id)},'delete',${p.revision},${id()}`);
    for (const actor of [null, IDS.customerB, IDS.tarotist])
      await expect(detail(p, actor)).rejects.toThrow("NOT_FOUND");
    expect((await rpc<QuestionPage>(null, "qna_list", "'삭제 보존'")).total).toBe(0);
    expect(
      (
        await db.query(
          `SELECT count(*)::int n FROM private.qna_answers WHERE question_id=${q(p.id)}`,
        )
      ).rows[0],
    ).toMatchObject({ n: 1 });
  });
  it("keeps a database unique guard in addition to the answer RPC duplicate check", async () => {
    const p = await save("참여 제약", { actor: IDS.customerB });
    await answer(p);
    await expect(
      db.exec(
        `INSERT INTO private.qna_answers(question_id,author_id,counselor_id,body) VALUES(${q(p.id)},'${IDS.tarotist}','${IDS.tarotistId}','중복')`,
      ),
    ).rejects.toThrow(/unique constraint/);
    expect((await detail(p)).question.answerCount).toBe(1);
  });
  it("denies guest writes, self answers and a service-role shortcut", async () => {
    const p = await save("상담사 자신의 질문", { actor: IDS.tarotist });
    await expect(answer(p, IDS.tarotist)).rejects.toThrow("FORBIDDEN");
    await expect(rpc(null, "qna_answer", `${q(p.id)},null,'답변',${id()}`)).rejects.toThrow(
      /permission denied/,
    );
    const privileges = await db.query(
      `SELECT has_function_privilege('service_role','public.qna_answer(uuid,integer,text,uuid)','EXECUTE') allowed`,
    );
    expect(privileges.rows[0]).toMatchObject({ allowed: false });
  });
});
