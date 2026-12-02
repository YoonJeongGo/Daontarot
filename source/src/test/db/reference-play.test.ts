// Partial SQL fixture. Official Auth/application/browser proof is separate.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";
import type { PlayCatalogItem, PlaySession } from "@/lib/play-content";
let db: PGlite;
const q = (s: string) => `'${s.replaceAll("'", "''")}'`;
const request = () => q(randomUUID());
async function rpc<T>(actor: string | null, name: string, args = ""): Promise<T> {
  return (
    (await asUser(db, actor, `SELECT public.${name}(${args}) result`)).rows[0] as { result: T }
  ).result;
}
const save = (
  actor = IDS.customerA,
  key = "relationship",
  state: unknown = { answers: [0] },
  previous?: PlaySession,
  req = request(),
) =>
  rpc<PlaySession>(
    actor,
    "play_save_session",
    `${previous ? q(previous.id) : "null"},${q(key)},${q(JSON.stringify(state))}::jsonb,${previous?.revision ?? 0},${req}`,
  );
const edit = (item: PlayCatalogItem, enabled: boolean, visible = enabled, actor = IDS.admin) =>
  rpc<PlayCatalogItem>(
    actor,
    "play_catalog_save",
    `${q(item.key)},${q(item.title)},${q(item.introduction)},${enabled},${visible},${item.sortOrder},${item.revision},'합성 콘텐츠 설정 검사',${request()}`,
  );
beforeAll(async () => {
  db = await createBookingDb();
  await db.exec(migrationSql("20261027030000_reference_support.sql"));
  await db.exec(migrationSql("20261027040000_reference_support_guards.sql"));
  await db.exec(migrationSql("20261028030000_reference_content_flows.sql"));
}, 60000);
afterAll(async () => {
  await db?.close();
});
describe("play content guards", () => {
  it("public catalog only shows working content; admin retains all sixteen entries", async () => {
    const publicList = await rpc<{ items: PlayCatalogItem[] }>(null, "play_catalog_list");
    expect(publicList.items).toHaveLength(7);
    expect(publicList.items.every((i) => i.engine !== "unavailable")).toBe(true);
    const adminList = await rpc<{ items: PlayCatalogItem[] }>(
      IDS.admin,
      "play_catalog_list",
      "true",
    );
    expect(adminList.items).toHaveLength(16);
    await expect(rpc(IDS.customerA, "play_catalog_list", "true")).rejects.toThrow(/FORBIDDEN/);
    await expect(
      edit(adminList.items.find((i) => i.key === "ai-companion")!, true),
    ).rejects.toThrow(/UNAVAILABLE/);
  });
  it("requires login and prevents cross-account reads, edits, deletion and raw access", async () => {
    await expect(rpc(null, "play_my_sessions")).rejects.toThrow();
    const row = await save();
    await expect(rpc(IDS.customerB, "play_get_session", q(row.id))).rejects.toThrow(/NOT_FOUND/);
    await expect(save(IDS.customerB, "relationship", { answers: [1] }, row)).rejects.toThrow(
      /NOT_FOUND/,
    );
    await expect(
      rpc(IDS.customerB, "play_delete_session", `${q(row.id)},1,${request()}`),
    ).rejects.toThrow(/NOT_FOUND/);
    await expect(asUser(db, IDS.customerA, "select * from private.play_sessions")).rejects.toThrow(
      /permission denied/,
    );
  });
  it("retries one save idempotently and rejects stale or mismatched edits", async () => {
    const req = request();
    const row = await save(IDS.customerA, "relationship", { answers: [2] }, undefined, req);
    expect(await save(IDS.customerA, "relationship", { answers: [2] }, undefined, req)).toEqual(
      row,
    );
    await expect(
      save(IDS.customerA, "relationship", { answers: [1] }, undefined, req),
    ).rejects.toThrow(/REQUEST_CONFLICT/);
    const next = await save(IDS.customerA, "relationship", { answers: [2, 1] }, row);
    expect(next.revision).toBe(2);
    await expect(save(IDS.customerA, "relationship", { answers: [0] }, row)).rejects.toThrow(
      /CONFLICT/,
    );
  });
  it("rejects malformed, private free text and mismatched engine state at the DB boundary", async () => {
    for (const state of [
      { answers: [0], body: "private" },
      { answers: [3] },
      { answers: [0, 1, 2, 0] },
      null,
    ])
      await expect(save(IDS.customerA, "relationship", state)).rejects.toThrow(/INVALID/);
    await expect(
      save(IDS.customerA, "2048", { board: Array(16).fill(0), score: 0, status: null }),
    ).rejects.toThrow(/INVALID/);
    await expect(
      save(IDS.customerA, "tower", { blocks: [{ left: 95, width: 20 }], status: "playing" }),
    ).rejects.toThrow(/INVALID/);
    await expect(
      save(IDS.customerA, "relationship", { blocks: [{ left: 0, width: 20 }], status: "playing" }),
    ).rejects.toThrow(/INVALID/);
  });
  it("admin hiding removes discovery and prevents saves but retains the owner's delete path", async () => {
    const row = await save(IDS.customerB, "night-story", { answers: [1] });
    const list = await rpc<{ items: PlayCatalogItem[] }>(IDS.admin, "play_catalog_list", "true");
    const item = list.items.find((i) => i.key === "night-story")!;
    await expect(edit(item, false, false, IDS.customerA)).rejects.toThrow(/FORBIDDEN/);
    const hidden = await edit(item, false);
    expect(
      (await rpc<{ items: PlayCatalogItem[] }>(null, "play_catalog_list")).items.some(
        (i) => i.key === item.key,
      ),
    ).toBe(false);
    await expect(save(IDS.customerB, item.key, { answers: [1, 2] }, row)).rejects.toThrow(
      /UNAVAILABLE/,
    );
    expect((await rpc<PlaySession>(IDS.customerB, "play_get_session", q(row.id))).state).toEqual({
      answers: [1],
    });
    expect(await rpc(IDS.customerB, "play_delete_session", `${q(row.id)},1,${request()}`)).toEqual({
      deleted: true,
    });
    await edit(hidden, true);
  });
  it("deletion removes personal payloads from retry history and cannot resurrect a record", async () => {
    const req = request();
    const row = await save(IDS.customerB, "forest-story", { answers: [1, 2, 1] }, undefined, req);
    const deletion = request();
    expect(await rpc(IDS.customerB, "play_delete_session", `${q(row.id)},1,${deletion}`)).toEqual({
      deleted: true,
    });
    expect(await rpc(IDS.customerB, "play_delete_session", `${q(row.id)},1,${deletion}`)).toEqual({
      deleted: true,
    });
    await expect(
      save(IDS.customerB, "forest-story", { answers: [1, 2, 1] }, undefined, req),
    ).rejects.toThrow(/REQUEST_CONFLICT/);
    const rows = await db.query(`select state from private.play_sessions where id=${q(row.id)}`);
    expect(rows.rows[0]).toEqual({ state: {} });
    const history = await db.query(
      `select payload,response from private.support_requests where actor_id=${q(IDS.customerB)} and request_id=${req}`,
    );
    expect(JSON.stringify(history.rows)).not.toContain("answers");
  });
});
