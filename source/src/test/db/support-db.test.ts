// Partial PostgreSQL fixture: exercises real migration SQL, NOT real Supabase Auth.
import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { createBookingDb, asUser, IDS, migrationSql } from "./booking-db";
import type { PGlite } from "@electric-sql/pglite";
let db: PGlite;
const q = (s: string) => `'${s.replaceAll("'", "''")}'`;
async function rpc<T = Record<string, unknown>>(user: string | null, name: string, args = "") {
  const r = await asUser(db, user, `SELECT public.${name}(${args}) AS value`);
  return (r.rows[0] as { value: T }).value;
}
const create = (user: string, request = randomUUID(), subject = "합성 문의") =>
  rpc<{ ticketId: string }>(
    user,
    "support_create_ticket",
    `'account',${q(subject)},'비공개 합성 본문',${q(request)}`,
  );
const save = (
  id: string | null,
  revision: number,
  kind = "policy",
  version = "1",
  body = "합성 정책 검증 문서",
) =>
  rpc<{ documentId: string; revision: number }>(
    IDS.admin,
    "support_save_document",
    `${id ? q(id) : "NULL"},${q(kind)},${q(kind === "policy" ? "terms" : "general")},'합성 제목',${q(body)},${q(version)},${revision},${q(randomUUID())}`,
  );
const publish = (id: string, revision: number, value = true, confirmed = true) =>
  rpc(
    IDS.admin,
    "support_publish_document",
    `${q(id)},${revision},${value},${confirmed},${q(randomUUID())}`,
  );
