// Executes real SQL in an isolated partial PGlite fixture, not Supabase/Auth evidence.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";

let db: PGlite;
beforeEach(async () => {
  db = await createBookingDb();
  for (const file of [
    "20261027030000_reference_support.sql",
    "20261027040000_reference_support_guards.sql",
    "20261031010000_support_document_audiences.sql",
    "20261130040000_current_public_policy.sql",
    "20261201040000_counselor_screening_faq.sql",
  ])
    await db.exec(migrationSql(file));
});
afterEach(async () => {
  await db?.close();
});
const q = (v: string) => "'" + v.replaceAll("'", "''") + "'";

it("publishes only the current public screening FAQ revision and removes it when the audience changes", async () => {
  const screening = () =>
    rpc<{ items: { title: string; revision: number }[]; total: number }>(
      null,
      "support_counselor_screening",
      "1",
    );
  const write = (title: string, id: string | null = null, revision = 0) =>
    rpc<{ documentId: string }>(
      IDS.admin,
      "support_save_document_v2",
      `${id ? q(id) : "NULL"},'faq','상담사 심사 기준',${q(title)},'합성 시험 안내','1',${revision},${q(randomUUID())},'general','none',0`,
    );
  const other = await save("다른 분류");
  await publish(other.documentId);
  const { documentId } = await write("첫 시험 기준");
  expect(await screening()).toMatchObject({ items: [], total: 0 });
  await publish(documentId);
  await write("다음 시험 기준", documentId, 1);
  expect(await screening()).toMatchObject({
    items: [{ title: "첫 시험 기준", revision: 1 }],
    total: 1,
  });
  await publish(documentId, 2, 1);
  expect(await screening()).toMatchObject({ items: [{ title: "다음 시험 기준", revision: 2 }] });
  await audience(documentId, "public", "counselor", 2, 2);
  expect(await screening()).toMatchObject({ items: [], total: 0 });
});
async function rpc<T = Record<string, unknown>>(
  actor: string | null,
  name: string,
  args: string,
): Promise<T> {
  const result = await asUser(db, actor, `select public.${name}(${args}) value`);
  return (result.rows[0] as { value: T }).value;
}
const save = (
  title: string,
  purpose = "general",
  order = 0,
  id: string | null = null,
  revision = 0,
  action = "none",
  requestId = randomUUID(),
) =>
  rpc<{ documentId: string; revision: number }>(
    IDS.admin,
    "support_save_document_v2",
    `${id ? q(id) : "NULL"},'faq','합성 분류',${q(title)},'합성 안내 본문','1',${revision},${q(requestId)},${q(purpose)},${q(action)},${order}`,
  );
const publish = (id: string, revision = 1, publication = 0, value = true, confirmPolicy = false) =>
  rpc(
    IDS.admin,
    "support_publish_document",
    `${q(id)},${revision},${value},${confirmPolicy},${q(randomUUID())},${publication}`,
  );
const audience = (
  id: string,
  current = "public",
  target = "counselor",
  revision = 1,
  publication = 1,
  confirmed = true,
  requestId = randomUUID(),
) =>
  rpc(
    IDS.admin,
    "support_set_document_audience",
    `${q(id)},${revision},${publication},${q(current)},${q(target)},${confirmed},'합성 대상 변경 확인',${q(requestId)}`,
  );
type Page = {
  items: Array<{
    id: string;
    title: string;
    purpose: string;
    action: string;
    sortOrder: number;
    audience: string;
  }>;
  total: number;
};
const list = (actor: string | null, scope = "public", purpose = "all", query = "") =>
  rpc<Page>(
    actor,
    "support_list_documents_v2",
    `'faq',${q(query)},1,false,${q(scope)},${q(purpose)}`,
  );

