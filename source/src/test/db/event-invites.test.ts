// Real migration in partial PGlite fixture; not official Supabase Auth evidence.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { createBookingDb, asUser, IDS, migrationSql } from "./booking-db";
import type { InviteDashboard, InviteAdmin, InviteParticipation } from "@/lib/event-invites";
let db: PGlite;
let defaultUserRegressionReproduced = false;
const q = (s: string) => "'" + s.replaceAll("'", "''") + "'";
async function rpc<T = InviteDashboard>(user: string | null, fn: string, args = "") {
  const result = await asUser(db, user, `select public.${fn}(${args}) value`);
  return (result.rows[0] as { value: T }).value;
}
type EventRow = { id: string; revision: number; publicationRevision: number };
async function event(start = "2026-01-01T00:00:00Z", end = "2099-01-01T00:00:00Z") {
  const row = await rpc<EventRow>(
    IDS.admin,
    "site_event_save",
    `null,'초대 합성 행사','소개','본문','보상 없음','stars',${q(start)},${q(end)},0,'시험 행사',${q(randomUUID())}`,
  );
  return rpc<EventRow>(
    IDS.admin,
    "site_event_publish",
    `${q(row.id)},true,1,0,'시험 게시',${q(randomUUID())}`,
  );
}
const issue = (e: EventRow, user = IDS.customerA, request = randomUUID()) =>
  rpc(user, "event_invite_issue", `${q(e.id)},${q(request)}`);
const dash = (e: EventRow, user = IDS.customerA, code?: string) =>
  rpc(user, "event_invite_dashboard", `${q(e.id)},${code ? q(code) : "null"}`);
async function observe(e: EventRow, code: string, user = IDS.customerB) {
  const nonce = randomUUID();
  await rpc(null, "event_invite_visit", `${q(e.id)},${q(code)},${q(nonce)}`);
  return rpc(
    user,
    "event_invite_observe_login",
    `${q(e.id)},${q(code)},${q(nonce)},${q(randomUUID())}`,
  );
}
const join = (
  e: EventRow,
  code: string,
  user = IDS.customerB,
  request = randomUUID(),
  revision = e.publicationRevision,
) =>
  rpc(
    user,
    "event_invite_join",
    `${q(e.id)},${q(code)},'event-invite-local-v1',${revision},${q(request)}`,
  );
