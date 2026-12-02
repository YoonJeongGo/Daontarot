// PGlite Auth claims are explicit substitutes, not live Supabase Auth evidence.
// The random signing key below exists only inside this unit database.
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { asUser, createBookingDb, functionSql, IDS, migrationSql } from "./booking-db";
import type { AiRoom, AiRoomDetail } from "@/lib/ai-conversations";
let db: PGlite;
const key = randomBytes(32),
  q = (s: string) => `'${s.replaceAll("'", "''")}'`;
type Turn = {
  status: string;
  reply?: string;
  revision: number;
  promptHash: string;
  history: { role: string; content: string }[];
};
async function rpc<T>(name: string, args = "", actor: string | null = IDS.customerA): Promise<T> {
  return (
    (await asUser(db, actor, `SELECT public.${name}(${args}) result`)).rows[0] as { result: T }
  ).result;
}
const room = (request = randomUUID(), actor = IDS.customerA) =>
  rpc<AiRoom>("ai_create_room", `'mind','합성 대화',${q(request)}`, actor);
const get = (id: string, actor: string | null = IDS.customerA) =>
  rpc<AiRoomDetail>("ai_get_room", `${q(id)},1`, actor);
async function claim(id: string, body = "합성 질문", request = randomUUID()) {
  const r = await get(id);
  return {
    ...(await rpc<Turn>("ai_claim_turn", `${q(id)},${q(body)},${r.room.revision},${q(request)}`)),
    request,
  };
}
async function finish(
  id: string,
  t: Awaited<ReturnType<typeof claim>>,
  text = "단위검사 합성 응답",
) {
  const signature = createHmac("sha256", key)
    .update(
      [
        "v1",
        IDS.customerA,
        id,
        t.request,
        t.promptHash,
        createHash("sha256").update(text).digest("hex"),
        "unit-adapter",
        "12",
        "8",
      ].join("\n"),
    )
    .digest("hex");
  return rpc<Turn>(
    "ai_complete_turn",
    `${q(id)},${q(t.request)},${q(text)},'unit-adapter',12,8,${q(signature)}`,
  );
}
beforeAll(async () => {
  db = await createBookingDb({}, new PGlite({ extensions: { btree_gist, pgcrypto } }));
  await db.exec("CREATE SCHEMA extensions; CREATE EXTENSION pgcrypto WITH SCHEMA extensions");
  await db.exec(
    functionSql("20261027030000_reference_support.sql", "private.support_require_user"),
  );
  await db.exec(migrationSql("20261028160000_reference_ai_conversations.sql"));
});
beforeEach(async () => {
  // Reset only this disposable in-memory unit fixture, never a live/local project.
  await db.exec(
    "TRUNCATE private.ai_messages,private.ai_turns,private.ai_rooms; UPDATE private.ai_conversation_settings SET enabled=false,secret_hex=NULL",
  );
});
afterAll(async () => db?.close());
const enable = () =>
  db.exec(
    `UPDATE private.ai_conversation_settings SET enabled=true,secret_hex=${q(key.toString("hex"))}`,
  );
