// SQL tests use a deliberately partial Auth fixture. Real Supabase Auth/browser
// verification is a separate execution layer and is never claimed by this file.
import { randomUUID } from "node:crypto";
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createBookingDb, asUser, IDS, migrationSql, seedBooking } from "./booking-db";
import type {
  MemberPreferences,
  WithdrawalRequest,
  WithdrawalDetail,
  WithdrawalPage,
} from "@/lib/member-settings.types";
let db: PGlite;
const q = (value: string) => `'${value.replaceAll("'", "''")}'`;
async function rpc<T>(user: string | null, name: string, args = ""): Promise<T> {
  return (
    (await asUser(db, user, `SELECT public.${name}(${args}) AS result`)).rows[0] as { result: T }
  ).result;
}
const prefs = (user = IDS.customerA) => rpc<MemberPreferences>(user, "member_get_preferences");
const savePrefs = (
  user: string,
  revision: number,
  requestId = randomUUID(),
  booking = false,
  reading = true,
  marketing = false,
) =>
  rpc<MemberPreferences>(
    user,
    "member_save_preferences",
    `${booking},${reading},${marketing},${revision},${q(requestId)}`,
  );
const create = (user: string, requestId = randomUUID(), reason = "합성 탈퇴 사유") =>
  rpc<WithdrawalRequest>(user, "member_request_withdrawal", `${q(reason)},true,${q(requestId)}`);
const review = (
  user: string,
  request: WithdrawalRequest,
  status: string,
  requestId = randomUUID(),
) =>
  rpc<WithdrawalRequest>(
    user,
    "member_review_withdrawal",
    `${q(request.id)},${q(status)},'합성 검토 안내',${request.revision},${q(requestId)}`,
  );
const update = (
  user: string,
  request: WithdrawalRequest,
  action: string,
  requestId = randomUUID(),
) =>
  rpc<WithdrawalRequest>(
    user,
    "member_update_withdrawal",
    `${q(request.id)},${q(action)},'합성 보완 내용',${request.revision},${q(requestId)}`,
  );
