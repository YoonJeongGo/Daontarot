// Ephemeral PGlite fixture with Auth substitutes; actual Auth/UI evidence is separate.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";
import type {
  BenefitDashboard,
  BenefitExchangeResult,
  BenefitPolicy,
  BenefitAdminDashboard,
  BenefitCouponResult,
} from "@/lib/benefits";
import type { GiftAdminDashboard, GiftDashboard, GiftResult } from "@/lib/benefit-gifts";
let db: PGlite;
const q = (v: string) => `'${v.replaceAll("'", "''")}'`,
  req = () => q(randomUUID());
async function rpc<T>(actor: string | null, fn: string, args = ""): Promise<T> {
  return ((await asUser(db, actor, `SELECT public.${fn}(${args}) result`)).rows[0] as { result: T })
    .result;
}
const wallet = (actor = IDS.customerA) => rpc<BenefitDashboard>(actor, "benefit_dashboard", "1");
const gifts = (actor = IDS.customerA, scope = "sent") =>
  rpc<GiftDashboard>(actor, "benefit_gift_dashboard", `${q(scope)},1`);
const send = (
  coupon: string,
  revision = 1,
  recipient = IDS.customerB,
  actor = IDS.customerA,
  request = req(),
) =>
  rpc<GiftResult>(
    actor,
    "benefit_gift_send",
    `${q(coupon)},${q(recipient)},${revision},${request}`,
  );
const respond = (
  gift: string,
  action = "accept",
  revision = 1,
  actor = IDS.customerB,
  request = req(),
) =>
  rpc<GiftResult>(actor, "benefit_gift_respond", `${q(gift)},${q(action)},${revision},${request}`);
const couponAction = (coupon: string, action: string, revision: number, actor = IDS.customerA) =>
  rpc<BenefitCouponResult>(
    actor,
    "benefit_coupon_action",
    `${q(coupon)},${q(action)},${revision},${req()}`,
  );
