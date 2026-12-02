// Partial in-memory SQL fixture. This is not official Supabase/Auth/native evidence.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";
import type { IntentDetail } from "@/lib/intents";

let db: PGlite;
const q = (value: string) => `'${value.replaceAll("'", "''")}'`;
const uuid = (value: string | null) => (value === null ? "null" : q(value));
async function rpc<T>(actor: string | null, name: string, args: string): Promise<T> {
  return (
    (await asUser(db, actor, `SELECT public.${name}(${args}) result`)).rows[0] as { result: T }
  ).result;
}
type Receipt = { id: string; revision: number };
type CommentInput = {
  post: string;
  id: string | null;
  parent: string | null;
  body: string;
  remove: boolean;
  revision: number;
  request: string;
};
const input = (post: string, body = "합성 댓글"): CommentInput => ({
  post,
  id: null,
  parent: null,
  body,
  remove: false,
  revision: 0,
  request: randomUUID(),
});
const comment = (value: CommentInput, actor = IDS.customerB) =>
  rpc<Receipt>(
    actor,
    "intent_comment",
    [
      uuid(value.post),
      uuid(value.id),
      uuid(value.parent),
      q(value.body),
      String(value.remove),
      String(value.revision),
      uuid(value.request),
    ].join(","),
  );
const get = (post: string, actor: string | null = IDS.customerA) =>
  rpc<IntentDetail>(actor, "intent_get", `${q(post)},1`);
async function posted(kind = "wish", visibility = "public", actor = IDS.customerA) {
  const p = await rpc<Receipt>(
    actor,
    "intent_save",
    `null,${q(kind)},'합성 계약 검사','합성 본문','life',${q(visibility)},${kind === "prediction" ? "'2099-01-01'" : "null"},0,${q(randomUUID())}`,
  );
  await rpc(actor, "intent_publish", `${q(p.id)},'publish',1,${q(randomUUID())}`);
  return p.id;
}
async function effects(commentId: string, request: string, actor = IDS.customerB) {
  return (
    await db.query<{ rows: number; audits: number; requests: number }>(`SELECT
    (SELECT count(*)::integer FROM private.intent_comments WHERE id=${q(commentId)}) rows,
    (SELECT count(*)::integer FROM private.intent_audit WHERE target_id=${q(commentId)}) audits,
    (SELECT count(*)::integer FROM private.support_requests WHERE actor_id=${q(actor)} AND request_id=${q(request)}) requests`)
  ).rows[0];
}
beforeAll(async () => {
  db = await createBookingDb();
  for (const file of [
    "20261027030000_reference_support.sql",
    "20261027040000_reference_support_guards.sql",
    "20261028030000_reference_content_flows.sql",
    "20261028090000_reference_predictions.sql",
    "20261028100000_reference_wishes.sql",
  ])
    await db.exec(migrationSql(file));
}, 60000);
afterAll(async () => {
  await db?.close();
});

