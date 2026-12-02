// PGlite SQL fixture with synthetic auth.uid only. Not official Auth/UI evidence.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import choiceV1 from "@/lib/choice-content-v1.json";
import { playSessionSchema } from "@/lib/play-content";
import { videoChoiceContextSchema, videoChoiceOptionsSchema } from "@/lib/videos";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";

let db: PGlite;
type Video = {
  id: string;
  title: string;
  introduction: string;
  revision: number;
  publishedRevision: number;
  publicationRevision: number;
  choiceContentKey: string | null;
  choiceContentVersion: number | null;
  publishedChoiceContentKey: string | null;
  choiceAvailable: boolean;
};
type Session = {
  id: string;
  contentKey: string;
  state: { answers: number[] };
  revision: number;
  choice: {
    key: string;
    version: number;
    content: unknown;
    completed: boolean;
    result: string[];
  } | null;
  videoOrigin: {
    videoId: string;
    publicationRevision: number;
    executionId: string;
    contentVersion: number;
    available: boolean;
    title: string | null;
  } | null;
};
type Context = {
  actorId: string;
  available: boolean;
  unavailableReason: string | null;
  video: Video | null;
  latestRecord: Session | null;
  content: unknown;
  contentVersion: number | null;
};
const q = (value: string) => `'${value.replaceAll("'", "''")}'`;
const req = () => randomUUID();
async function rpc<T>(actor: string | null, name: string, args = ""): Promise<T> {
  return (
    (await asUser(db, actor, `SELECT public.${name}(${args}) result`)).rows[0] as { result: T }
  ).result;
}
const draft = (old?: Video) =>
  rpc<Video>(
    IDS.admin,
    "video_save",
    `${old ? q(old.id) : "null"},'연결 합성 영상','기존 선택형 합성 소개','daon-synthetic-video-v1',true,${old?.revision ?? 0},'로컬 연결 설정 검사',${q(req())}`,
  );
const link = (
  video: Video,
  key: string | null = "relationship",
  actor = IDS.admin,
  requestId = req(),
) =>
  rpc<Video>(
    actor,
    "video_choice_link_save",
    `${q(video.id)},${key === null ? "null" : q(key)},${video.revision},'로컬 연결 변경 검사',${q(requestId)}`,
  );
const publish = (video: Video, enabled = true, actor = IDS.admin) =>
  rpc<Video>(
    actor,
    "video_publish",
    `${q(video.id)},${enabled},${video.revision},${video.publicationRevision},'로컬 연결 게시 검사',${q(req())}`,
  );
const ready = async (key = "relationship") => publish(await link(await draft(), key));
const context = (video: Video, actor = IDS.customerA, key = "relationship", record?: Session) =>
  rpc<Context>(
    actor,
    "video_choice_context",
    `${q(video.id)},${q(key)},${record ? q(record.id) : "null"}`,
  );
const save = (
  video: Video,
  state: unknown = { answers: [0] },
  opts: {
    actor?: string;
    previous?: Session;
    executionId?: string;
    requestId?: string;
    key?: string;
    version?: number;
    publication?: number;
  } = {},
) =>
  rpc<Session>(
    opts.actor ?? IDS.customerA,
    "video_choice_save_session",
    `${opts.previous ? q(opts.previous.id) : "null"},${q(video.id)},${opts.publication ?? video.publicationRevision},${q(opts.key ?? "relationship")},${opts.version ?? 1},${q(opts.executionId ?? opts.previous?.videoOrigin?.executionId ?? req())},${q(JSON.stringify(state))}::jsonb,${opts.previous?.revision ?? 0},${q(opts.requestId ?? req())}`,
  );
const generic = (
  key = "relationship",
  state: unknown = { answers: [0] },
  previous?: Session,
  actor = IDS.customerA,
) =>
  rpc<Session>(
    actor,
    "play_save_session",
    `${previous ? q(previous.id) : "null"},${q(key)},${q(JSON.stringify(state))}::jsonb,${previous?.revision ?? 0},${q(req())}`,
  );