beforeAll(async () => {
  db = await createBookingDb();
  for (const file of [
    "20261027030000_reference_support.sql",
    "20261027040000_reference_support_guards.sql",
    "20261030030000_reference_site_events.sql",
    "20261030060000_reference_event_invites.sql",
  ])
    await db.exec(migrationSql(file));
  // Match actual Auth's ordinary membership and mixed staff/customer roles.
  for (const user of [
    IDS.customerA,
    IDS.customerB,
    IDS.tarotist,
    IDS.unrelatedTarotist,
    IDS.admin,
    IDS.ops,
  ])
    await db.query("insert into public.user_roles(user_id,role) values ($1,'user')", [user]);
  const e = await event();
  await expect(dash(e)).rejects.toThrow("INVITE_CUSTOMER_REQUIRED");
  defaultUserRegressionReproduced = true;
  const before = await db.query(
    "select oid,proacl,proconfig,prosecdef from pg_proc where oid='private.event_invite_customer()'::regprocedure",
  );
  await db.exec(migrationSql("20261030090000_event_invite_customer_role.sql"));
  expect(
    (
      await db.query(
        "select oid,proacl,proconfig,prosecdef from pg_proc where oid='private.event_invite_customer()'::regprocedure",
      )
    ).rows,
  ).toEqual(before.rows);
}, 60000);
afterAll(async () => {
  await db?.close();
});
describe("event invitations preserve separate non-monetary ownership and audit", () => {
  it("reproduces the default user role failure before the additive fix and preserves customer access after it", async () => {
    expect(defaultUserRegressionReproduced).toBe(true);
    const e = await event();
    expect((await dash(e)).ownCode).toBeNull();
    expect((await issue(e)).ownCode?.state).toBe("active");
    await db.query("insert into public.user_roles(user_id,role) values ($1,'ops_viewer')", [
      IDS.customerA,
    ]);
    try {
      await expect(dash(e)).rejects.toThrow("INVITE_CUSTOMER_REQUIRED");
    } finally {
      await db.query("delete from public.user_roles where user_id=$1 and role='ops_viewer'", [
        IDS.customerA,
      ]);
    }
    expect((await dash(e)).ownCode?.state).toBe("active");
  });
  it("only customers issue, only admin inspects, no direct or service-role access", async () => {
    const e = await event();
    for (const user of [IDS.tarotist, IDS.unrelatedTarotist, IDS.admin, IDS.ops])
      await expect(issue(e, user)).rejects.toThrow("INVITE_CUSTOMER_REQUIRED");
    for (const user of [IDS.customerA, IDS.customerB, IDS.tarotist, IDS.ops]) {
      await expect(rpc(user, "event_invite_admin", q(e.id))).rejects.toThrow("SUPPORT_FORBIDDEN");
      await expect(
        asUser(db, user, "select * from private.event_invite_participations"),
      ).rejects.toThrow(/permission denied/);
    }
    const access = await db.query(
      "SELECT has_function_privilege('anon','public.event_invite_issue(uuid,uuid)','EXECUTE') anonymous,has_function_privilege('service_role','public.event_invite_issue(uuid,uuid)','EXECUTE') service",
    );
    expect(access.rows).toEqual([{ anonymous: false, service: false }]);
  });
  it("deduplicates issue by request and by owner; cannot replace payload or assign ownership", async () => {
    const e = await event(),
      request = randomUUID(),
      first = await issue(e, IDS.customerA, request);
    expect(first.rule.rewardAmount).toBe(0);
    expect((await issue(e, IDS.customerA, request)).ownCode).toEqual(first.ownCode);
    expect((await issue(e)).ownCode?.id).toBe(first.ownCode?.id);
    const other = await event();
    await expect(issue(other, IDS.customerA, request)).rejects.toThrow("SUPPORT_REQUEST_CONFLICT");
    const second = await issue(e, IDS.customerB);
    expect(second.ownCode?.code).not.toBe(first.ownCode?.code);
    expect(first.ownCode?.code).toMatch(/^[a-f0-9]{32}$/);
  });
  it("records visit then login without participation; join and qualification are separate once-only audit events", async () => {
    const e = await event(),
      code = (await issue(e)).ownCode!.code,
      nonce = randomUUID();
    await rpc(null, "event_invite_visit", `${q(e.id)},${q(code)},${q(nonce)}`);
    await rpc(null, "event_invite_visit", `${q(e.id)},${q(code)},${q(nonce)}`);
    expect((await dash(e)).ownCode).toMatchObject({
      visits: 1,
      logins: 0,
      joined: 0,
      qualified: 0,
    });
    await expect(join(e, code)).rejects.toThrow("INVITE_LOGIN_REQUIRED");
    await rpc(
      IDS.customerB,
      "event_invite_observe_login",
      `${q(e.id)},${q(code)},${q(nonce)},${q(randomUUID())}`,
    );
    expect((await dash(e)).ownCode).toMatchObject({
      visits: 1,
      logins: 1,
      joined: 0,
      qualified: 0,
    });
    const request = randomUUID(),
      joined = await join(e, code, IDS.customerB, request);
    expect(joined.participation).toMatchObject({
      state: "joined",
      ruleVersion: "event-invite-local-v1",
    });
    expect((await join(e, code, IDS.customerB, request)).participation?.id).toBe(
      joined.participation?.id,
    );
    await join(e, code);
    expect((await dash(e)).ownCode).toMatchObject({
      visits: 1,
      logins: 1,
      joined: 1,
      qualified: 1,
    });
    const admin = await rpc<InviteAdmin>(IDS.admin, "event_invite_admin", q(e.id));
    expect(admin.history.filter((x) => x.action === "joined")).toHaveLength(1);
    expect(admin.history.filter((x) => x.action === "qualified")).toHaveLength(1);
    expect(JSON.stringify(await dash(e))).not.toContain(IDS.customerB);
    expect(JSON.stringify(await dash(e))).not.toMatch(/participantId|ownerId|actorId|email|phone/);
  });
  it("rejects self invitation, forged visit, wrong-event code and changed terms", async () => {
    const e = await event(),
      code = (await issue(e)).ownCode!.code;
    await expect(join(e, code, IDS.customerA)).rejects.toThrow("INVITE_SELF");
    await expect(
      rpc(
        IDS.customerB,
        "event_invite_observe_login",
        `${q(e.id)},${q(code)},${q(randomUUID())},${q(randomUUID())}`,
      ),
    ).rejects.toThrow("INVITE_VISIT_REQUIRED");
    await observe(e, code);
    await expect(
      join(e, code, IDS.customerB, randomUUID(), e.publicationRevision + 1),
    ).rejects.toThrow("INVITE_TERMS_CHANGED");
    const other = await event();
    await expect(
      rpc(null, "event_invite_visit", `${q(other.id)},${q(code)},${q(randomUUID())}`),
    ).rejects.toThrow("INVITE_UNAVAILABLE");
  });
  it("terminal cancellation records reason/actor/time and old join retries never restore it", async () => {
    const e = await event(),
      code = (await issue(e)).ownCode!.code;
    await observe(e, code);
    const joinRequest = randomUUID(),
      p = (await join(e, code, IDS.customerB, joinRequest)).participation!;
    await expect(
      rpc(IDS.customerA, "event_invite_cancel", `${q(p.id)},1,'타인 취소',${q(randomUUID())}`),
    ).rejects.toThrow("INVITE_NOT_FOUND");
    await expect(
      rpc(
        IDS.customerA,
        "event_invite_cancel",
        `${q(p.id)},1,'관리 권한 위조',${q(randomUUID())},true`,
      ),
    ).rejects.toThrow("SUPPORT_FORBIDDEN");
    const request = randomUUID();
    const result = await rpc<InviteParticipation>(
      IDS.customerB,
      "event_invite_cancel",
      `${q(p.id)},1,'참여 철회',${q(request)}`,
    );
    expect(result).toMatchObject({ state: "cancelled", revision: 2 });
    expect((await join(e, code, IDS.customerB, joinRequest)).participation?.state).toBe(
      "cancelled",
    );
    await expect(join(e, code)).rejects.toThrow("INVITE_CANCELLED");
    expect((await dash(e)).ownCode).toMatchObject({ joined: 1, qualified: 0, cancelled: 1 });
    const admin = await rpc<InviteAdmin>(IDS.admin, "event_invite_admin", q(e.id));
    expect(admin.history.filter((x) => x.action === "cancelled")).toMatchObject([
      { reason: "참여 철회", actorId: IDS.customerB },
    ]);
    expect((await dash(e, IDS.customerB)).history.some((x) => x.reason === "참여 철회")).toBe(true);
  });
  it("rechecks publication/period/revocation and preserves old owned state", async () => {
    const future = await event("2098-01-01T00:00:00Z"),
      ended = await event("2020-01-01T00:00:00Z", "2020-01-02T00:00:00Z");
    await expect(issue(future)).rejects.toThrow("INVITE_UNAVAILABLE");
    await expect(issue(ended)).rejects.toThrow("INVITE_UNAVAILABLE");
    const e = await event(),
      code = (await issue(e)).ownCode!;
    await observe(e, code.code);
    await rpc(
      IDS.admin,
      "site_event_publish",
      `${q(e.id)},false,1,1,'게시 중단',${q(randomUUID())}`,
    );
    await expect(join(e, code.code)).rejects.toThrow("INVITE_UNAVAILABLE");
    expect((await dash(e)).ownCode?.code).toBe(code.code);
    await rpc(
      IDS.admin,
      "site_event_publish",
      `${q(e.id)},true,1,2,'시험 재게시',${q(randomUUID())}`,
    );
    await expect(
      rpc(IDS.customerB, "event_invite_revoke", `${q(code.id)},1,'타인 코드',${q(randomUUID())}`),
    ).rejects.toThrow("INVITE_NOT_FOUND");
    await rpc(
      IDS.admin,
      "event_invite_revoke",
      `${q(code.id)},1,'관리 검토 철회',${q(randomUUID())},true`,
    );
    await expect(join(e, code.code, IDS.customerB, randomUUID(), 3)).rejects.toThrow(
      "INVITE_UNAVAILABLE",
    );
    expect((await issue(e)).ownCode?.state).toBe("revoked");
  });
});