describe("support document publication and audiences", () => {
  it("resolves terms and privacy independently and only exposes the currently published revision", async () => {
    const read = (category: string, actor: string | null = null) =>
      rpc(actor, "support_current_public_policy", q(category));
    const write = (category: string, body: string, id?: string) =>
      rpc<{ documentId: string }>(
        IDS.admin,
        "support_save_document_v2",
        `${id ? q(id) : "NULL"},'policy',${q(category)},'합성 정책',${q(body)},'${id ? 2 : 1}',${id ? 1 : 0},${q(randomUUID())},'general','none',0`,
      );
    const terms = await write("terms", "처음 공개 본문");
    const privacy = await write("privacy", "합성 개인정보 안내");
    expect(await read("terms")).toEqual({ document: null });
    await expect(publish(terms.documentId)).rejects.toThrow("SUPPORT_POLICY_CONFIRM_REQUIRED");
    await publish(terms.documentId, 1, 0, true, true);
    await write("terms", "변경한 초안", terms.documentId);
    expect(await read("terms", IDS.customerA)).toMatchObject({
      document: { id: terms.documentId, body: "처음 공개 본문", revision: 1, publishedRevision: 1 },
    });
    expect(await read("privacy")).toEqual({ document: null });
    await publish(privacy.documentId, 1, 0, true, true);
    await publish(terms.documentId, 2, 1, true, true);
    expect(await read("terms")).toMatchObject({
      document: { id: terms.documentId, body: "변경한 초안", revision: 2, publishedRevision: 2 },
    });
    await publish(terms.documentId, 2, 2, false, true);
    expect(await read("terms")).toEqual({ document: null });
    expect(await read("privacy")).toMatchObject({
      document: { id: privacy.documentId, category: "privacy" },
    });
    await expect(read("admin")).rejects.toThrow("SUPPORT_INVALID");
    const marketing = await write("marketing", "시험 수신 안내");
    expect(await read("marketing")).toEqual({ document: null });
    await publish(marketing.documentId, 1, 0, true, true);
    expect(await read("marketing")).toMatchObject({
      document: { category: "marketing", body: "시험 수신 안내" },
    });
  });
  it("keeps public onboarding/booking FAQ available anonymously and publishes metadata only with its saved revision", async () => {
    const a = await save("합성 예약 질문", "booking", 20, null, 0, "booking");
    const b = await save("합성 입점 질문", "onboarding", 10, null, 0, "onboarding");
    expect((await list(null)).total).toBe(0);
    await publish(a.documentId);
    await publish(b.documentId);
    expect((await list(null)).items.map((r) => r.id)).toEqual([b.documentId, a.documentId]);
    expect((await list(null, "public", "onboarding")).items[0]).toMatchObject({
      title: "합성 입점 질문",
      action: "onboarding",
      audience: "public",
    });
    await save("합성 변경 초안", "general", 0, b.documentId, 1, "inquiry");
    expect((await list(null, "public", "onboarding")).items[0].title).toBe("합성 입점 질문");
    await publish(b.documentId, 2, 1);
    expect((await list(null, "public", "onboarding")).total).toBe(0);
    expect((await list(null, "public", "general")).items[0]).toMatchObject({
      title: "합성 변경 초안",
      action: "inquiry",
      sortOrder: 0,
    });
  });
  it("requires explicit revision-checked audience changes and hides internal title/count/detail from old and new public RPCs", async () => {
    const d = await save("합성 내부 검색 비밀");
    await publish(d.documentId);
    await expect(audience(d.documentId, "public", "counselor", 1, 1, false)).rejects.toThrow(
      "SUPPORT_AUDIENCE_CONFIRM_REQUIRED",
    );
    expect((await list(null)).total).toBe(1);
    await audience(d.documentId);
    for (const actor of [null, IDS.customerA, IDS.ops]) {
      expect((await list(actor, "public", "all", "합성 내부 검색 비밀")).total).toBe(0);
      expect((await rpc<Page>(actor, "support_list_documents", "'faq','',1,false")).items).toEqual(
        [],
      );
      await expect(rpc(actor, "support_get_document", `${q(d.documentId)},false`)).rejects.toThrow(
        "SUPPORT_NOT_FOUND",
      );
      await expect(list(actor, "counselor")).rejects.toThrow(
        /SUPPORT_(AUTH_REQUIRED|READER_REQUIRED)/,
      );
    }
    for (const actor of [IDS.tarotist, IDS.unrelatedTarotist, IDS.admin]) {
      expect((await list(actor, "counselor")).items[0]).toMatchObject({
        id: d.documentId,
        audience: "counselor",
      });
      expect(
        await rpc(actor, "support_get_document_v2", `${q(d.documentId)},false,'counselor'`),
      ).toHaveProperty("document");
    }
    await expect(audience(d.documentId, "counselor", "public", 1, 1)).rejects.toThrow(
      "SUPPORT_CONFLICT",
    );
    await audience(d.documentId, "counselor", "public", 1, 2);
    expect((await list(null)).total).toBe(1);
    const audit = await db.query(
      "select previous_status,next_status,details from private.support_events where action='document_audience_changed' order by id",
    );
    expect(audit.rows).toHaveLength(2);
    expect(audit.rows[0]).toMatchObject({
      previous_status: "public",
      next_status: "counselor",
      details: { reason: "합성 대상 변경 확인", publicationRevision: 2 },
    });
  });
  it("rechecks current qualification and preserves admin-only editing and direct-table denial", async () => {
    const d = await save("합성 업무 문서");
    await publish(d.documentId);
    await audience(d.documentId);
    expect((await list(IDS.tarotist, "counselor")).total).toBe(1);
    // Only this disposable PGlite fixture is altered; never a shared Auth account.
    await db.exec(`update public.tarotists set user_id=null where user_id=${q(IDS.tarotist)}`);
    await expect(list(IDS.tarotist, "counselor")).rejects.toThrow("SUPPORT_READER_REQUIRED");
    for (const actor of [IDS.customerA, IDS.unrelatedTarotist, IDS.ops]) {
      await expect(
        rpc(
          actor,
          "support_set_document_audience",
          `${q(d.documentId)},1,2,'counselor','public',true,'합성',${q(randomUUID())}`,
        ),
      ).rejects.toThrow("SUPPORT_FORBIDDEN");
      await expect(
        rpc(
          actor,
          "support_save_document_v2",
          `NULL,'faq','합성','제목','본문','1',0,${q(randomUUID())},'general','none',0`,
        ),
      ).rejects.toThrow("SUPPORT_FORBIDDEN");
      await expect(
        asUser(db, actor, "select title from private.support_document_revisions"),
      ).rejects.toThrow(/permission denied/);
    }
    await publish(d.documentId, 1, 2, false);
    expect((await list(IDS.admin, "counselor")).total).toBe(0);
  });
  it("preserves legacy retries/metadata and rejects reused identifiers, stale publication and all-scope reads", async () => {
    const request = randomUUID(),
      d = await save("합성 첫 질문", "onboarding", 9, null, 0, "onboarding", request);
    expect(await save("합성 첫 질문", "onboarding", 9, null, 0, "onboarding", request)).toEqual(d);
    await expect(
      save("합성 첫 질문", "booking", 9, null, 0, "onboarding", request),
    ).rejects.toThrow("SUPPORT_REQUEST_CONFLICT");
    await rpc(
      IDS.admin,
      "support_save_document",
      `${q(d.documentId)},'faq','합성 분류','합성 구형 수정','본문','2',1,${q(randomUUID())}`,
    );
    await publish(d.documentId, 2);
    expect((await list(null, "public", "onboarding")).items[0]).toMatchObject({
      title: "합성 구형 수정",
      sortOrder: 9,
      action: "onboarding",
    });
    const change = randomUUID();
    await audience(d.documentId, "public", "counselor", 2, 1, true, change);
    await audience(d.documentId, "public", "counselor", 2, 1, true, change);
    await expect(publish(d.documentId, 2, 1, false)).rejects.toThrow("SUPPORT_CONFLICT");
    await expect(list(IDS.admin, "all")).rejects.toThrow("SUPPORT_INVALID");
    expect(
      (
        await db.query(
          "select count(*)::int n from private.support_events where action='document_audience_changed'",
        )
      ).rows[0],
    ).toEqual({ n: 1 });
  });
});
