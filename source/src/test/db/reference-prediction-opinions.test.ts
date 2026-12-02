// Partial PGlite fixture, not official Supabase/Auth evidence. New synthetic posts only.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type {
  PredictionOpinions,
  OpinionAdminRow,
  OpinionAuditRow,
} from "@/lib/prediction-opinions";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";
let db: PGlite;
const q = (value: string) => `'${value.replaceAll("'", "''")}'`;
const request = () => q(randomUUID());
async function rpc<T>(actor: string | null, name: string, args = ""): Promise<T> {
  return (
    (await asUser(db, actor, `SELECT public.${name}(${args}) result`)).rows[0] as { result: T }
  ).result;
}
const get = (post: string, actor: string | null = IDS.customerA) =>
  rpc<PredictionOpinions>(actor, "intent_opinion_get", q(post));
const save = (
  post: string,
  choice: string | null = "matched",
  revision = 0,
  actor = IDS.customerA,
  rid = request(),
) =>
  rpc<{ id: string; revision: number; cancelled: boolean }>(
    actor,
    "intent_opinion_save",
    `${q(post)},${choice === null ? "null" : q(choice)},${choice === null},'trial-20261030-v1',${revision},${rid}`,
  );
const moderate = (id: string, hidden: boolean, revision: number, actor = IDS.admin) =>
  rpc<{ revision: number }>(
    actor,
    "intent_opinion_moderate",
    `${q(id)},${hidden},'합성 검토 처리 사유',${revision},${request()}`,
  );
async function fixture(days = -1) {
  const id = randomUUID();
  await db.exec(`INSERT INTO private.intent_posts(id,kind,owner_id,counselor_id,title,body,topic,visibility,target_date,published_at,first_published_at)
    VALUES(${q(id)},'prediction',${q(IDS.tarotist)},${q(IDS.tarotistId)},'의견 검사용 신규 전망','합성 전망 내용','life','public',(clock_timestamp() AT TIME ZONE 'Asia/Seoul')::date+(${days}),clock_timestamp()-interval '40 days',clock_timestamp()-interval '40 days');`);
  return id;
}
beforeAll(async () => {
  db = await createBookingDb();
  for (const file of [
    "20261027030000_reference_support.sql",
    "20261027040000_reference_support_guards.sql",
    "20261028030000_reference_content_flows.sql",
    "20261028090000_reference_predictions.sql",
    "20261030070000_reference_prediction_opinions.sql",
  ])
    await db.exec(migrationSql(file));
}, 60000);
afterAll(async () => {
  await db?.close();
});