beforeAll(async () => {
  db = await createBookingDb();
  const base = migrationSql("20260423043553_76039bbd-b301-433d-8fd0-55046ed4ff43.sql");
  await db.exec(base.slice(base.indexOf("-- 3)")));
  await db.exec("GRANT SELECT,INSERT,UPDATE ON public.user_preferences TO authenticated");
  await db.exec(migrationSql("20261027060000_reference_member_settings.sql"));
}, 60000);
afterAll(async () => {
  await db?.close();
});
describe("member settings SQL / isolated partial DB", () => {
  it("preserves independent defaults and materializes an absent preference row without claiming delivery", async () => {
    expect(await prefs()).toEqual({
      bookingEmail: true,
      readingEmail: true,
      marketingEmail: false,
      revision: 0,
      deliveryVerified: false,
    });
    const saved = await savePrefs(IDS.customerA, 0);
    expect(saved).toMatchObject({
      bookingEmail: false,
      readingEmail: true,
      marketingEmail: false,
      deliveryVerified: false,
    });
    expect(saved.revision).toBeGreaterThan(0);
    expect(await prefs()).toEqual(saved);
    expect(await prefs(IDS.customerB)).toMatchObject({ bookingEmail: true, revision: 0 });
  });
  it("replays a lost response once and rejects a changed payload under the same request id", async () => {
    const before = await prefs();
    const id = randomUUID();
    const saved = await savePrefs(IDS.customerA, before.revision, id, false, true, true);
    expect(await savePrefs(IDS.customerA, before.revision, id, false, true, true)).toEqual(saved);
    await expect(savePrefs(IDS.customerA, before.revision, id, true, true, true)).rejects.toThrow(
      "MEMBER_REQUEST_CONFLICT",
    );
    expect((await prefs()).revision).toBe(saved.revision);
  });
  it("rejects stale overwrites, including writes from legacy RLS preference UI", async () => {
    const before = await prefs();
    await asUser(
      db,
      IDS.customerA,
      `UPDATE public.user_preferences SET marketing_email_enabled=false WHERE user_id=${q(IDS.customerA)}`,
    );
    await expect(savePrefs(IDS.customerA, before.revision)).rejects.toThrow("MEMBER_CONFLICT");
    expect(await prefs()).toMatchObject({ marketingEmail: false, revision: before.revision + 1 });
  });
  it("does not overwrite a first legacy insert after an empty read", async () => {
    expect((await prefs(IDS.customerB)).revision).toBe(0);
    await asUser(
      db,
      IDS.customerB,
      `INSERT INTO public.user_preferences(user_id,booking_email_enabled) VALUES(${q(IDS.customerB)},false)`,
    );
    await expect(savePrefs(IDS.customerB, 0, randomUUID(), true)).rejects.toThrow(
      "MEMBER_CONFLICT",
    );
    expect(await prefs(IDS.customerB)).toMatchObject({ bookingEmail: false });
  });
  it("retains RLS isolation on the old table and denies private tables and unauthenticated RPCs", async () => {
    const rows = await asUser(
      db,
      IDS.customerB,
      `SELECT * FROM public.user_preferences WHERE user_id=${q(IDS.customerA)}`,
    );
    expect(rows.rows).toHaveLength(0);
    expect(
      (
        await asUser(
          db,
          IDS.customerB,
          `UPDATE public.user_preferences SET booking_email_enabled=true WHERE user_id=${q(IDS.customerA)} RETURNING user_id`,
        )
      ).rows,
    ).toHaveLength(0);
    for (const table of [
      "member_preference_versions",
      "member_withdrawals",
      "member_withdrawal_events",
      "member_requests",
    ])
      await expect(asUser(db, IDS.admin, `SELECT * FROM private.${table}`)).rejects.toThrow(
        /permission denied/,
      );
    await expect(rpc(null, "member_get_preferences")).rejects.toThrow(/permission denied/);
  });
  it("creates one active request, supports retry, and requires explicit confirmation", async () => {
    const id = randomUUID();
    const created = await create(IDS.customerA, id);
    expect(await create(IDS.customerA, id)).toEqual(created);
    expect(created).toMatchObject({
      status: "requested",
      deletionExecuted: false,
      sessionRestrictionExecuted: false,
      retentionPolicyStatus: "unconfigured",
    });
    await expect(create(IDS.customerA)).rejects.toThrow("MEMBER_ACTIVE_REQUEST");
    await expect(
      rpc(IDS.customerB, "member_request_withdrawal", `'사유',false,${q(randomUUID())}`),
    ).rejects.toThrow("MEMBER_INVALID");
    await expect(
      rpc(IDS.customerB, "member_request_withdrawal", `E'\t\n',true,${q(randomUUID())}`),
    ).rejects.toThrow("MEMBER_INVALID");
  });
  it("limits details to owner/admin and prevents role and owner spoofing", async () => {
    const list = await rpc<WithdrawalPage>(IDS.customerA, "member_list_withdrawals");
    const request = list.items[0];
    expect(JSON.stringify(list)).not.toContain(IDS.customerA);
    for (const user of [IDS.customerB, IDS.tarotist, IDS.unrelatedTarotist, IDS.ops]) {
      await expect(rpc(user, "member_get_withdrawal", q(request.id))).rejects.toThrow(
        "MEMBER_NOT_FOUND",
      );
      await expect(rpc(user, "member_list_withdrawals", "true")).rejects.toThrow(
        "MEMBER_FORBIDDEN",
      );
      await expect(review(user, request, "reviewing")).rejects.toThrow("MEMBER_FORBIDDEN");
      await expect(update(user, request, "withdraw")).rejects.toThrow("MEMBER_NOT_FOUND");
    }
    expect(
      (await rpc<WithdrawalDetail>(IDS.admin, "member_get_withdrawal", q(request.id))).canReview,
    ).toBe(true);
  });
  it("records admin requests, owner supplements, stale revisions and policy hold without account deletion", async () => {
    await seedBooking(db);
    const before = await db.query("SELECT count(*)::int AS n FROM auth.users");
    let request = (await rpc<WithdrawalPage>(IDS.customerA, "member_list_withdrawals")).items[0];
    const previous = request;
    request = await review(IDS.admin, request, "needs_information");
    await expect(review(IDS.admin, previous, "rejected")).rejects.toThrow("MEMBER_CONFLICT");
    request = await update(IDS.customerA, request, "supplement");
    const reviewId = randomUUID();
    const waiting = await review(IDS.admin, request, "policy_hold", reviewId);
    expect(await review(IDS.admin, request, "policy_hold", reviewId)).toEqual(waiting);
    const detail = await rpc<WithdrawalDetail>(
      IDS.customerA,
      "member_get_withdrawal",
      q(request.id),
    );
    expect(detail.events.map((event) => event.nextStatus)).toEqual([
      "requested",
      "needs_information",
      "requested",
      "policy_hold",
    ]);
    expect(Object.values(detail.disposition).every((value) => value === "not_executed")).toBe(true);
    expect(await db.query("SELECT count(*)::int AS n FROM auth.users")).toEqual(before);
    expect(
      (await db.query(`SELECT id FROM public.bookings WHERE id=${q(IDS.booking)}`)).rows,
    ).toHaveLength(1);
    await expect(review(IDS.admin, waiting, "deleted")).rejects.toThrow("MEMBER_INVALID");
  });
  it("allows withdrawal, prevents reopening terminal requests, and keeps immutable event history", async () => {
    const request = (await rpc<WithdrawalPage>(IDS.customerA, "member_list_withdrawals")).items[0];
    const withdrawn = await update(IDS.customerA, request, "withdraw");
    expect(withdrawn.status).toBe("withdrawn");
    await expect(update(IDS.customerA, withdrawn, "supplement")).rejects.toThrow(
      "MEMBER_TRANSITION",
    );
    await expect(review(IDS.admin, withdrawn, "reviewing")).rejects.toThrow("MEMBER_TRANSITION");
    expect(
      (await rpc<WithdrawalDetail>(IDS.customerA, "member_get_withdrawal", q(request.id))).events,
    ).toHaveLength(5);
  });
  it("caps repeated requests while retaining owner list/status pagination", async () => {
    for (let i = 0; i < 2; i++) {
      const request = await create(IDS.customerA);
      await update(IDS.customerA, request, "withdraw");
    }
    await expect(create(IDS.customerA)).rejects.toThrow("MEMBER_RATE_LIMIT");
    expect(
      await rpc<WithdrawalPage>(IDS.customerA, "member_list_withdrawals", "false,'withdrawn',1"),
    ).toMatchObject({ total: 3, page: 1, size: 20 });
    expect(await rpc<WithdrawalPage>(IDS.customerB, "member_list_withdrawals")).toMatchObject({
      total: 0,
    });
  });
});