beforeAll(async () => {
  db = await createBookingDb();
  await db.exec(migrationSql("20261027030000_reference_support.sql"));
}, 60000);
afterAll(async () => {
  await db?.close();
});
describe("support real SQL in isolated partial DB", () => {
  it("does not invent public hours or policy documents", async () => {
    expect(await rpc(null, "support_public_settings")).toMatchObject({
      hours: null,
      introduction: null,
      timezone: "Asia/Seoul",
      revision: 0,
    });
    expect(await rpc(null, "support_list_documents", "'policy'")).toMatchObject({
      items: [],
      total: 0,
    });
  });
  it("creates as caller, replays lost responses once, and rejects request reuse", async () => {
    const request = randomUUID();
    const first = await create(IDS.customerA, request);
    expect(await create(IDS.customerA, request)).toEqual(first);
    await expect(create(IDS.customerA, request, "다른 본문")).rejects.toThrow(
      "SUPPORT_REQUEST_CONFLICT",
    );
    const detail = await rpc(IDS.customerA, "support_get_ticket", q(first.ticketId));
    expect(detail).toMatchObject({
      ticket: { subject: "합성 문의", status: "open", revision: 1 },
      messageTotal: 1,
      canManage: false,
    });
    expect(JSON.stringify(detail)).not.toContain(IDS.customerA);
    expect(await rpc(IDS.customerB, "support_list_tickets")).toMatchObject({ items: [], total: 0 });
    for (const user of [IDS.customerB, IDS.unrelatedTarotist, IDS.ops]) {
      await expect(rpc(user, "support_get_ticket", q(first.ticketId))).rejects.toThrow(
        "SUPPORT_NOT_FOUND",
      );
      await expect(
        rpc(user, "support_send_message", `${q(first.ticketId)},'침입',${q(randomUUID())}`),
      ).rejects.toThrow("SUPPORT_NOT_FOUND");
      await expect(rpc(user, "support_list_tickets", "true")).rejects.toThrow("SUPPORT_FORBIDDEN");
    }
    await expect(rpc(null, "support_get_ticket", q(first.ticketId))).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      asUser(db, IDS.customerA, "SELECT * FROM private.support_messages"),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asUser(db, IDS.customerA, `UPDATE private.support_tickets SET owner_id=${q(IDS.customerA)}`),
    ).rejects.toThrow(/permission denied/);
    await expect(asUser(db, IDS.admin, "SELECT private.support_require_admin()")).rejects.toThrow(
      /permission denied/,
    );
  });
  it("admin reply/status and customer reopen preserve complete history and revisions", async () => {
    const ticket = await create(IDS.customerA);
    const messageRequest = randomUUID();
    const args = `${q(ticket.ticketId)},'운영팀 답변',${q(messageRequest)}`;
    const response = await rpc(IDS.admin, "support_send_message", args);
    expect(await rpc(IDS.admin, "support_send_message", args)).toEqual(response);
    expect(await rpc(IDS.customerA, "support_get_ticket", q(ticket.ticketId))).toMatchObject({
      ticket: { status: "in_progress", revision: 2 },
      messageTotal: 2,
      messages: [{ authorRole: "customer" }, { authorRole: "staff", body: "운영팀 답변" }],
    });
    await expect(
      rpc(
        IDS.ops,
        "support_set_ticket_status",
        `${q(ticket.ticketId)},'resolved',2,${q(randomUUID())}`,
      ),
    ).rejects.toThrow("SUPPORT_FORBIDDEN");
    await rpc(
      IDS.admin,
      "support_set_ticket_status",
      `${q(ticket.ticketId)},'resolved',2,${q(randomUUID())}`,
    );
    await expect(
      rpc(
        IDS.admin,
        "support_set_ticket_status",
        `${q(ticket.ticketId)},'closed',2,${q(randomUUID())}`,
      ),
    ).rejects.toThrow("SUPPORT_CONFLICT");
    await rpc(
      IDS.customerA,
      "support_send_message",
      `${q(ticket.ticketId)},'추가 확인 부탁합니다',${q(randomUUID())}`,
    );
    expect(await rpc(IDS.customerA, "support_get_ticket", q(ticket.ticketId))).toMatchObject({
      ticket: { status: "open", revision: 4 },
      messageTotal: 3,
    });
  });
  it("rejects empty/oversized input and caps distinct new tickets while permitting replay", async () => {
    await expect(
      rpc(IDS.customerB, "support_create_ticket", `'account','  ','body',${q(randomUUID())}`),
    ).rejects.toThrow("SUPPORT_INVALID");
    await expect(
      rpc(
        IDS.customerB,
        "support_create_ticket",
        `'account','title',${q("x".repeat(5001))},${q(randomUUID())}`,
      ),
    ).rejects.toThrow("SUPPORT_INVALID");
    const request = randomUUID();
    const first = await create(IDS.customerB, request);
    for (let i = 0; i < 4; i++) await create(IDS.customerB);
    await expect(create(IDS.customerB)).rejects.toThrow("SUPPORT_RATE_LIMIT");
    expect(await create(IDS.customerB, request)).toEqual(first);
    for (let i = 0; i < 25; i++)
      await rpc(
        IDS.customerB,
        "support_send_message",
        `${q(first.ticketId)},'합성 후속',${q(randomUUID())}`,
      );
    await expect(
      rpc(
        IDS.customerB,
        "support_send_message",
        `${q(first.ticketId)},'한도 초과',${q(randomUUID())}`,
      ),
    ).rejects.toThrow("SUPPORT_RATE_LIMIT");
  });
  it("policy publishing requires confirmation, preserves old snapshot until publish, and rejects reused versions", async () => {
    const doc = await save(null, 0);
    expect(await rpc(null, "support_list_documents", "'policy'")).toMatchObject({ total: 0 });
    await expect(rpc(null, "support_get_document", q(doc.documentId))).rejects.toThrow(
      "SUPPORT_NOT_FOUND",
    );
    await expect(publish(doc.documentId, 1, true, false)).rejects.toThrow(
      "SUPPORT_POLICY_CONFIRM_REQUIRED",
    );
    await publish(doc.documentId, 1);
    await save(doc.documentId, 1, "policy", "1", "새 초안");
    expect(await rpc(null, "support_get_document", q(doc.documentId))).toMatchObject({
      document: { body: "합성 정책 검증 문서", revision: 1, hasUnpublishedChanges: false },
      history: [],
    });
    await expect(publish(doc.documentId, 2)).rejects.toThrow("SUPPORT_POLICY_VERSION_REQUIRED");
    await save(doc.documentId, 2, "policy", "2", "확인한 새 정책");
    await expect(publish(doc.documentId, 2)).rejects.toThrow("SUPPORT_CONFLICT");
    await publish(doc.documentId, 3);
    expect(await rpc(null, "support_get_document", q(doc.documentId))).toMatchObject({
      document: { body: "확인한 새 정책", version: "2", revision: 3 },
    });
    const detail = await rpc<{ history: unknown[] }>(
      IDS.admin,
      "support_get_document",
      `${q(doc.documentId)},true`,
    );
    expect(detail.history).toHaveLength(3);
    const competing = await save(null, 0, "policy", "3");
    await expect(publish(competing.documentId, 1)).rejects.toThrow(
      "SUPPORT_POLICY_ALREADY_PUBLISHED",
    );
    await publish(doc.documentId, 3, false);
    await expect(rpc(null, "support_get_document", q(doc.documentId))).rejects.toThrow(
      "SUPPORT_NOT_FOUND",
    );
    expect(
      (
        await rpc<{ history: unknown[] }>(
          IDS.admin,
          "support_get_document",
          `${q(doc.documentId)},true`,
        )
      ).history,
    ).toHaveLength(3);
  });
  it("public FAQ/search and notices never expose drafts or private authors", async () => {
    const faq = await save(null, 0, "faq", "1", "검색어 FAQ 답변");
    const notice = await save(null, 0, "notice", "1", "공지 본문");
    await publish(faq.documentId, 1);
    await publish(notice.documentId, 1);
    expect(await rpc(null, "support_list_documents", "'faq','검색어'")).toMatchObject({
      total: 1,
      items: [{ body: "검색어 FAQ 답변" }],
    });
    expect(await rpc(null, "support_list_documents", "'notice','검색어'")).toMatchObject({
      total: 0,
    });
    await save(faq.documentId, 1, "faq", "2", "아직 미게시");
    expect(await rpc(null, "support_list_documents", "'faq','아직 미게시'")).toMatchObject({
      total: 0,
    });
    for (const role of [IDS.ops, IDS.customerA, IDS.tarotist]) {
      await expect(rpc(role, "support_list_documents", "'faq','',1,true")).rejects.toThrow(
        "SUPPORT_FORBIDDEN",
      );
      await expect(
        rpc(
          role,
          "support_publish_document",
          `${q(faq.documentId)},2,true,true,${q(randomUUID())}`,
        ),
      ).rejects.toThrow("SUPPORT_FORBIDDEN");
    }
    expect(
      JSON.stringify(await rpc(null, "support_get_document", q(faq.documentId))),
    ).not.toContain(IDS.admin);
  });
  it("settings are admin-only, validated, revision checked and public after save", async () => {
    const args = `'평일 10시~18시','Asia/Seoul','합성 운영 안내',0,${q(randomUUID())}`;
    await expect(rpc(IDS.ops, "support_save_settings", args)).rejects.toThrow("SUPPORT_FORBIDDEN");
    expect(await rpc(IDS.admin, "support_save_settings", args)).toMatchObject({
      revision: 1,
      hours: "평일 10시~18시",
    });
    expect(await rpc(IDS.admin, "support_save_settings", args)).toMatchObject({ revision: 1 });
    await expect(
      rpc(IDS.admin, "support_save_settings", `NULL,'bad/timezone',NULL,1,${q(randomUUID())}`),
    ).rejects.toThrow("SUPPORT_INVALID");
    await expect(
      rpc(IDS.admin, "support_save_settings", `NULL,'Asia/Seoul',NULL,0,${q(randomUUID())}`),
    ).rejects.toThrow("SUPPORT_CONFLICT");
    expect(await rpc(null, "support_public_settings")).toMatchObject({
      revision: 1,
      introduction: "합성 운영 안내",
    });
  });
});