describe("existing comment CAS and idempotency contract", () => {
  it("replays one create, binds every payload field and isolates actors", async () => {
    const post = await posted();
    const otherPost = await posted();
    const parent = await comment(input(post), IDS.customerA);
    const value = input(post, "  합성 재시도  ");
    const receipt = await comment(value);
    expect(await comment({ ...value, body: "합성 재시도" })).toEqual(receipt);
    expect(await effects(receipt.id, value.request)).toEqual({ rows: 1, audits: 1, requests: 1 });
    for (const patch of [
      { post: otherPost },
      { id: parent.id },
      { parent: parent.id },
      { body: "다른 본문" },
      { remove: true },
      { revision: 1 },
    ])
      await expect(comment({ ...value, ...patch })).rejects.toThrow("SUPPORT_REQUEST_CONFLICT");
    expect(await effects(receipt.id, value.request)).toEqual({ rows: 1, audits: 1, requests: 1 });
    const separate = await comment(value, IDS.customerA);
    expect(separate.id).not.toBe(receipt.id);
    expect(await effects(separate.id, value.request, IDS.customerA)).toEqual({
      rows: 1,
      audits: 1,
      requests: 1,
    });
  });
  it("replays update and deletion receipts without resurrecting or rewriting the deleted row", async () => {
    const post = await posted();
    const created = await comment(input(post));
    const edit = { ...input(post, "수정된 본문"), id: created.id, revision: 1 };
    expect(await comment(edit)).toEqual({ id: created.id, revision: 2 });
    expect(await comment(edit)).toEqual({ id: created.id, revision: 2 });
    await expect(comment({ ...edit, request: randomUUID(), body: "오래된 수정" })).rejects.toThrow(
      "INTENT_CONFLICT",
    );
    const remove = { ...edit, remove: true, body: "", revision: 2, request: randomUUID() };
    expect(await comment(remove)).toEqual({ id: created.id, revision: 3 });
    expect(await comment(remove)).toEqual({ id: created.id, revision: 3 });
    expect(await comment(edit)).toEqual({ id: created.id, revision: 2 });
    expect(await effects(created.id, remove.request)).toEqual({ rows: 1, audits: 3, requests: 1 });
    const row = (
      await db.query<{ body: string; deleted: boolean; revision: number }>(
        `SELECT body,deleted_at IS NOT NULL deleted,revision FROM private.intent_comments WHERE id=${q(created.id)}`,
      )
    ).rows[0];
    expect(row).toEqual({ body: "", deleted: true, revision: 3 });
    expect((await get(post)).comments).toEqual([]);
  });
  it("preserves original parent and rejects foreign valid actors rather than granting admin edit powers", async () => {
    const post = await posted();
    const a = await comment(input(post), IDS.customerA);
    const b = await comment(input(post), IDS.customerA);
    const initial = { ...input(post, "답글"), parent: a.id };
    const child = await comment(initial);
    await expect(comment({ ...input(post), parent: child.id })).rejects.toThrow("INTENT_NOT_FOUND");
    const edit = { ...initial, id: child.id, revision: 1, request: randomUUID() };
    await expect(comment({ ...edit, parent: b.id })).rejects.toThrow("INTENT_CONFLICT");
    for (const actor of [IDS.customerA, IDS.tarotist, IDS.unrelatedTarotist, IDS.admin, IDS.ops]) {
      await expect(comment({ ...edit, request: randomUUID() }, actor)).rejects.toThrow(
        "INTENT_FORBIDDEN",
      );
      await expect(
        comment({ ...edit, remove: true, body: "", request: randomUUID() }, actor),
      ).rejects.toThrow("INTENT_FORBIDDEN");
    }
    expect((await get(post)).comments.find((c) => c.id === child.id)).toMatchObject({
      body: "답글",
      parentId: a.id,
      revision: 1,
    });
  });
  it("checks current parent visibility for new saves while cached replies remain only historical receipts", async () => {
    const post = await posted();
    const parent = await comment(input(post), IDS.customerA);
    const value = { ...input(post, "부모 아래 답글"), parent: parent.id };
    const child = await comment(value);
    // In-memory fixture transition only; no live/shared moderation state is changed.
    await db.exec(
      `UPDATE private.intent_comments SET hidden=true,revision=revision+1 WHERE id=${q(parent.id)}`,
    );
    expect(await comment(value)).toEqual(child);
    await expect(comment({ ...value, request: randomUUID() })).rejects.toThrow("INTENT_NOT_FOUND");
    await expect(
      comment({ ...value, id: child.id, revision: 1, request: randomUUID() }),
    ).rejects.toThrow("INTENT_NOT_FOUND");
    const view = await get(post);
    expect(view.total).toBe(0);
    expect(view.post.commentCount).toBe(0);
    expect(view.comments).toEqual([]);
    expect(
      await comment({
        ...value,
        id: child.id,
        remove: true,
        body: "",
        revision: 1,
        request: randomUUID(),
      }),
    ).toEqual({ id: child.id, revision: 2 });
  });
  it("rejects private-wish reads and writes from valid nonowners without exposing text", async () => {
    const post = await posted("wish", "private");
    const value = input(post, "소유자 비공개 댓글");
    const own = await comment(value, IDS.customerA);
    expect((await get(post)).comments[0].id).toBe(own.id);
    for (const actor of [null, IDS.customerB, IDS.tarotist, IDS.admin, IDS.ops]) {
      await expect(get(post, actor)).rejects.toThrow("INTENT_NOT_FOUND");
      if (actor) await expect(comment(input(post), actor)).rejects.toThrow("INTENT_NOT_FOUND");
    }
  });
  it("blocks nondelete writes after stopping or deleting a post while preserving own deletion", async () => {
    const post = await posted();
    const value = input(post);
    const created = await comment(value);
    await rpc(IDS.customerA, "intent_publish", `${q(post)},'unpublish',2,${q(randomUUID())}`);
    expect(await comment(value)).toEqual(created);
    await expect(comment(input(post))).rejects.toThrow("INTENT_NOT_FOUND");
    await expect(comment({ ...input(post), id: created.id, revision: 1 })).rejects.toThrow(
      "INTENT_NOT_FOUND",
    );
    await rpc(IDS.customerA, "intent_publish", `${q(post)},'delete',3,${q(randomUUID())}`);
    expect(
      await comment({ ...input(post, ""), id: created.id, remove: true, revision: 1 }),
    ).toEqual({ id: created.id, revision: 2 });
  });
  it("counts successful creations across both purposes and retains quota after delete; failures and replay consume none", async () => {
    const wish = await posted();
    const prediction = await posted("prediction", "public", IDS.tarotist);
    const actor = IDS.ops;
    const values: { input: CommentInput; receipt: Receipt }[] = [];
    for (let n = 0; n < 30; n++) {
      const value = input(n % 2 === 0 ? wish : prediction, `합성 한도 ${n}`);
      values.push({ input: value, receipt: await comment(value, actor) });
    }
    const first = values[0];
    expect(await comment(first.input, actor)).toEqual(first.receipt);
    const blocked = input(wish);
    await expect(comment(blocked, actor)).rejects.toThrow("INTENT_RATE_LIMIT");
    await expect(comment(blocked, actor)).rejects.toThrow("INTENT_RATE_LIMIT");
    expect(
      (
        await db.query<{ n: number }>(
          `SELECT count(*)::integer n FROM private.support_requests WHERE actor_id=${q(actor)} AND request_id=${q(blocked.request)}`,
        )
      ).rows[0].n,
    ).toBe(0);
    const edit = {
      ...first.input,
      id: first.receipt.id,
      revision: 1,
      body: "한도 뒤 수정",
      request: randomUUID(),
    };
    expect((await comment(edit, actor)).revision).toBe(2);
    await comment({ ...edit, remove: true, body: "", revision: 2, request: randomUUID() }, actor);
    await expect(comment({ ...blocked, request: randomUUID() }, actor)).rejects.toThrow(
      "INTENT_RATE_LIMIT",
    );
    expect(
      (
        await db.query<{ n: number }>(
          `SELECT count(*)::integer n FROM private.intent_comments WHERE owner_id=${q(actor)}`,
        )
      ).rows[0].n,
    ).toBe(30);
  });
});