async function coupon(overrides = {}) {
  const policy = await rpc<BenefitPolicy>(
    IDS.admin,
    "benefit_create_policy",
    `${q(JSON.stringify({ title: "선물 시험", attendancePoints: 100, couponCost: 40, totalStock: 5, perUserLimit: 2, validDays: 7, ...overrides }))}::jsonb,${req()}`,
  );
  const admin = await rpc<BenefitAdminDashboard>(IDS.admin, "benefit_admin_dashboard", "1");
  await rpc(IDS.admin, "benefit_select_policy", `${q(policy.id)},${admin.revision},${req()}`);
  if (!(await wallet()).attendedToday) await rpc(IDS.customerA, "benefit_attend", req());
  return rpc<BenefitExchangeResult>(IDS.customerA, "benefit_exchange", `${q(policy.id)},${req()}`);
}
beforeAll(async () => {
  db = await createBookingDb();
  for (const file of [
    "20261027030000_reference_support.sql",
    "20261027040000_reference_support_guards.sql",
    "20261029010000_reference_benefits_ledger.sql",
    "20261029040000_reference_benefit_gifts.sql",
  ])
    await db.exec(migrationSql(file));
}, 60000);
beforeEach(async () => {
  // This reset affects only this new in-memory fixture, never the isolated live stack.
  await db.exec(
    `TRUNCATE private.benefit_events,private.benefit_coupons,private.benefit_attendance,private.benefit_wallets,private.benefit_policies,private.benefit_test_participants,private.support_requests CASCADE; INSERT INTO private.benefit_settings(singleton,allow_test) VALUES(true,true); INSERT INTO private.benefit_test_participants(user_id) VALUES('${IDS.customerA}'),('${IDS.customerB}');`,
  );
});
afterAll(async () => {
  await db?.close();
});
describe("owned test coupon gifts", () => {
  it("locks a pending gift coupon against spending, refund and duplicate sending while keeping points unchanged", async () => {
    const c = await coupon(),
      request = req();
    const g = await send(c.id, 1, IDS.customerB, IDS.customerA, request);
    expect(await send(c.id, 1, IDS.customerB, IDS.customerA, request)).toEqual(g);
    const a = await wallet();
    expect(a.balance).toBe(60);
    expect(a.coupons?.[0]).toMatchObject({ giftPending: true, canReturn: false, revision: 2 });
    for (const action of ["use", "return"])
      await expect(couponAction(c.id, action, 2)).rejects.toThrow(/GIFT_PENDING/);
    await expect(send(c.id, 2)).rejects.toThrow(/NOT_SENDABLE/);
    expect((await gifts()).items).toHaveLength(1);
    expect((await gifts()).sendableCoupons).toHaveLength(0);
    expect((await gifts(IDS.customerB, "received")).items[0].id).toBe(g.id);
  });
  it("atomically accepts ownership once and prevents gift-to-points conversion or forwarding", async () => {
    const c = await coupon(),
      g = await send(c.id),
      request = req();
    const accepted = await respond(g.id, "accept", 1, IDS.customerB, request);
    expect(await respond(g.id, "accept", 1, IDS.customerB, request)).toEqual(accepted);
    expect((await wallet()).coupons).toHaveLength(0);
    const b = await wallet(IDS.customerB);
    expect(b.balance).toBe(0);
    expect(b.coupons?.[0]).toMatchObject({
      id: c.id,
      giftReceived: true,
      giftPending: false,
      canReturn: false,
      revision: 3,
    });
    await expect(couponAction(c.id, "return", 3, IDS.customerB)).rejects.toThrow(
      /GIFT_NO_POINT_RETURN/,
    );
    await expect(couponAction(c.id, "return", 3)).rejects.toThrow(/BENEFIT_NOT_FOUND/);
    await expect(send(c.id, 3, IDS.customerA, IDS.customerB)).rejects.toThrow(/NOT_SENDABLE/);
    const used = await couponAction(c.id, "use", 3, IDS.customerB);
    expect(used).toMatchObject({ status: "used", balance: 0, revision: 4 });
    expect(await couponAction(c.id, "undo_use", 4, IDS.customerB)).toMatchObject({
      status: "available",
      balance: 0,
      revision: 5,
    });
    expect((await wallet()).balance).toBe(60);
    expect((await wallet(IDS.customerB)).balance).toBe(0);
    expect((await gifts(IDS.customerB, "received")).items[0].couponStatus).toBe("available");
  });
  it("lets the recipient decline, restores the sender's coupon and permits one original-cost refund", async () => {
    const c = await coupon(),
      g = await send(c.id);
    await respond(g.id, "decline");
    expect((await wallet()).coupons?.[0]).toMatchObject({
      giftPending: false,
      canReturn: true,
      revision: 3,
    });
    expect((await couponAction(c.id, "return", 3)).balance).toBe(100);
    await expect(respond(g.id)).rejects.toThrow(/CONFLICT/);
    expect((await gifts()).items[0]).toMatchObject({
      status: "declined",
      couponStatus: "returned",
    });
  });
  it("allows sender cancellation before acceptance and safely replays the cancellation", async () => {
    const c = await coupon(),
      g = await send(c.id),
      request = req();
    const cancelled = await respond(g.id, "cancel", 1, IDS.customerA, request);
    expect(await respond(g.id, "cancel", 1, IDS.customerA, request)).toEqual(cancelled);
    await expect(respond(g.id)).rejects.toThrow(/CONFLICT/);
    expect((await gifts()).sendableCoupons[0].revision).toBe(3);
    const next = await send(c.id, 3);
    expect(next.id).not.toBe(g.id);
  });
  it("rejects stale sender cancellation after acceptance instead of reversing ownership", async () => {
    const c = await coupon(),
      g = await send(c.id);
    await respond(g.id);
    await expect(respond(g.id, "cancel", 1, IDS.customerA)).rejects.toThrow(/CONFLICT/);
    expect((await wallet(IDS.customerB)).coupons?.[0].id).toBe(c.id);
  });
  it("denies incorrect actor actions, self-gifts and recipients outside the synthetic allowlist", async () => {
    const c = await coupon();
    await expect(send(c.id, 1, IDS.customerA)).rejects.toThrow(/RECIPIENT_UNAVAILABLE/);
    await expect(send(c.id, 1, IDS.tarotist)).rejects.toThrow(/RECIPIENT_UNAVAILABLE/);
    const g = await send(c.id);
    await expect(respond(g.id, "accept", 1, IDS.customerA)).rejects.toThrow(/NOT_FOUND/);
    await expect(respond(g.id, "cancel", 1, IDS.customerB)).rejects.toThrow(/NOT_FOUND/);
    await expect(respond(g.id, "accept", 1, IDS.tarotist)).rejects.toThrow(/UNAVAILABLE/);
    await expect(rpc(IDS.ops, "benefit_gift_admin_dashboard", "1")).rejects.toThrow(/FORBIDDEN/);
  });
  it("rechecks recipient eligibility at acceptance and permits sender recovery after eligibility removal", async () => {
    const c = await coupon(),
      g = await send(c.id);
    await db.exec(`DELETE FROM private.benefit_test_participants WHERE user_id='${IDS.customerB}'`);
    await expect(respond(g.id)).rejects.toThrow(/UNAVAILABLE/);
    expect((await gifts()).recipients).toHaveLength(0);
    await respond(g.id, "cancel", 1, IDS.customerA);
    expect((await couponAction(c.id, "return", 3)).balance).toBe(100);
  });
  it("denies expired gift acceptance and leaves decline/cancellation available", async () => {
    const c = await coupon(),
      g = await send(c.id);
    await db.exec(
      `UPDATE private.benefit_coupons SET expires_at=now()-interval '1 second' WHERE id=${q(c.id)}`,
    );
    await expect(respond(g.id)).rejects.toThrow(/EXPIRED/);
    await respond(g.id, "decline");
    expect((await wallet()).coupons?.[0].canReturn).toBe(true);
  });
  it("keeps request payload binding and exposes only anonymous participant aliases", async () => {
    const c = await coupon(),
      request = req();
    await send(c.id, 1, IDS.customerB, IDS.customerA, request);
    const c2 = await coupon();
    await expect(send(c2.id, 1, IDS.customerB, IDS.customerA, request)).rejects.toThrow(
      /REQUEST_CONFLICT/,
    );
    const data = await gifts(IDS.customerB, "received");
    expect(data.recipients).toEqual([
      { id: IDS.customerA, alias: expect.stringMatching(/^시험 회원 [a-f0-9]{8}$/) },
    ]);
    expect(JSON.stringify(data)).not.toMatch(/email|phone|display_name|sender_id|recipient_id/);
    expect(data.items[0].events.map((e) => e.action)).toEqual(["sent"]);
  });
  it("records exact administrator audit subjects while denying direct table and anonymous access", async () => {
    const c = await coupon(),
      g = await send(c.id);
    await respond(g.id);
    const audit = await rpc<GiftAdminDashboard>(IDS.admin, "benefit_gift_admin_dashboard", "1");
    expect(audit.items[0]).toMatchObject({
      giftId: g.id,
      couponId: c.id,
      senderId: IDS.customerA,
      recipientId: IDS.customerB,
      actorId: IDS.customerB,
      action: "accepted",
      status: "accepted",
    });
    for (const actor of [IDS.customerA, IDS.customerB, IDS.admin])
      for (const table of ["benefit_gifts", "benefit_gift_events"])
        await expect(asUser(db, actor, `DELETE FROM private.${table}`)).rejects.toThrow(
          /permission denied/,
        );
    await expect(rpc(null, "benefit_gift_dashboard", "'received',1")).rejects.toThrow(
      /permission denied/,
    );
    const rights = await db.query<{ allowed: boolean }>(
      "SELECT has_function_privilege('service_role','public.benefit_gift_send(uuid,uuid,integer,uuid)','EXECUTE') allowed",
    );
    expect(rights.rows[0].allowed).toBe(false);
  });
  it("keeps original issuance quota after gifting and does not count received gifts as recipient issuance", async () => {
    const c = await coupon({ perUserLimit: 1 });
    const policyId = (await wallet()).policy!.id;
    const g = await send(c.id);
    await respond(g.id);
    expect((await wallet()).myPolicyIssued).toBe(1);
    expect((await wallet(IDS.customerB)).myPolicyIssued).toBe(0);
    await expect(rpc(IDS.customerA, "benefit_exchange", `${q(policyId)},${req()}`)).rejects.toThrow(
      /BENEFIT_LIMIT/,
    );
    await rpc(IDS.customerB, "benefit_attend", req());
    await rpc(IDS.customerB, "benefit_exchange", `${q(policyId)},${req()}`);
    expect((await wallet(IDS.customerB)).myPolicyIssued).toBe(1);
    expect((await wallet(IDS.customerB)).coupons).toHaveLength(2);
  });
});