const remove = (row: Session, actor = IDS.customerA, requestId = req()) =>
  rpc(actor, "play_delete_session", `${q(row.id)},${row.revision},${q(requestId)}`);
const catalogToggle = async (key: string, enabled: boolean) => {
  const { items } = await rpc<{
    items: {
      key: string;
      title: string;
      introduction: string;
      sortOrder: number;
      revision: number;
    }[];
  }>(IDS.admin, "play_catalog_list", "true");
  const item = items.find((row) => row.key === key)!;
  return rpc(
    IDS.admin,
    "play_catalog_save",
    `${q(key)},${q(item.title)},${q(item.introduction)},${enabled},${enabled},${item.sortOrder},${item.revision},'선택 제공 상태 검사',${q(req())}`,
  );
};
let legacyId: string;
const secondAdmin = "10000000-0000-4000-8000-000000000017";
let originalMetadata: unknown;
const functionMetadata = () =>
  db.query(`SELECT p.oid::regprocedure::text name,p.proowner,p.prosecdef,p.proconfig,p.proacl FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE (n.nspname,p.proname) IN (('private','video_json'),('private','play_session_json'),('public','video_publish'),('public','play_save_session'),('public','play_delete_session'),('public','video_audit_list')) ORDER BY name`);
beforeAll(async () => {
  db = await createBookingDb();
  await db.exec(migrationSql("20261027030000_reference_support.sql"));
  await db.exec(migrationSql("20261027040000_reference_support_guards.sql"));
  await db.exec(migrationSql("20261028030000_reference_content_flows.sql"));
  await db.exec(migrationSql("20261029020000_reference_videos.sql"));
  legacyId = (await generic()).id;
  originalMetadata = (await functionMetadata()).rows;
  await db.exec(migrationSql("20261102030000_video_choice_linkage.sql"));
  await db.exec(`INSERT INTO auth.users(id,email) VALUES(${q(secondAdmin)},'second-admin@fixture.invalid');
    INSERT INTO public.user_roles(user_id,role) VALUES(${q(secondAdmin)},'admin');`);
}, 60000);
afterAll(async () => {
  await db?.close();
});

