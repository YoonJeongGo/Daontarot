// PGlite uses synthetic auth substitutes; actual services and Auth are verified separately by root.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";
let db: PGlite;
const esc = (v: string | null) => (v === null ? "NULL" : "'" + v.replaceAll("'", "''") + "'");
type Item = {
  id: string;
  status: string;
  revision: number;
  title: string;
  body: string;
  closedReason: string | null;
  answer: { body: string; choice: number | null } | null;
  events: { kind: string }[];
};
type Result = { actorId: string; item: Item; replayed: boolean };
async function rpc<T>(actor: string | null, expr: string): Promise<T> {
  return ((await asUser(db, actor, `SELECT ${expr} result`)).rows[0] as { result: T }).result;
}
const admin = IDS.admin,
  A = IDS.customerA,
  C = IDS.tarotist;
const policy = (minutes = 60, actor = admin, request = randomUUID()) =>
  rpc<{ id: string }>(
    actor,
    `public.qwf_admin_policy('명시 시험 정책',${minutes},${esc(request)})`,
  );
const issue = (policyId: string, owner = A, request = randomUUID()) =>
  rpc<{ id: string }>(
    admin,
    `public.qwf_admin_issue(${esc(owner)},${esc(policyId)},${esc(request)})`,
  );
const create = (
  ticket: string,
  actor = A,
  request = randomUUID(),
  kind = "text",
  options = "ARRAY[]::text[]",
) =>
  rpc<Result>(
    actor,
    `public.qwf_create(${esc(ticket)},'${IDS.tarotistId}','비공개 제목','개인 고민 본문',${esc(kind)},${options},${esc(request)})`,
  );
const act = (
  item: Item,
  action: string,
  actor = C,
  request = randomUUID(),
  body = "상담 답변",
  choice: number | null = null,
  reason = "",
) =>
  rpc<Result>(
    actor,
    `public.qwf_action('${item.id}',${esc(action)},${item.revision},${esc(body)},${choice ?? "NULL"},${esc(reason)},${esc(request)})`,
  );
const list = (actor = A, page = 1) =>
  rpc<{
    actorId: string;
    enabled: boolean;
    items: Item[];
    tickets: { id: string; state: string }[];
    page: number;
    total: number;
  }>(actor, `public.qwf_dashboard(${page})`);