describe("private AI room foundation", () => {
  it("keeps rooms/history/delete usable while no provider is configured and emits no fake answer", async () => {
    const r = await room(),
      request = randomUUID();
    expect((await get(r.id)).messages).toEqual([]);
    await expect(rpc("ai_claim_turn", `${q(r.id)},'질문',1,${q(request)}`)).rejects.toThrow(
      "AI_UNAVAILABLE",
    );
    expect((await get(r.id)).total).toBe(0);
    expect((await rpc<{ total: number }>("ai_list_rooms", "1")).total).toBe(1);
    await rpc("ai_delete_room", `${q(r.id)},${q(randomUUID())}`);
    expect((await rpc<{ total: number }>("ai_list_rooms", "1")).total).toBe(0);
  });
  it("denies other customers, counselors, administrators, anonymous and direct table access", async () => {
    const r = await room();
    for (const actor of [IDS.customerB, IDS.tarotist, IDS.admin, IDS.ops]) {
      await expect(get(r.id, actor)).rejects.toThrow("AI_NOT_FOUND");
      await expect(rpc("ai_delete_room", `${q(r.id)},${q(randomUUID())}`, actor)).rejects.toThrow(
        "AI_NOT_FOUND",
      );
      expect((await rpc<{ total: number }>("ai_list_rooms", "1", actor)).total).toBe(0);
    }
    await expect(get(r.id, null)).rejects.toThrow(/permission denied/);
    for (const table of ["ai_rooms", "ai_messages", "ai_turns", "ai_conversation_settings"])
      await expect(asUser(db, IDS.customerA, `SELECT * FROM private.${table}`)).rejects.toThrow(
        /permission denied/,
      );
    const grants = await db.query<{ allowed: boolean }>(
      "SELECT has_function_privilege('service_role','public.ai_get_room(uuid,integer)','execute') allowed",
    );
    expect(grants.rows[0].allowed).toBe(false);
  });
  it("deduplicates create and claim, rejects changed payload/revision and serializes pending turns", async () => {
    const id = randomUUID(),
      r = await room(id);
    await enable();
    expect((await room(id)).id).toBe(r.id);
    await expect(rpc("ai_create_room", `'daily','다른 제목',${q(id)}`)).rejects.toThrow(
      "AI_CONFLICT",
    );
    await expect(rpc("ai_claim_turn", `${q(r.id)},'질문',0,${q(randomUUID())}`)).rejects.toThrow(
      "AI_CONFLICT",
    );
    const t = await claim(r.id);
    expect(
      (await rpc<Turn>("ai_claim_turn", `${q(r.id)},'합성 질문',1,${q(t.request)}`)).status,
    ).toBe("running");
    await expect(rpc("ai_claim_turn", `${q(r.id)},'다른 질문',1,${q(t.request)}`)).rejects.toThrow(
      "AI_CONFLICT",
    );
    await expect(claim(r.id, "두번째 요청")).rejects.toThrow("AI_RUNNING");
    expect((await get(r.id)).total).toBe(1);
  });
  it("requires a real unit HMAC proof, binds output and preserves multi-turn order without failed input", async () => {
    const r = await room();
    await enable();
    const t = await claim(r.id);
    await expect(
      rpc(
        "ai_complete_turn",
        `${q(r.id)},${q(t.request)},'위조 응답','unit-adapter',12,8,${q("a".repeat(64))}`,
      ),
    ).rejects.toThrow("AI_PROOF_REQUIRED");
    expect((await finish(r.id, t)).reply).toBe("단위검사 합성 응답");
    await finish(r.id, t);
    const failed = await claim(r.id, "실패 질문");
    await rpc("ai_end_turn", `${q(r.id)},${q(failed.request)},'provider_failed'`);
    const next = await claim(r.id, "이어지는 질문");
    expect(next.history.map((x) => [x.role, x.content])).toEqual([
      ["user", "합성 질문"],
      ["assistant", "단위검사 합성 응답"],
      ["user", "이어지는 질문"],
    ]);
    expect((await get(r.id)).pendingRequest).toBe(next.request);
    await finish(r.id, next, "두번째 단위검사 응답");
    expect((await get(r.id)).messages.map((x) => x.role)).toEqual([
      "user",
      "assistant",
      "user",
      "user",
      "assistant",
    ]);
    expect(
      (await rpc<Turn>("ai_claim_turn", `${q(r.id)},'실패 질문',1,${q(failed.request)}`)).status,
    ).toBe("failed");
  });
  it("never reclaims unknown requests automatically and cancellation rejects late completion", async () => {
    const r = await room();
    await enable();
    const t = await claim(r.id);
    await db.exec(
      `UPDATE private.ai_turns SET claimed_at=now()-interval '3 minutes' WHERE request_id=${q(t.request)}`,
    );
    expect((await rpc<Turn>("ai_turn_status", `${q(r.id)},${q(t.request)}`)).status).toBe(
      "unknown",
    );
    await expect(claim(r.id, "재시도")).rejects.toThrow("AI_RUNNING");
    await rpc("ai_end_turn", `${q(r.id)},${q(t.request)},'cancelled'`);
    await expect(finish(r.id, t)).rejects.toThrow("AI_TERMINAL");
    expect((await get(r.id)).total).toBe(1);
  });
  it("clears deleted text, rejects late writes and retains quota counters after deletion", async () => {
    const r = await room();
    await enable();
    for (let i = 0; i < 5; i++) {
      const t = await claim(r.id, `질문 ${i}`);
      await rpc("ai_end_turn", `${q(r.id)},${q(t.request)},'cancelled'`);
    }
    await expect(claim(r.id)).rejects.toThrow("AI_RATE_LIMIT");
    const request = randomUUID();
    await rpc("ai_delete_room", `${q(r.id)},${q(request)}`);
    await rpc("ai_delete_room", `${q(r.id)},${q(request)}`);
    await expect(get(r.id)).rejects.toThrow("AI_NOT_FOUND");
    expect(
      (
        await db.query<{ body: string }>(
          `SELECT body FROM private.ai_messages WHERE room_id=${q(r.id)}`,
        )
      ).rows.every((x) => x.body === ""),
    ).toBe(true);
    const newRoom = await room();
    await expect(claim(newRoom.id)).rejects.toThrow("AI_RATE_LIMIT");
    expect(
      (await db.query<{ count: number }>("SELECT count(*)::int count FROM private.ai_turns"))
        .rows[0].count,
    ).toBe(5);
  });
  it("limits room creation even when the owner deletes rooms", async () => {
    for (let i = 0; i < 10; i++) {
      const r = await room();
      await rpc("ai_delete_room", `${q(r.id)},${q(randomUUID())}`);
    }
    await expect(room()).rejects.toThrow("AI_RATE_LIMIT");
  });
});