describe("video-linked authored choice SQL boundaries", () => {
  it("preserves security metadata on all six replaced existing functions", async () => {
    expect((await functionMetadata()).rows).toEqual(originalMetadata);
  });
  it("pins the original four version-one documents and forbids rewriting them", async () => {
    const rows = (
      await db.query<{ content_key: string; version: number; content: unknown }>(
        "SELECT * FROM private.play_choice_versions ORDER BY content_key",
      )
    ).rows;
    expect(Object.fromEntries(rows.map((row) => [row.content_key, row.content]))).toEqual(
      choiceV1.contents,
    );
    expect(rows.every((row) => row.version === choiceV1.version)).toBe(true);
    await expect(
      db.exec(
        "UPDATE private.play_choice_versions SET content='{}' WHERE content_key='relationship'",
      ),
    ).rejects.toThrow(/IMMUTABLE/);
    await expect(
      db.exec("DELETE FROM private.play_choice_versions WHERE content_key='relationship'"),
    ).rejects.toThrow(/IMMUTABLE/);
  });
  it("only administrators see working link options or edit links and audit", async () => {
    const video = await draft();
    const options = await rpc<{
      items: { key: string; contentVersion: number; content: unknown }[];
    }>(IDS.admin, "video_choice_options");
    expect(videoChoiceOptionsSchema.parse(options)).toEqual(options);
    expect(options.items.map((row) => row.key).sort()).toEqual(
      Object.keys(choiceV1.contents).sort(),
    );
    for (const actor of [IDS.customerA, IDS.customerB, IDS.tarotist, IDS.ops]) {
      await expect(rpc(actor, "video_choice_options")).rejects.toThrow(/FORBIDDEN/);
      await expect(link(video, "relationship", actor)).rejects.toThrow(/FORBIDDEN/);
      await expect(rpc(actor, "video_audit_list", q(video.id))).rejects.toThrow(/FORBIDDEN/);
    }
    await expect(rpc(null, "video_choice_options")).rejects.toThrow();
    for (const key of ["2048", "ai-companion", "admin", "https://invalid.example/"])
      await expect(link(video, key)).rejects.toThrow(/UNAVAILABLE/);
  });
  it("separates draft linkage, publish, unlink and stale admin revision", async () => {
    const original = await ready();
    const changed = await link(original, "forest-story");
    expect(changed.choiceContentKey).toBe("forest-story");
    expect(changed.publishedChoiceContentKey).toBe("relationship");
    expect((await rpc<Video>(null, "video_get", q(original.id))).choiceContentKey).toBe(
      "relationship",
    );
    await expect(link(original, null)).rejects.toThrow(/CONFLICT/);
    const published = await publish(changed);
    expect((await rpc<Video>(null, "video_get", q(original.id))).choiceContentKey).toBe(
      "forest-story",
    );
    expect(published.publicationRevision).toBe(original.publicationRevision + 1);
    const cleared = await link(published, null);
    expect((await rpc<Video>(null, "video_get", q(original.id))).choiceContentKey).toBe(
      "forest-story",
    );
    await publish(cleared);
    const visible = await rpc<Video>(null, "video_get", q(original.id));
    expect(visible.choiceContentKey).toBeNull();
    expect(visible.choiceAvailable).toBe(false);
    const audit = await rpc<{
      items: { actorId: string; beforeState: Video; afterState: Video; action: string }[];
    }>(IDS.admin, "video_audit_list", q(original.id));
    const edits = audit.items.filter((row) => row.action === "link");
    expect(edits).toHaveLength(3);
    expect(
      edits.every((row) => row.actorId === IDS.admin && !!row.beforeState && !!row.afterState),
    ).toBe(true);
  });
  it("retains link settings during the existing title save and has idempotent link changes", async () => {
    const initial = await draft(),
      id = req();
    const linked = await link(initial, "relationship", IDS.admin, id);
    expect(await link(initial, "relationship", IDS.admin, id)).toEqual(linked);
    await expect(link(initial, "forest-story", IDS.admin, id)).rejects.toThrow(/REQUEST_CONFLICT/);
    const edited = await draft(linked);
    expect(edited.choiceContentKey).toBe("relationship");
    expect(edited.choiceContentVersion).toBe(1);
  });
  it("rejects stale link and publication changes from a different administrator identity", async () => {
    const firstView = await ready();
    const secondChange = await link(firstView, "forest-story", secondAdmin);
    await expect(link(firstView, "small-luck", IDS.admin)).rejects.toThrow(/VIDEO_CONFLICT/);
    const secondPublished = await publish(secondChange, true, secondAdmin);
    await expect(publish(secondChange, false, IDS.admin)).rejects.toThrow(/VIDEO_CONFLICT/);
    expect((await rpc<Video>(null, "video_get", q(firstView.id))).publicationRevision).toBe(
      secondPublished.publicationRevision,
    );
    const audit = await rpc<{ items: { actorId: string; action: string }[] }>(
      IDS.admin,
      "video_audit_list",
      q(firstView.id),
    );
    expect(
      audit.items.filter((row) => row.actorId === secondAdmin).map((row) => row.action),
    ).toEqual(["publish", "link"]);
  });
  it("requires real caller identity at the fixture boundary and canonicalizes result from the version", async () => {
    const video = await ready();
    await expect(
      rpc(null, "video_choice_context", `${q(video.id)},'relationship',null`),
    ).rejects.toThrow();
    const c = await context(video);
    expect(videoChoiceContextSchema.parse(c)).toEqual(c);
    expect(c.actorId).toBe(IDS.customerA);
    expect(c.available).toBe(true);
    expect(c.content).toEqual(choiceV1.contents.relationship);
    expect(c.latestRecord).toBeNull();
    const saved = await save(video, { answers: [2, 1, 0] });
    expect(playSessionSchema.parse(saved)).toEqual(saved);
    expect(saved.choice).toEqual({
      key: "relationship",
      version: 1,
      content: choiceV1.contents.relationship,
      completed: true,
      result: choiceV1.contents.relationship.steps.map(
        (step, index) => step.reflections[[2, 1, 0][index]],
      ),
    });
    const different = await save(video, { answers: [0, 0, 2] });
    expect(different.choice?.result).not.toEqual(saved.choice?.result);
    expect(saved.videoOrigin?.videoId).toBe(video.id);
    expect(saved.videoOrigin?.publicationRevision).toBe(video.publicationRevision);
    expect((await context(video, IDS.customerA, "relationship", saved)).latestRecord?.id).toBe(
      saved.id,
    );
    const blank = await save(video, { answers: [] });
    expect(blank.choice?.completed).toBe(false);
    expect(blank.choice?.result).toEqual([]);
  });
  it("supports intermediate selections and resumes the latest same-owner same-publication record", async () => {
    const video = await ready();
    const partial = await save(video, { answers: [1] });
    expect(partial.choice?.completed).toBe(false);
    expect(partial.choice?.result).toHaveLength(1);
    const next = await save(video, { answers: [1, 2] }, { previous: partial });
    expect(next.revision).toBe(2);
    expect((await context(video)).latestRecord).toEqual(next);
    const list = await rpc<{ items: Session[] }>(IDS.customerA, "play_my_sessions");
    expect(list.items.find((row) => row.id === next.id)).toEqual(next);
    expect((await context(video, IDS.customerB)).latestRecord).toBeNull();
  });
  it("blocks invented results, invalid choices/versions and unrelated video contexts", async () => {
    const video = await ready();
    for (const state of [
      null,
      { answers: [3] },
      { answers: [0, 1, 2, 0] },
      { answers: [0], result: ["made up"] },
      { answers: [0], completed: true },
    ])
      await expect(save(video, state)).rejects.toThrow(/INVALID/);
    await expect(save(video, { answers: [0] }, { version: 9 })).rejects.toThrow(/INVALID/);
    await expect(save(video, { answers: [0] }, { key: "forest-story" })).rejects.toThrow(
      /UNAVAILABLE/,
    );
    await expect(
      save(video, { answers: [0] }, { publication: video.publicationRevision + 1 }),
    ).rejects.toThrow(/UNAVAILABLE/);
    const unlinked = await publish(await draft());
    await expect(save(unlinked)).rejects.toThrow(/UNAVAILABLE/);
  });
  it("keeps one request result, rejects changed reuse, a second create for the same execution and stale updates", async () => {
    const video = await ready(),
      executionId = req(),
      requestId = req();
    const row = await save(video, { answers: [0] }, { executionId, requestId });
    expect(await save(video, { answers: [0] }, { executionId, requestId })).toEqual(row);
    await expect(save(video, { answers: [1] }, { executionId, requestId })).rejects.toThrow(
      /REQUEST_CONFLICT/,
    );
    await expect(
      save(video, { answers: [0] }, { executionId, requestId, key: "forest-story" }),
    ).rejects.toThrow(/REQUEST_CONFLICT/);
    await expect(save(video, { answers: [0] }, { executionId })).rejects.toThrow(
      /EXECUTION_CONFLICT/,
    );
    const next = await save(video, { answers: [0, 1] }, { previous: row });
    await expect(save(video, { answers: [2] }, { previous: row })).rejects.toThrow(/CONFLICT/);
    expect((await rpc<Session>(IDS.customerA, "play_get_session", q(row.id))).state).toEqual(
      next.state,
    );
  });
  it("prevents another authenticated customer, counselor, admin or ops user from reading or mutating a record", async () => {
    const video = await ready(),
      row = await save(video);
    for (const actor of [IDS.customerB, IDS.tarotist, IDS.admin, IDS.ops]) {
      await expect(rpc(actor, "play_get_session", q(row.id))).rejects.toThrow(/NOT_FOUND/);
      await expect(context(video, actor, "relationship", row)).rejects.toThrow(/NOT_FOUND/);
      await expect(save(video, { answers: [1] }, { actor, previous: row })).rejects.toThrow(
        /NOT_FOUND/,
      );
      await expect(remove(row, actor)).rejects.toThrow(/NOT_FOUND/);
    }
    await expect(generic("relationship", { answers: [1] }, row)).rejects.toThrow(
      /LINKED_CONTEXT_REQUIRED/,
    );
  });
  it("stops new saves after unpublishing but preserves the owner's frozen choice and delete path", async () => {
    const video = await ready(),
      row = await save(video, { answers: [0, 1, 2] });
    await publish(video, false);
    const c = await context(video, IDS.customerA, "relationship", row);
    expect(c.video).toBeNull();
    expect(c.available).toBe(false);
    expect(c.latestRecord?.choice).toEqual(row.choice);
    expect(c.latestRecord?.videoOrigin?.title).toBeNull();
    await expect(save(video, { answers: [1] }, { previous: row })).rejects.toThrow(/UNAVAILABLE/);
    expect(await remove(row)).toEqual({ deleted: true });
  });
  it("does not redirect old execution or records when the published link changes", async () => {
    const video = await ready(),
      row = await save(video);
    await publish(await link(video, "forest-story"));
    const c = await context(video, IDS.customerA, "relationship", row);
    expect(c.available).toBe(false);
    expect(c.unavailableReason).toBe("LINK_CHANGED");
    expect(c.content).toEqual(choiceV1.contents.relationship);
    await expect(save(video, { answers: [1] }, { previous: row })).rejects.toThrow(/UNAVAILABLE/);
    await expect(context(video, IDS.customerA, "forest-story", row)).rejects.toThrow(/NOT_FOUND/);
  });
  it("rechecks target availability at publish and save, while keeping historic read/delete", async () => {
    const video = await ready("night-story");
    const row = await save(video, { answers: [2] }, { key: "night-story" });
    await catalogToggle("night-story", false);
    try {
      await expect(publish(video)).rejects.toThrow(/UNAVAILABLE/);
      await expect(
        save(video, { answers: [2, 0] }, { previous: row, key: "night-story" }),
      ).rejects.toThrow(/UNAVAILABLE/);
      expect(
        (await context(video, IDS.customerA, "night-story", row)).latestRecord?.choice,
      ).toEqual(row.choice);
      expect(await remove(row)).toEqual({ deleted: true });
    } finally {
      await catalogToggle("night-story", true);
    }
  });
  it("deletes personal state/cache while tombstones block every delayed create/update for that execution", async () => {
    const video = await ready(),
      executionId = req(),
      requestId = req();
    const row = await save(video, { answers: [1, 2, 0] }, { executionId, requestId });
    const deletion = req();
    expect(await remove(row, IDS.customerA, deletion)).toEqual({ deleted: true });
    expect(await remove(row, IDS.customerA, deletion)).toEqual({ deleted: true });
    await expect(rpc(IDS.customerA, "play_get_session", q(row.id))).rejects.toThrow(/NOT_FOUND/);
    await expect(save(video, { answers: [1, 2, 0] }, { executionId, requestId })).rejects.toThrow(
      /REQUEST_CONFLICT/,
    );
    await expect(save(video, { answers: [0] }, { executionId })).rejects.toThrow(
      /EXECUTION_CONFLICT/,
    );
    await expect(save(video, { answers: [0] }, { previous: row })).rejects.toThrow(/NOT_FOUND/);
    const raw = (
      await db.query<{ state: unknown; origin_execution_id: string }>(
        `SELECT state,origin_execution_id FROM private.play_sessions WHERE id=${q(row.id)}`,
      )
    ).rows[0];
    expect(raw.state).toEqual({});
    expect(raw.origin_execution_id).toBe(executionId);
    const cache = await db.query(
      `SELECT payload,response FROM private.support_requests WHERE actor_id=${q(IDS.customerA)} AND request_id=${q(requestId)}`,
    );
    expect(JSON.stringify(cache.rows)).not.toMatch(/answers|reflections|description/);
    expect((await context(video)).latestRecord).toBeNull();
    expect((await save(video, { answers: [2] }, { executionId: req() })).id).not.toBe(row.id);
  });
  it("preserves old generic records and normal generic new save/update/delete plus independent video position", async () => {
    const legacy = await rpc<Session>(IDS.customerA, "play_get_session", q(legacyId));
    expect(legacy.videoOrigin).toBeNull();
    expect(legacy.state).toEqual({ answers: [0] });
    expect(legacy.choice?.version).toBe(1);
    const updated = await generic("relationship", { answers: [0, 2] }, legacy);
    expect(updated.choice?.version).toBe(1);
    const fresh = await generic("forest-story", { answers: [2, 2, 1] });
    expect(fresh.videoOrigin).toBeNull();
    expect(fresh.choice?.completed).toBe(true);
    await remove(fresh);
    const video = await ready();
    await rpc(
      IDS.customerA,
      "video_progress_save",
      `${q(video.id)},1000,${video.publishedRevision},0,${q(req())}`,
    );
    const prior = await rpc(IDS.customerA, "video_progress_get", q(video.id));
    const linked = await save(video);
    await remove(linked);
    expect(await rpc(IDS.customerA, "video_progress_get", q(video.id))).toEqual(prior);
  });
  it("does not grant private records/version/helper access to anonymous, authenticated or service roles", async () => {
    const checks = await db.query<{
      role: string;
      raw: boolean;
      helper: boolean;
    }>(`SELECT r role,has_table_privilege(r,'private.play_choice_versions','SELECT') raw,
      has_function_privilege(r,'private.play_choice_json(text,integer,jsonb)','EXECUTE') helper FROM unnest(ARRAY['anon','authenticated','service_role'])r`);
    expect(checks.rows.every((row) => !row.raw && !row.helper)).toBe(true);
    await expect(
      asUser(db, IDS.customerA, "SELECT * FROM private.play_choice_versions"),
    ).rejects.toThrow(/permission denied/);
  });
  it("retains saved version-one wording when a later authored version is appended and linked", async () => {
    const video = await ready("small-luck"),
      row = await save(video, { answers: [0, 1, 2] }, { key: "small-luck" });
    const future = structuredClone(choiceV1.contents["small-luck"]);
    future.steps[0].question = "다음 판의 다른 첫 질문";
    future.steps[0].reflections[0] = "다음 판에서만 사용하는 다른 결과";
    // This is fixture-only migration simulation, not an application editing API.
    await db.exec(
      `INSERT INTO private.play_choice_versions VALUES('small-luck',2,${q(JSON.stringify(future))}::jsonb)`,
    );
    const newVideo = await publish(await link(video, "small-luck"));
    expect(newVideo.choiceContentVersion).toBe(2);
    const old = await rpc<Session>(IDS.customerA, "play_get_session", q(row.id));
    expect(old.choice).toEqual(row.choice);
    expect(old.videoOrigin?.available).toBe(false);
    expect((await context(newVideo, IDS.customerA, "small-luck", old)).content).toEqual(
      choiceV1.contents["small-luck"],
    );
    await expect(
      save(video, { answers: [1] }, { previous: row, key: "small-luck" }),
    ).rejects.toThrow(/UNAVAILABLE/);
    const current = await save(newVideo, { answers: [0] }, { key: "small-luck", version: 2 });
    expect(current.choice?.result).toEqual([future.steps[0].reflections[0]]);
    // Generic API still targets the unchanged authored v1 engine/input contract.
    expect((await generic("small-luck", { answers: [0] })).choice?.version).toBe(1);
  });
});