async function fresh() {
  const p = await policy();
  const t = await issue(p.id);
  return { p, t, result: await create(t.id) };
}
beforeAll(async () => {
  db = await createBookingDb();
  await db.exec(migrationSql("20261027030000_reference_support.sql"));
  await db.exec(migrationSql("20261029080000_reference_question_workflows.sql"));
}, 60000);
beforeEach(async () => {
  // Destructive fixture cleanup is confined to this in-memory substitute, never a service database.
  await db.exec(
    "TRUNCATE private.question_workflow_events,private.question_workflow_answers,private.question_workflows,private.question_workflow_tickets,private.question_workflow_policies,private.question_workflow_participants,private.support_requests RESTART IDENTITY CASCADE",
  );
  await db.exec(
    `UPDATE private.question_workflow_settings SET allow_test=true; INSERT INTO private.question_workflow_participants(user_id,alias,kind)VALUES('${A}','시험 고객 A','customer'),('${IDS.customerB}','시험 고객 B','customer'),('${C}','시험 상담사 A','counselor'),('${IDS.unrelatedTarotist}','시험 상담사 B','counselor'); UPDATE public.tarotists SET user_id='${C}',is_active=true WHERE id='${IDS.tarotistId}';`,
  );
});
afterAll(async () => {
  await db?.close();
});
describe("designated private questions and synthetic entitlement ledger", () => {
  it("holds one ticket, accepts, answers once, and closes without restoring a consumed ticket", async () => {
    const { t, result } = await fresh();
    expect(result.item.status).toBe("requested");
    expect((await list()).tickets[0].state).toBe("held");
    const accepted = await act(result.item, "accept");
    const answered = await act(accepted.item, "answer");
    expect(answered.item.answer?.body).toBe("상담 답변");
    const closed = await act(answered.item, "close", A);
    expect(closed.item).toMatchObject({ status: "closed", closedReason: "customer" });
    expect((await list()).tickets).toEqual([
      expect.objectContaining({ id: t.id, state: "consumed" }),
    ]);
    expect(closed.item.events.map((e) => e.kind)).toEqual(["hold", "accept", "consume", "close"]);
    await expect(create(t.id)).rejects.toThrow(/QWF_TICKET_UNAVAILABLE/);
  });
  it("restores an unanswered entitlement once and reuses the same ticket for a new request", async () => {
    const { t, result } = await fresh(),
      request = randomUUID();
    const closed = await act(result.item, "close", A, request);
    expect((await act(result.item, "close", A, request)).replayed).toBe(true);
    expect(closed.item.events.map((e) => e.kind)).toEqual(["hold", "restore", "close"]);
    const again = await create(t.id);
    expect(again.item.id).not.toBe(closed.item.id);
    expect((await list()).total).toBe(2);
    await expect(act(result.item, "close", A)).rejects.toThrow(/QWF_STALE/);
  });
  it("reconciles due unanswered questions on authenticated POST refresh, never consumes late answers", async () => {
    const { t, result } = await fresh();
    const accepted = await act(result.item, "accept");
    await db.query(
      "UPDATE private.question_workflows SET deadline_at=now()-interval '1 second' WHERE id=$1",
      [result.item.id],
    );
    const late = await act(accepted.item, "answer");
    expect(late.item).toMatchObject({ status: "closed", closedReason: "expired", answer: null });
    expect((await list()).tickets[0]).toMatchObject({ id: t.id, state: "available" });
    const second = await create(t.id);
    await db.query(
      "UPDATE private.question_workflows SET deadline_at=now()-interval '1 second' WHERE id=$1",
      [second.item.id],
    );
    expect((await list(C)).items.every((i) => i.status === "closed")).toBe(true);
    await list();
    expect(
      (await db.query("SELECT * FROM private.question_workflow_events WHERE kind='restore'")).rows,
    ).toHaveLength(2);
  });
  it("keeps current data on identical retries and rejects changed payload or duplicate new answer", async () => {
    const p = await policy(),
      t = await issue(p.id),
      request = randomUUID(),
      first = await create(t.id, A, request);
    const accepted = await act(first.item, "accept"),
      answerId = randomUUID(),
      answered = await act(accepted.item, "answer", C, answerId);
    expect((await create(t.id, A, request)).item.status).toBe("answered");
    expect((await act(accepted.item, "answer", C, answerId)).replayed).toBe(true);
    await expect(act(accepted.item, "answer", C, answerId, "변조")).rejects.toThrow(
      /SUPPORT_REQUEST_CONFLICT/,
    );
    await expect(act(answered.item, "answer")).rejects.toThrow(/QWF_STATE/);
    expect((await db.query("SELECT * FROM private.question_workflow_answers")).rows).toHaveLength(
      1,
    );
    expect(
      (await db.query("SELECT * FROM private.question_workflow_events WHERE kind='consume'")).rows,
    ).toHaveLength(1);
  });
  it("rejects wrong customers, counselors, ops, anonymous and direct private access", async () => {
    const { t, result } = await fresh();
    expect((await list(IDS.customerB)).items).toHaveLength(0);
    expect((await list(IDS.unrelatedTarotist)).items).toHaveLength(0);
    await expect(create(t.id, IDS.customerB)).rejects.toThrow(/QWF_TICKET_UNAVAILABLE/);
    for (const actor of [IDS.customerB, IDS.unrelatedTarotist, IDS.ops, admin])
      await expect(act(result.item, "answer", actor)).rejects.toThrow(
        /QWF_NOT_FOUND|QWF_FORBIDDEN/,
      );
    await expect(list(null as unknown as string)).rejects.toThrow(/permission denied/);
    await expect(asUser(db, A, "SELECT * FROM private.question_workflows")).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      asUser(db, A, `SELECT private.qwf_json('${result.item.id}',true)`),
    ).rejects.toThrow(/permission denied/);
  });
  it("requires administrator reasons, excludes private bodies from metadata, and audits authorized inspection", async () => {
    const { result } = await fresh();
    const meta = await rpc<Record<string, unknown>>(admin, "public.qwf_admin_dashboard(1)");
    expect(JSON.stringify(meta)).not.toContain("개인 고민");
    expect(JSON.stringify(meta)).not.toContain("비공개 제목");
    const expr = `public.qwf_admin_inspect('${result.item.id}','지원 요청 확인','${randomUUID()}')`;
    const inspected = await rpc<Result>(admin, expr);
    expect(inspected.item.body).toBe("개인 고민 본문");
    await rpc(admin, expr);
    expect(
      (await db.query("SELECT * FROM private.question_workflow_events WHERE kind='inspect'")).rows,
    ).toHaveLength(1);
    await expect(
      rpc(admin, `public.qwf_admin_inspect('${result.item.id}','짧음','${randomUUID()}')`),
    ).rejects.toThrow(/QWF_REASON_REQUIRED/);
    for (const actor of [A, C, IDS.ops])
      await expect(rpc(actor, expr)).rejects.toThrow(/SUPPORT_FORBIDDEN/);
    await expect(act(result.item, "close", admin)).rejects.toThrow(/QWF_REASON_REQUIRED/);
    const closed = await act(
      result.item,
      "close",
      admin,
      randomUUID(),
      "무시",
      null,
      "고객 요청으로 마감",
    );
    expect(closed).not.toHaveProperty("item");
    expect((await list()).tickets[0].state).toBe("available");
  });
  it("rejects stale answer/close competitors and keeps exactly one consumption or restoration", async () => {
    const { result } = await fresh(),
      accepted = await act(result.item, "accept");
    await act(accepted.item, "close", A);
    await expect(act(accepted.item, "answer")).rejects.toThrow(/QWF_STALE/);
    expect(
      (
        await db.query(
          "SELECT kind FROM private.question_workflow_events WHERE kind IN('restore','consume')",
        )
      ).rows,
    ).toEqual([{ kind: "restore" }]);
  });
  it("validates choice answers and preserves historical reader rights after counselor reassignment", async () => {
    const p = await policy(),
      t = await issue(p.id),
      r = await create(t.id, A, randomUUID(), "choice", "ARRAY['첫 선택','둘째 선택']");
    const accepted = await act(r.item, "accept");
    await expect(act(accepted.item, "answer", C, randomUUID(), "답변", 2)).rejects.toThrow(
      /QWF_INVALID/,
    );
    await db.query("UPDATE public.tarotists SET user_id=$1 WHERE id=$2", [
      IDS.unrelatedTarotist,
      IDS.tarotistId,
    ]);
    expect((await list(C)).items[0].body).toBe("개인 고민 본문");
    expect((await list(IDS.unrelatedTarotist)).items).toHaveLength(0);
    await expect(act(accepted.item, "answer")).rejects.toThrow(/QWF_FORBIDDEN/);
    await expect(act(accepted.item, "answer", IDS.unrelatedTarotist)).rejects.toThrow(
      /QWF_NOT_FOUND/,
    );
    await act(accepted.item, "close", A);
    expect((await list()).tickets[0].state).toBe("available");
  });
  it("keeps write enablement and synthetic allowlist explicit, denies invalid policies and limits client-controlled values", async () => {
    await expect(policy(0)).rejects.toThrow(/QWF_INVALID/);
    await expect(policy(60, A)).rejects.toThrow(/SUPPORT_FORBIDDEN/);
    const { result } = await fresh();
    await db.exec("UPDATE private.question_workflow_settings SET allow_test=false");
    expect((await list()).enabled).toBe(false);
    await expect(act(result.item, "accept")).rejects.toThrow(/QWF_DISABLED/);
    await expect(policy()).rejects.toThrow(/QWF_DISABLED/);
    await db.exec(
      `UPDATE private.question_workflow_participants SET active=false WHERE user_id='${A}'`,
    );
    await expect(list()).rejects.toThrow(/QWF_FORBIDDEN/);
  });
  it("pages full histories and clamps empty last pages without revealing others", async () => {
    const p = await policy(),
      t = await issue(p.id);
    for (let i = 0; i < 21; i++) {
      const r = await create(t.id);
      await act(r.item, "close", A);
    }
    const first = await list(),
      last = await list(A, 999);
    expect(first).toMatchObject({ total: 21, page: 1 });
    expect(first.items).toHaveLength(20);
    expect(last).toMatchObject({ total: 21, page: 2 });
    expect(last.items).toHaveLength(1);
    expect(await list(IDS.customerB, 999)).toMatchObject({ total: 0, page: 1, items: [] });
  });
});
