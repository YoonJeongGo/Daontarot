// In-memory synthetic database only. Real Auth, races and natural expiry are separate root runs.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";
let db: PGlite;
let protectedFunctions: unknown[];
let guardFunctions: unknown[];
let listAttributes: unknown[];
const listAttributeQuery =
  "SELECT oid::text,proowner::text,prosecdef,proconfig,proacl::text FROM pg_proc WHERE oid='public.qwr_list(text,text,text,text,integer)'::regprocedure";
const functionAttributes = `SELECT p.oid::text,p.proname,p.proowner::text,p.prosecdef,p.proconfig,p.proacl::text FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE (n.nspname,p.proname) IN(('private','qwf_json'),('private','qwf_close'),('public','qwf_dashboard'),('public','qwf_admin_dashboard'),('public','qwf_action')) ORDER BY p.oid`;
const guardAttributes = `SELECT p.oid::text,p.proname,p.proowner::text,p.prosecdef,p.proconfig,p.proacl::text FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE (n.nspname,p.proname) IN(('public','qwf_action'),('public','qwr_action'),('public','qwr_edit'),('private','qwr_expire')) ORDER BY p.oid`;
const A = IDS.customerA,
  B = IDS.customerB,
  C = IDS.tarotist,
  D = IDS.unrelatedTarotist,
  admin = IDS.admin;
const esc = (v: string | null) => (v === null ? "NULL" : "'" + v.replaceAll("'", "''") + "'");
type Item = {
  id: string;
  revision: number;
  status: string;
  title: string;
  body: string;
  visibility: string;
  targetCount: number;
  participantCount: number;
  answerCount: number;
  choiceCounts: number[];
  ticketState?: string;
  hidden: boolean;
  answers: { body: string; counselor: { id: string } | null }[];
};
type Result = { item: Item; replayed: boolean };
async function rpc<T>(actor: string | null, expr: string): Promise<T> {
  return ((await asUser(db, actor, `SELECT ${expr} result`)).rows[0] as { result: T }).result;
}
const policy = (count = 2, minutes = 60) =>
  rpc<{ id: string }>(
    admin,
    `public.qwr_admin_policy('모집 시험',${minutes},${count},'${randomUUID()}')`,
  );
const issue = (p: string, owner = A) =>
  rpc<{ id: string }>(admin, `public.qwf_admin_issue('${owner}','${p}','${randomUUID()}')`);
const create = (ticket: string, request = randomUUID(), kind = "choice", actor = A) =>
  rpc<Result>(
    actor,
    `public.qwr_create('${ticket}','공개 모집','함께 답해주세요','${kind}',${kind === "choice" ? "ARRAY['하나','둘']" : "ARRAY[]::text[]"},'${request}')`,
  );
const get = (id: string, actor: string | null = A) => rpc<Result>(actor, `public.qwr_get('${id}')`);
const act = (
  item: Item,
  action: string,
  actor = C,
  request = randomUUID(),
  choice: number | null = 0,
  reason = "",
  profile = actor === D ? IDS.otherTarotistId : IDS.tarotistId,
) =>
  rpc<Result>(
    actor,
    `public.qwr_action('${item.id}','${action}',${item.revision},'${profile}','답변입니다',${choice ?? "NULL"},${esc(reason)},'${request}')`,
  );
const list = (
  actor: string | null = null,
  scope = "public",
  kind = "all",
  status = "all",
  sort = "recent",
  page = 1,
) =>
  rpc<{ items: Item[]; total: number; page: number }>(
    actor,
    `public.qwr_list('${scope}','${kind}','${status}','${sort}',${page})`,
  );
