// PGlite substitutes Auth only. Real Supabase/Auth/browser proof is separate.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";
import {
  VIDEO_DURATION_MS,
  type VideoManaged,
  type VideoItem,
  type VideoProgress,
  type VideoHistoryItem,
} from "@/lib/videos";
let db: PGlite;
const q = (s: string) => `'${s.replaceAll("'", "''")}'`,
  req = () => q(randomUUID());
async function rpc<T>(actor: string | null, name: string, args = ""): Promise<T> {
  return (
    (await asUser(db, actor, `SELECT public.${name}(${args}) result`)).rows[0] as { result: T }
  ).result;
}
const draft = (
  rights = true,
  actor = IDS.admin,
  previous?: VideoManaged,
  title = "합성 영상",
  request = req(),
) =>
  rpc<VideoManaged>(
    actor,
    "video_save",
    `${previous ? q(previous.id) : "null"},${q(title)},'직접 만든 시험 영상','daon-synthetic-video-v1',${rights},${previous?.revision ?? 0},'합성 영상 설정 검사',${request}`,
  );
const publish = (v: VideoManaged, yes = true, actor = IDS.admin, request = req()) =>
  rpc<VideoManaged>(
    actor,
    "video_publish",
    `${q(v.id)},${yes},${v.revision},${v.publicationRevision},'합성 영상 게시 검사',${request}`,
  );
const progress = (
  v: VideoManaged,
  actor = IDS.customerA,
  position = 1000,
  previous?: VideoProgress,
  request = req(),
) =>
  rpc<VideoProgress>(
    actor,
    "video_progress_save",
    `${q(v.id)},${position},${v.publishedRevision},${previous?.revision ?? 0},${request}`,
  );