describe("post-date subjective opinion ledger", () => {
  it("freezes KST target-day-end and explicit 30-day version, with genuine zero counts", async () => {
    const post = await fixture();
    const result = await get(post, null);
    const [dates] = (
      await db.query<{ opens: string; closes: string }>(
        `SELECT to_char(opens_at AT TIME ZONE 'Asia/Seoul','YYYY-MM-DD HH24:MI:SS') opens,to_char(closes_at AT TIME ZONE 'Asia/Seoul','YYYY-MM-DD HH24:MI:SS') closes FROM private.intent_opinion_windows WHERE post_id=${q(post)}`,
      )
    ).rows;
    expect(dates.opens).toMatch(/00:00:00$/);
    expect(dates.closes).toMatch(/00:00:00$/);
    expect(Date.parse(result.closesAt) - Date.parse(result.opensAt)).toBe(30 * 86400000);
    expect(result).toMatchObject({
      phase: "open",
      optionsVersion: "trial-20261030-v1",
      total: 0,
      counts: { matched: 0, partly: 0, different: 0, unclear: 0 },
      own: null,
      authorChoice: null,
      canWrite: false,
    });
  });
  it("rejects target-day and closed-period mutation on the server", async () => {
    const pending = await fixture(0),
      closed = await fixture(-31);
    expect((await get(pending)).phase).toBe("pending");
    expect((await get(closed)).phase).toBe("closed");
    await expect(save(pending)).rejects.toThrow(/OPINION_NOT_OPEN/);
    await expect(save(closed)).rejects.toThrow(/OPINION_CLOSED/);
    expect((await get(closed)).total).toBe(0);
  });
  it("creates one row, replays the original request, edits/cancels/restores with CAS and preserves audits", async () => {
    const post = await fixture(),
      rid = request();
    const created = await save(post, "matched", 0, IDS.customerA, rid);
    expect(await save(post, "matched", 0, IDS.customerA, rid)).toEqual(created);
    await expect(save(post, "different", 0, IDS.customerA, rid)).rejects.toThrow(/CONFLICT/);
    await expect(save(post, "different", 0)).rejects.toThrow(/CONFLICT/);
    const edited = await save(post, "different", 1);
    expect(edited.id).toBe(created.id);
    expect((await get(post)).counts).toEqual({ matched: 0, partly: 0, different: 1, unclear: 0 });
    await expect(save(post, "partly", 1)).rejects.toThrow(/CONFLICT/);
    const cancelled = await save(post, null, 2);
    expect(cancelled.cancelled).toBe(true);
    expect((await get(post)).total).toBe(0);
    const restored = await save(post, "unclear", 3);
    expect(restored.id).toBe(created.id);
    expect(restored.revision).toBe(4);
    const audit = await rpc<{ items: OpinionAuditRow[] }>(
      IDS.admin,
      "intent_opinion_audit",
      q(created.id),
    );
    expect(audit.items.map((row) => row.action)).toEqual(["create", "edit", "cancel", "restore"]);
    expect(
      (await db.query(`SELECT id FROM private.intent_opinions WHERE post_id=${q(post)}`)).rows,
    ).toHaveLength(1);
  });
  it("uses the authenticated actor, separates author self-opinion, and never exposes another participant identity", async () => {
    const post = await fixture();
    const a = await save(post);
    await expect(save(post, "different", 1, IDS.customerB)).rejects.toThrow(/CONFLICT/);
    await save(post, "different", 0, IDS.customerB);
    await save(post, "matched", 0, IDS.tarotist);
    for (const role of [
      null,
      IDS.customerA,
      IDS.customerB,
      IDS.tarotist,
      IDS.unrelatedTarotist,
      IDS.admin,
      IDS.ops,
    ]) {
      const result = await get(post, role);
      expect(result.total).toBe(2);
      expect(result.authorChoice).toBe("matched");
      expect(result.counts).toEqual({ matched: 1, partly: 0, different: 1, unclear: 0 });
      const json = JSON.stringify(result);
      for (const uid of [IDS.customerA, IDS.customerB, IDS.tarotist, IDS.admin])
        expect(json).not.toContain(uid);
      if (role !== IDS.customerA) expect(json).not.toContain(a.id);
      expect(json).not.toMatch(/actor_id|owner_id|email|phone|nickname/);
    }
  });
  it("moderation only hides/restores, records a reason, and cannot overwrite the choice", async () => {
    const post = await fixture(),
      a = await save(post, "different");
    for (const actor of [
      IDS.customerA,
      IDS.customerB,
      IDS.tarotist,
      IDS.unrelatedTarotist,
      IDS.ops,
    ]) {
      await expect(moderate(a.id, true, 1, actor)).rejects.toThrow(/FORBIDDEN/);
      await expect(rpc(actor, "intent_opinion_admin_list", "1")).rejects.toThrow(/FORBIDDEN/);
      await expect(rpc(actor, "intent_opinion_audit", q(a.id))).rejects.toThrow(/FORBIDDEN/);
    }
    await moderate(a.id, true, 1);
    expect(await get(post)).toMatchObject({
      total: 0,
      canWrite: false,
      canCancel: true,
      own: { choice: "different", hidden: true, revision: 2 },
    });
    await expect(save(post, "matched", 2)).rejects.toThrow(/HIDDEN/);
    const admin = await rpc<{ items: OpinionAdminRow[] }>(
      IDS.admin,
      "intent_opinion_admin_list",
      "1",
    );
    expect(admin.items.find((row) => row.id === a.id)).toMatchObject({
      choice: "different",
      hidden: true,
      lastReason: "합성 검토 처리 사유",
    });
    expect(JSON.stringify(admin)).not.toContain(IDS.customerA);
    await moderate(a.id, false, 2);
    expect((await get(post)).counts.different).toBe(1);
    const history = await rpc<{ items: OpinionAuditRow[] }>(
      IDS.admin,
      "intent_opinion_audit",
      q(a.id),
    );
    expect(history.items.at(-1)).toMatchObject({
      action: "moderate_restore",
      previousChoice: "different",
      nextChoice: "different",
      reason: "합성 검토 처리 사유",
    });
  });
  it("keeps a hidden cancellation out of counts even when the moderator later restores visibility", async () => {
    const post = await fixture(),
      a = await save(post);
    await moderate(a.id, true, 1);
    await save(post, null, 2);
    await moderate(a.id, false, 3);
    expect((await get(post)).total).toBe(0);
    expect((await get(post)).own).toMatchObject({ cancelled: true, hidden: false });
  });
  it("denies raw ledger access and anonymous mutations instead of granting a service-role exception", async () => {
    const post = await fixture();
    await expect(
      rpc(
        null,
        "intent_opinion_save",
        `${q(post)},'matched',false,'trial-20261030-v1',0,${request()}`,
      ),
    ).rejects.toThrow(/permission denied/);
    for (const role of ["anon", "authenticated", "service_role"]) {
      const result = await db.query<{ allowed: boolean }>(
        `SELECT has_table_privilege(${q(role)},'private.intent_opinions','SELECT') OR has_table_privilege(${q(role)},'private.intent_opinions','UPDATE') allowed`,
      );
      expect(result.rows[0].allowed).toBe(false);
    }
  });
  it("closes reads, writes and aggregates together for hidden, stopped, deleted or disabled posts", async () => {
    for (const change of ["hidden=true", "published_at=null", "deleted_at=clock_timestamp()"]) {
      const post = await fixture();
      await save(post);
      await db.exec(`UPDATE private.intent_posts SET ${change} WHERE id=${q(post)}`);
      for (const actor of [null, IDS.customerA, IDS.tarotist, IDS.admin])
        await expect(get(post, actor)).rejects.toThrow(/NOT_FOUND/);
      await expect(save(post, "different", 1)).rejects.toThrow(/NOT_FOUND/);
    }
    const post = await fixture();
    await db.exec(`UPDATE public.tarotists SET is_active=false WHERE id=${q(IDS.tarotistId)}`);
    try {
      await expect(get(post)).rejects.toThrow(/NOT_FOUND/);
      await expect(save(post)).rejects.toThrow(/NOT_FOUND/);
    } finally {
      await db.exec(`UPDATE public.tarotists SET is_active=true WHERE id=${q(IDS.tarotistId)}`);
    }
    await db.exec(
      "UPDATE private.play_catalog SET enabled=false,visible=false WHERE key='predictions'",
    );
    try {
      await expect(get(post)).rejects.toThrow(/NOT_FOUND/);
      await expect(save(post)).rejects.toThrow(/NOT_FOUND/);
    } finally {
      await db.exec(
        "UPDATE private.play_catalog SET enabled=true,visible=true WHERE key='predictions'",
      );
    }
  });
  it("uses wall-clock deadline after transaction start and keeps an exact committed retry write-free", async () => {
    const post = await fixture(),
      rid = request();
    const created = await save(post, "matched", 0, IDS.customerA, rid);
    // A fresh, owned fixture's bounded window tests real elapsed time; no server clock replacement.
    await db.exec(
      `UPDATE private.intent_opinion_windows SET closes_at=clock_timestamp()+interval '150 milliseconds' WHERE post_id=${q(post)}`,
    );
    await db.exec(
      `BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub',${q(IDS.customerA)},true)`,
    );
    await new Promise((resolve) => setTimeout(resolve, 180));
    try {
      await expect(
        db.query(
          `SELECT public.intent_opinion_save(${q(post)},'different',false,'trial-20261030-v1',1,${request()})`,
        ),
      ).rejects.toThrow(/OPINION_CLOSED/);
    } finally {
      await db.exec("ROLLBACK");
    }
    expect(await save(post, "matched", 0, IDS.customerA, rid)).toEqual(created);
    expect((await get(post)).counts.matched).toBe(1);
    await expect(save(post, null, 1)).rejects.toThrow(/OPINION_CLOSED/);
  });
  it("leaves original reaction counts, post snapshots and rating tables unchanged", async () => {
    const post = await fixture();
    const before = await rpc(IDS.customerA, "intent_get", `${q(post)},1`);
    const ratings = await db.query(
      "SELECT id,rating,reviews_count FROM public.tarotists ORDER BY id",
    );
    await save(post, "different");
    const after = await rpc(IDS.customerA, "intent_get", `${q(post)},1`);
    expect(after).toEqual(before);
    expect(
      await db.query("SELECT id,rating,reviews_count FROM public.tarotists ORDER BY id"),
    ).toEqual(ratings);
  });
});