async function fresh(kind = "choice") {
  const p = await policy(),
    t = await issue(p.id);
  return { p, t, item: (await create(t.id, randomUUID(), kind)).item };
}
beforeAll(async () => {
  db = await createBookingDb();
  await db.exec(migrationSql("20261027030000_reference_support.sql"));
  await db.exec(migrationSql("20261029080000_reference_question_workflows.sql"));
  protectedFunctions = (await db.query(functionAttributes)).rows;
  await db.exec(migrationSql("20261029120000_reference_question_recruitment.sql"));
  guardFunctions = (await db.query(guardAttributes)).rows;
  await db.exec(migrationSql("20261029150000_question_recruitment_legacy_guard.sql"));
  listAttributes = (await db.query(listAttributeQuery)).rows;
  await db.exec(migrationSql("20261030010000_question_authorized_list.sql"));
}, 60000);
beforeEach(async () => {
  await db.exec(
    "TRUNCATE private.question_workflow_events,private.question_workflow_members,private.question_workflow_answers,private.question_workflows,private.question_workflow_tickets,private.question_workflow_policies,private.question_workflow_participants,private.support_requests RESTART IDENTITY CASCADE",
  );
  await db.exec(
    `UPDATE private.question_workflow_settings SET allow_test=true;INSERT INTO private.question_workflow_participants(user_id,alias,kind)VALUES('${A}','고객 A','customer'),('${B}','고객 B','customer'),('${C}','상담사 A','counselor'),('${D}','상담사 B','counselor');UPDATE public.tarotists SET user_id=CASE WHEN id='${IDS.tarotistId}' THEN '${C}'::uuid ELSE '${D}'::uuid END,is_active=true;`,
  );
});
afterAll(async () => {
  await db?.close();
});
describe("public recruitment reuses private questions and entitlement engine", () => {
  it("keeps the all-list serializer and existing ACL/owner/search-path identity", async () => {
    expect((await db.query(listAttributeQuery)).rows).toEqual(listAttributes);
  });
  it("mixes public and only caller-authorized private rows without private placeholders/count leaks", async () => {
    const published = await fresh();
    const p = await rpc<{ id: string }>(
      admin,
      `public.qwf_admin_policy('지정 시험',60,'${randomUUID()}')`,
    );
    const ownTicket = await issue(p.id),
      otherTicket = await issue(p.id, B);
    const own = await rpc<Result>(
      A,
      `public.qwf_create('${ownTicket.id}','${IDS.tarotistId}','내 비공개 제목','내 비공개 본문','text',ARRAY[]::text[],'${randomUUID()}')`,
    );
    const other = await rpc<Result>(
      B,
      `public.qwf_create('${otherTicket.id}','${IDS.otherTarotistId}','타인 비공개 제목','타인 비공개 본문','text',ARRAY[]::text[],'${randomUUID()}')`,
    );
    for (const actor of [null, admin]) {
      const result = await list(actor, "all");
      expect(result.total).toBe(1);
      expect(result.items.map((r) => r.id)).toEqual([published.item.id]);
      expect(JSON.stringify(result)).not.toMatch(/비공개|ticketId|ownerId|counselorUserId/);
    }
    for (const actor of [A, C]) {
      const result = await list(actor, "all");
      expect(result.total).toBe(2);
      expect(new Set(result.items.map((r) => r.id))).toEqual(
        new Set([published.item.id, own.item.id]),
      );
      expect(JSON.stringify(result)).not.toContain(other.item.id);
      expect(JSON.stringify(result)).not.toContain("타인 비공개");
    }
    expect((await list(B, "all", "text")).items.map((r) => r.id)).toEqual([other.item.id]);
    await expect(get(own.item.id, B)).rejects.toThrow(/QWF_NOT_FOUND/);
    await db.exec(
      `UPDATE private.question_workflow_participants SET active=false WHERE user_id='${A}'`,
    );
    expect((await list(A, "all")).items.map((r) => r.id)).toEqual([published.item.id]);
    await expect(list(A, "mine")).rejects.toThrow(/QWF_FORBIDDEN/);
  });
  it("preserves all five adapted functions' identities, owners, definer flags, search paths and ACLs", async () => {
    expect(protectedFunctions).toHaveLength(5);
    expect((await db.query(functionAttributes)).rows).toEqual(protectedFunctions);
    expect(guardFunctions).toHaveLength(4);
    expect((await db.query(guardAttributes)).rows).toEqual(guardFunctions);
  });
  it("does not accept a late answer merely because its transaction began before the deadline", async () => {
    const { item } = await fresh();
    const joined = (await act(item, "join")).item;
    await db.query(
      "UPDATE private.question_workflows SET deadline_at=clock_timestamp()+interval '70 milliseconds' WHERE id=$1",
      [item.id],
    );
    await db.exec(
      `BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub','${C}',true); SELECT pg_sleep(0.1)`,
    );
    try {
      const r = await db.query<{ result: Result }>(
        `SELECT public.qwr_action('${item.id}','answer',${joined.revision},NULL,'늦은 답변',0,'','${randomUUID()}') result`,
      );
      expect(r.rows[0].result.item).toMatchObject({ status: "closed", answerCount: 0 });
      await db.exec("COMMIT");
    } catch (error) {
      await db.exec("ROLLBACK");
      throw error;
    }
    expect((await get(item.id)).item.ticketState).toBe("available");
  });
  it("rejects every legacy action on a public row despite nullable counselor ownership", async () => {
    const { item } = await fresh();
    for (const actor of [A, B, C, D, admin])
      for (const action of ["close", "accept", "answer"]) {
        await expect(
          rpc(
            actor,
            `public.qwf_action('${item.id}','${action}',${item.revision},'우회 시도',NULL,'관리자 사유 확인','${randomUUID()}')`,
          ),
        ).rejects.toThrow(/QWF_NOT_FOUND/);
      }
    expect((await get(item.id)).item).toMatchObject({
      status: "requested",
      ticketState: "held",
      participantCount: 0,
      answerCount: 0,
    });
    expect(
      (
        await db.query("SELECT kind FROM private.question_workflow_events WHERE question_id=$1", [
          item.id,
        ])
      ).rows,
    ).toEqual([{ kind: "hold" }]);
  });
  it("rejects a third eligible counselor after two reserved places without growing participation", async () => {
    const { item } = await fresh();
    const first = await act(item, "join");
    const full = await act(first.item, "join", D);
    const third = "20000000-0000-4000-8000-000000000003";
    await db.exec(
      `UPDATE private.question_workflow_participants SET kind='counselor' WHERE user_id='${B}'; INSERT INTO public.tarotists(id,user_id,slug,name,title,specialty,price_30min) VALUES('${third}','${B}','fixture-third','세 번째 합성 상담사','시험','시험',30000)`,
    );
    await expect(act(full.item, "join", B, randomUUID(), null, "", third)).rejects.toThrow(
      /QWF_FULL/,
    );
    expect((await get(item.id)).item.participantCount).toBe(2);
    await db.query("DELETE FROM public.tarotists WHERE id=$1", [third]);
  });
  it("collects two distinct counselors, consumes once on first answer, counts votes and auto closes at target", async () => {
    const { t, item } = await fresh();
    expect(item.ticketState).toBe("held");
    const one = await act(item, "join");
    const two = await act(one.item, "join", D);
    const answer1 = await act(two.item, "answer");
    expect(answer1.item).toMatchObject({ answerCount: 1, participantCount: 2, status: "accepted" });
    expect((await get(item.id)).item.ticketState).toBe("consumed");
    const answer2 = await act(answer1.item, "answer", D, randomUUID(), 1);
    expect(answer2.item).toMatchObject({
      answerCount: 2,
      participantCount: 2,
      status: "closed",
      choiceCounts: [1, 1],
    });
    expect((await get(item.id, null)).item.answers.map((x) => x.counselor?.id)).toEqual([
      IDS.tarotistId,
      IDS.otherTarotistId,
    ]);
    expect(
      (
        await db.query(
          "SELECT kind FROM private.question_workflow_events WHERE ticket_id=$1 AND kind IN('hold','consume','restore','close') ORDER BY id",
          [t.id],
        )
      ).rows,
    ).toEqual([{ kind: "hold" }, { kind: "consume" }, { kind: "close" }]);
  });
  it("restores zero answers once but retains consumption after partial-answer expiry and customer cancellation", async () => {
    const empty = await fresh();
    await act(empty.item, "close", A);
    expect((await get(empty.item.id)).item.ticketState).toBe("available");
    const partial = await fresh();
    const joined = await act(partial.item, "join");
    await act(joined.item, "answer");
    // Boundary injection exists only in PGlite; actual integration uses server natural time.
    await db.query(
      "UPDATE private.question_workflows SET deadline_at=now()-interval '1 second' WHERE id=$1",
      [partial.item.id],
    );
    await rpc(A, "public.qwr_refresh(NULL)");
    expect((await get(partial.item.id)).item).toMatchObject({
      status: "closed",
      ticketState: "consumed",
      answerCount: 1,
    });
    await rpc(A, "public.qwr_refresh(NULL)");
    expect(
      (
        await db.query(
          "SELECT * FROM private.question_workflow_events WHERE question_id=$1 AND kind='restore'",
          [partial.item.id],
        )
      ).rows,
    ).toHaveLength(0);
    const cancelled = await fresh("text");
    const accepted = await act(cancelled.item, "join");
    const answered = await act(accepted.item, "answer", C, randomUUID(), null);
    await act(answered.item, "close", A);
    expect((await get(cancelled.item.id)).item.ticketState).toBe("consumed");
  });
  it("requires actual current eligible counselor assignment; rejects self-answer, unjoined answer and duplicate participation", async () => {
    const { item } = await fresh();
    await expect(act(item, "join", A)).rejects.toThrow(/QWF_FORBIDDEN/);
    await expect(act(item, "answer", C)).rejects.toThrow(/QWF_FORBIDDEN/);
    const joined = await act(item, "join");
    await expect(act(joined.item, "join")).rejects.toThrow(/QWF_ALREADY_JOINED/);
    await db.query("UPDATE public.tarotists SET user_id=$1 WHERE id=$2", [D, IDS.tarotistId]);
    await expect(act(joined.item, "answer", C)).rejects.toThrow(/QWF_FORBIDDEN/);
    await expect(act(joined.item, "answer", D)).rejects.toThrow(/QWF_FORBIDDEN/);
  });
  it("serializes stale joins/answers/close and keeps original request idempotency without duplicate ledger entries", async () => {
    const { t, item } = await fresh();
    const req = randomUUID();
    const joined = await act(item, "join", C, req);
    expect((await act(item, "join", C, req)).replayed).toBe(true);
    await expect(act(item, "join", D)).rejects.toThrow(/QWF_STALE/);
    const other = await act(joined.item, "join", D);
    const answerId = randomUUID();
    const answered = await act(other.item, "answer", C, answerId);
    expect((await act(other.item, "answer", C, answerId)).replayed).toBe(true);
    await expect(act(other.item, "answer", C, answerId, 1)).rejects.toThrow(
      /SUPPORT_REQUEST_CONFLICT/,
    );
    await expect(act(answered.item, "answer", C)).rejects.toThrow(/QWF_ALREADY_ANSWERED/);
    await act(answered.item, "close", A);
    await expect(act(answered.item, "answer", D)).rejects.toThrow(/QWF_STALE/);
    expect(
      (
        await db.query(
          "SELECT * FROM private.question_workflow_events WHERE ticket_id=$1 AND kind='consume'",
          [t.id],
        )
      ).rows,
    ).toHaveLength(1);
  });
  it("locks original content after joining, forbids scope/policy mutation and preserves reasoned admin access", async () => {
    const { item } = await fresh();
    const edited = await rpc<Result>(
      A,
      `public.qwr_edit('${item.id}','새 제목','새 본문',ARRAY['A','B'],${item.revision},'${randomUUID()}')`,
    );
    expect(edited.item.title).toBe("새 제목");
    const joined = await act(edited.item, "join");
    await expect(
      rpc(
        A,
        `public.qwr_edit('${item.id}','변경','변경',ARRAY['X','Y'],${joined.item.revision},'${randomUUID()}')`,
      ),
    ).rejects.toThrow(/QWF_EDIT_LOCKED/);
    await expect(
      db.query(
        "UPDATE private.question_workflows SET visibility='private',counselor_id=$1,counselor_user_id=$2 WHERE id=$3",
        [IDS.tarotistId, C, item.id],
      ),
    ).rejects.toThrow(/QWF_POLICY_SCOPE|QWF_IMMUTABLE/);
    const metadata = await rpc(admin, "public.qwr_admin_list(1)");
    expect(JSON.stringify(metadata)).not.toContain("새 본문");
    expect(JSON.stringify(metadata)).not.toContain("새 제목");
    await expect(act(joined.item, "hide", admin)).rejects.toThrow(/QWF_REASON_REQUIRED/);
    await act(joined.item, "hide", admin, randomUUID(), null, "개인정보 신고 확인");
    expect((await list()).total).toBe(0);
    await expect(get(item.id, null)).rejects.toThrow(/QWF_NOT_FOUND/);
    await expect(get(item.id, B)).rejects.toThrow(/QWF_NOT_FOUND/);
    expect((await get(item.id, C)).item.body).toBe("새 본문");
    const inspected = await rpc<Result>(
      admin,
      `public.qwf_admin_inspect('${item.id}','신고 내용 확인','${randomUUID()}')`,
    );
    expect(inspected.item.hidden).toBe(true);
    expect(
      (
        await db.query(
          "SELECT * FROM private.question_workflow_events WHERE question_id=$1 AND kind='inspect'",
          [item.id],
        )
      ).rows,
    ).toHaveLength(1);
  });
  it("preserves original private endpoints and prevents public-policy tickets entering private workflows", async () => {
    const p = await rpc<{ id: string }>(
        admin,
        `public.qwf_admin_policy('기존 비공개',60,'${randomUUID()}')`,
      ),
      t = await issue(p.id);
    const r = await rpc<Result>(
      A,
      `public.qwf_create('${t.id}','${IDS.tarotistId}','비밀 제목','노출 금지','text',ARRAY[]::text[],'${randomUUID()}')`,
    );
    expect((await list()).total).toBe(0);
    await expect(get(r.item.id, B)).rejects.toThrow(/QWF_NOT_FOUND/);
    expect((await list(A, "mine")).items[0].body).toBe("노출 금지");
    const publicTicket = await issue((await policy()).id);
    await expect(
      rpc(
        A,
        `public.qwf_create('${publicTicket.id}','${IDS.tarotistId}','잘못된 범위','내용','text',ARRAY[]::text[],'${randomUUID()}')`,
      ),
    ).rejects.toThrow(/QWF_POLICY_SCOPE/);
    await expect(create(t.id)).rejects.toThrow(/QWF_TICKET_UNAVAILABLE/);
    await db.exec(
      `UPDATE private.question_workflow_participants SET active=false WHERE user_id='${A}'`,
    );
    await expect(get(r.item.id, A)).rejects.toThrow(/QWF_FORBIDDEN/);
  });
  it("enforces public pagination, kind/status filters and stable ordering without private count leaks", async () => {
    const p = await policy(),
      t = await issue(p.id);
    for (let i = 0; i < 21; i++) {
      const r = await create(t.id, randomUUID(), i % 2 ? "choice" : "text");
      await act(r.item, "close", A);
    }
    const first = await list(),
      last = await list(null, "public", "all", "closed", "recent", 999);
    expect(first).toMatchObject({ total: 21, page: 1 });
    expect(first.items).toHaveLength(20);
    expect(last).toMatchObject({ total: 21, page: 2 });
    expect(last.items).toHaveLength(1);
    expect(new Set([...first.items, ...last.items].map((x) => x.id)).size).toBe(21);
    expect((await list(null, "public", "choice")).total).toBe(10);
    expect((await list(B, "mine")).total).toBe(0);
    expect((await list(C, "participating")).total).toBe(0);
    expect((await list(null, "public", "all", "open", "deadline", 20)).page).toBe(1);
    await expect(list(null, "mine")).rejects.toThrow(/SUPPORT_AUTH_REQUIRED/);
  });
  it("keeps disabled/allowlist/role gates and raw-table ACLs, validates policy/choices, masks reassigned public profiles", async () => {
    await expect(policy(1)).rejects.toThrow(/QWF_INVALID/);
    const { item } = await fresh();
    const joined = await act(item, "join");
    const answered = await act(joined.item, "answer");
    await db.query("UPDATE public.tarotists SET is_active=false WHERE id=$1", [IDS.tarotistId]);
    expect((await get(item.id, null)).item.answers[0].counselor).toBe(null);
    await expect(rpc(IDS.ops, "public.qwr_admin_list(1)")).rejects.toThrow(/SUPPORT_FORBIDDEN/);
    await expect(asUser(db, C, "SELECT * FROM private.question_workflow_members")).rejects.toThrow(
      /permission denied/,
    );
    await db.exec("UPDATE private.question_workflow_settings SET allow_test=false");
    expect((await list()).total).toBe(0);
    await expect(act(answered.item, "close", A)).rejects.toThrow(/QWF_DISABLED/);
  });
});