beforeAll(async () => {
  db = await createBookingDb();
  await db.exec(migrationSql("20261027030000_reference_support.sql"));
  await db.exec(migrationSql("20261027040000_reference_support_guards.sql"));
  await db.exec(migrationSql("20261029020000_reference_videos.sql"));
}, 60000);
afterAll(async () => {
  await db?.close();
});
describe("video publication and private resume SQL", () => {
  it("starts with no public or managed catalog rows", async () => {
    expect(await rpc(null, "video_list")).toEqual({ items: [] });
    expect(await rpc(IDS.admin, "video_list", "true")).toEqual({ items: [] });
  });
  it("requires admin for draft and audit, including ops-only actors", async () => {
    for (const actor of [IDS.customerA, IDS.tarotist, IDS.ops]) {
      await expect(draft(true, actor)).rejects.toThrow(/FORBIDDEN/);
      await expect(rpc(actor, "video_list", "true")).rejects.toThrow(/FORBIDDEN/);
    }
    await expect(rpc(null, "video_list", "true")).rejects.toThrow();
    await expect(rpc(IDS.customerA, "video_audit_list", q(randomUUID()))).rejects.toThrow(
      /FORBIDDEN/,
    );
  });
  it("keeps drafts private and requires rights before explicit publication", async () => {
    const row = await draft(false);
    await expect(rpc(null, "video_get", q(row.id))).rejects.toThrow(/NOT_FOUND/);
    await expect(publish(row)).rejects.toThrow(/RIGHTS_REQUIRED/);
    const changed = await draft(true, IDS.admin, row),
      visible = await publish(changed);
    const shown = await rpc<VideoItem>(null, "video_get", q(visible.id));
    expect(shown.mediaPath).toBe("/test-media/daon-synthetic-video.webm");
    expect(shown.durationMs).toBe(VIDEO_DURATION_MS);
    expect(shown.isTest).toBe(true);
    expect(shown).not.toHaveProperty("rightsConfirmed");
    expect(shown).not.toHaveProperty("assetKey");
  });
  it("reuses exact create requests and rejects changed payloads", async () => {
    const request = req(),
      row = await draft(true, IDS.admin, undefined, "중복 검사", request);
    expect(await draft(true, IDS.admin, undefined, "중복 검사", request)).toEqual(row);
    await expect(draft(true, IDS.admin, undefined, "다른 제목", request)).rejects.toThrow(
      /REQUEST_CONFLICT/,
    );
  });
  it("retains published snapshots while a new draft is edited and rejects stale publication", async () => {
    const shown = await publish(await draft(true)),
      changed = await draft(true, IDS.admin, shown, "새 초안 제목");
    expect((await rpc<VideoItem>(null, "video_get", q(shown.id))).title).toBe(shown.title);
    await expect(publish(shown)).rejects.toThrow(/CONFLICT/);
    const next = await publish(changed);
    expect((await rpc<VideoItem>(null, "video_get", q(next.id))).title).toBe("새 초안 제목");
    await expect(publish(changed, false)).rejects.toThrow(/CONFLICT/);
  });
  it("refuses arbitrary remote/path assets at the database boundary", async () => {
    for (const key of ["https://evil.invalid/a.webm", "/test-media/../private.webm", "unknown"])
      await expect(
        rpc(
          IDS.admin,
          "video_save",
          `null,'영상','소개',${q(key)},true,0,'잘못된 자산 검사',${req()}`,
        ),
      ).rejects.toThrow(/INVALID/);
    await expect(
      rpc(
        IDS.admin,
        "video_save",
        `null,NULL,'소개','daon-synthetic-video-v1',true,0,'입력 검사 사유',${req()}`,
      ),
    ).rejects.toThrow(/INVALID/);
  });
  it("stores a real owner resume position, returns it and exposes it only to that owner", async () => {
    const v = await publish(await draft()),
      p = await progress(v);
    expect(
      (await rpc<VideoProgress>(IDS.customerA, "video_progress_get", q(v.id))).positionMs,
    ).toBe(1000);
    for (const actor of [IDS.customerB, IDS.admin, IDS.tarotist])
      expect((await rpc<VideoProgress>(actor, "video_progress_get", q(v.id))).revision).toBe(0);
    const other = await progress(v, IDS.customerB, 2500);
    expect(other.videoId).toBe(p.videoId);
    expect(
      (await rpc<VideoProgress>(IDS.customerA, "video_progress_get", q(v.id))).positionMs,
    ).toBe(1000);
    await expect(rpc(null, "video_progress_get", q(v.id))).rejects.toThrow();
    await expect(asUser(db, IDS.customerA, "SELECT * FROM private.video_progress")).rejects.toThrow(
      /permission denied/,
    );
  });
  it("deduplicates position saves and rejects stale, negative, oversized and mismatched versions", async () => {
    const v = await publish(await draft()),
      request = req(),
      p = await progress(v, IDS.customerA, 2000, undefined, request);
    expect(await progress(v, IDS.customerA, 2000, undefined, request)).toEqual(p);
    await expect(progress(v, IDS.customerA, 2001, undefined, request)).rejects.toThrow(
      /REQUEST_CONFLICT/,
    );
    await expect(progress(v, IDS.customerA, 3000)).rejects.toThrow(/CONFLICT/);
    await expect(progress(v, IDS.customerA, -1, p)).rejects.toThrow(/INVALID/);
    await expect(progress(v, IDS.customerA, VIDEO_DURATION_MS + 1, p)).rejects.toThrow(/INVALID/);
    await expect(
      progress({ ...v, publishedRevision: v.publishedRevision + 1 }, IDS.customerA, 3000, p),
    ).rejects.toThrow(/INVALID/);
    const restarted = await progress(v, IDS.customerA, 0, p);
    expect(restarted.positionMs).toBe(0);
    expect(restarted.revision).toBe(p.revision + 1);
  });
  it("hides unpublised metadata in owner history and denies reads/saves while preserving deletion", async () => {
    const v = await publish(await draft()),
      p = await progress(v, IDS.customerB, 4000);
    await publish(v, false);
    await expect(rpc(IDS.customerB, "video_get", q(v.id))).rejects.toThrow(/NOT_FOUND/);
    await expect(rpc(IDS.customerB, "video_progress_get", q(v.id))).rejects.toThrow(/NOT_FOUND/);
    await expect(progress(v, IDS.customerB, 4500, p)).rejects.toThrow(/NOT_FOUND/);
    const history = await rpc<{ items: VideoHistoryItem[] }>(IDS.customerB, "video_my_history");
    expect(history.items.find((x) => x.videoId === v.id)?.video).toBe(null);
    await expect(
      rpc(IDS.customerA, "video_progress_delete", `${q(v.id)},${p.revision},${req()}`),
    ).rejects.toThrow(/NOT_FOUND/);
    expect(
      await rpc(IDS.customerB, "video_progress_delete", `${q(v.id)},${p.revision},${req()}`),
    ).toEqual({ deleted: true });
  });
  it("scrubs deleted positions and prevents a cached old save from restoring them", async () => {
    const v = await publish(await draft()),
      request = req(),
      p = await progress(v, IDS.customerA, 3456, undefined, request),
      deletion = req();
    expect(
      await rpc(IDS.customerA, "video_progress_delete", `${q(v.id)},${p.revision},${deletion}`),
    ).toEqual({ deleted: true });
    expect(
      await rpc(IDS.customerA, "video_progress_delete", `${q(v.id)},${p.revision},${deletion}`),
    ).toEqual({ deleted: true });
    await expect(progress(v, IDS.customerA, 3456, undefined, request)).rejects.toThrow(
      /REQUEST_CONFLICT/,
    );
    const empty = await rpc<VideoProgress>(IDS.customerA, "video_progress_get", q(v.id));
    expect(empty.positionMs).toBe(0);
    expect(empty.deleted).toBe(true);
    expect(
      (await rpc<{ items: VideoHistoryItem[] }>(IDS.customerA, "video_my_history")).items.some(
        (x) => x.videoId === v.id,
      ),
    ).toBe(false);
    const fresh = await progress(v, IDS.customerA, 1000, empty);
    expect(fresh.deleted).toBe(false);
    expect(fresh.revision).toBe(empty.revision + 1);
    const requests = await db.query(
      `SELECT payload,response FROM private.support_requests WHERE actor_id=${q(IDS.customerA)} AND request_id=${request}`,
    );
    expect(JSON.stringify(requests.rows)).not.toContain("3456");
  });
  it("resets the effective resume position for a newly published revision without overwriting the old record", async () => {
    const v = await publish(await draft()),
      p = await progress(v, IDS.customerA, 5000),
      edited = await draft(true, IDS.admin, v, "새 게시본"),
      next = await publish(edited);
    const read = await rpc<VideoProgress>(IDS.customerA, "video_progress_get", q(v.id));
    expect(read.positionMs).toBe(0);
    expect(read.revision).toBe(p.revision);
    await expect(progress(v, IDS.customerA, 5500, p)).rejects.toThrow(/INVALID/);
    expect((await progress(next, IDS.customerA, 1000, read)).contentRevision).toBe(
      next.publishedRevision,
    );
  });
  it("keeps audit reasons and publication revisions for admin without granting service role shortcuts", async () => {
    const v = await publish(await draft());
    await publish(v, false);
    const audit = await rpc<{ items: { action: string }[] }>(
      IDS.admin,
      "video_audit_list",
      q(v.id),
    );
    expect(audit.items.map((a) => a.action)).toEqual(["unpublish", "publish", "create"]);
    const check = await db.query(
      "SELECT has_function_privilege('service_role','public.video_save(uuid,text,text,text,boolean,integer,text,uuid)','execute') allowed",
    );
    expect(check.rows[0]).toEqual({ allowed: false });
  });
});
