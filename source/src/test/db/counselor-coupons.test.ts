// Ephemeral SQL subset; Auth substitutes and clock-boundary fixtures, not live proof.
import { randomUUID } from "node:crypto";
import { beforeEach, afterEach, describe, it, expect } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createBookingDb, IDS, migrationSql } from "./booking-db";
import type {
  CouponOffer,
  CouponOfferPage,
  CouponQuote,
  QuoteDashboard,
} from "@/lib/counselor-coupons";
import type { BenefitDashboard, BenefitExchangeResult, BenefitCouponResult } from "@/lib/benefits";
let db: PGlite;
const q = (v: string) => `'${v.replaceAll("'", "''")}'`,
  req = () => q(randomUUID());
async function rpc<T>(user: string | null, name: string, args = ""): Promise<T> {
  return (
    (await asUser(db, user, `SELECT public.${name}(${args}) result`)).rows[0] as { result: T }
  ).result;
}
const wallet = (user = IDS.customerA) => rpc<BenefitDashboard>(user, "benefit_dashboard", "1");
const issue = (p: string, user = IDS.customerA, request = req()) =>
  rpc<BenefitExchangeResult>(user, "benefit_exchange", `${q(p)},${request}`);
const quote = (coupon: string, counselor = IDS.tarotistId, user = IDS.customerA, request = req()) =>
  rpc<CouponQuote>(
    user,
    "coupon_quote_create",
    `${q(coupon)},${q(counselor)},'booking_30',1,${request}`,
  );
const action = (v: CouponQuote, kind = "accept", user = IDS.customerA, request = req()) =>
  rpc<CouponQuote>(user, "coupon_quote_action", `${q(v.id)},${q(kind)},${v.revision},${request}`);
async function offer(overrides = {}, counselor = IDS.tarotistId, publish = true) {
  const policy = {
    title: "상담사 합성 쿠폰",
    attendancePoints: 1,
    couponCost: 10,
    totalStock: 3,
    perUserLimit: 2,
    validDays: 7,
    ...overrides,
  };
  const item = await rpc<CouponOffer>(
    IDS.admin,
    "counselor_coupon_create",
    `${q(counselor)},${q(JSON.stringify(policy))}::jsonb,100,now()-interval '1 hour',now()+interval '1 day','합성 정책',${req()}`,
  );
  return publish
    ? rpc<CouponOffer>(
        IDS.admin,
        "counselor_coupon_publish",
        `${q(item.policyId)},true,1,'합성 게시',${req()}`,
      )
    : item;
}
beforeEach(async () => {
  db = await createBookingDb();
  for (const file of [
    "20261026010000_payment_sandbox.sql",
    "20261026020000_availability_customer_blocks.sql",
    "20261026030000_reviews_presence_rankings.sql",
    "20261027010000_rank_cache_safeupdate.sql",
    "20261027020000_reference_catalog.sql",
    "20261027030000_reference_support.sql",
    "20261027040000_reference_support_guards.sql",
    "20261029010000_reference_benefits_ledger.sql",
    "20261029040000_reference_benefit_gifts.sql",
  ])
    await db.exec(migrationSql(file));
  // Only the unrelated flash projection dependency is stubbed. Flash integration has its own suite.
  await db.exec(
    "CREATE FUNCTION private.trial_flash_public_rows(uuid) RETURNS TABLE(card jsonb,phase text,ends_at timestamptz,id uuid) LANGUAGE sql AS $$SELECT NULL::jsonb,NULL::text,NULL::timestamptz,NULL::uuid WHERE false$$",
  );
  await db.exec(migrationSql("20261030040000_reference_counselor_coupons.sql"));
  await db.exec(
    `UPDATE private.benefit_settings SET allow_test=true;INSERT INTO private.benefit_test_participants VALUES('${IDS.customerA}'),('${IDS.customerB}');INSERT INTO private.benefit_wallets(user_id,balance) VALUES('${IDS.customerA}',100),('${IDS.customerB}',100);`,
  );
}, 60000);
afterEach(async () => {
  await db?.close();
});
describe("counselor coupon targets and server-only trial quotes", () => {
  it("publishes multiple counselor targets without changing global policy or exposing drafts", async () => {
    const draft = await offer({}, IDS.tarotistId, false);
    expect((await rpc<CouponOfferPage>(null, "counselor_coupon_list")).items).toHaveLength(0);
    for (const role of [IDS.customerA, IDS.tarotist, IDS.ops])
      await expect(
        rpc(role, "counselor_coupon_publish", `${q(draft.policyId)},true,1,'forged',${req()}`),
      ).rejects.toThrow(/SUPPORT_FORBIDDEN/);
    await offer();
    await offer({}, IDS.otherTarotistId);
    const page = await rpc<CouponOfferPage>(null, "counselor_coupon_list");
    expect(page.items).toHaveLength(2);
    expect(JSON.stringify(page)).not.toMatch(/ownerId|actorId|createdBy/);
    expect(
      (
        await db.query<{ active_policy: string | null }>(
          "SELECT active_policy FROM private.benefit_settings",
        )
      ).rows[0].active_policy,
    ).toBeNull();
    const list = await rpc<{ items: { coupon: CouponOffer }[]; total: number }>(
      null,
      "list_catalog_counselors",
      `'{"coupons":true}'::jsonb`,
    );
    expect(list.total).toBe(2);
    expect(list.items.every((x) => x.coupon.testMode)).toBe(true);
  });
  it("uses the existing wallet, coupon and gift-aware dashboard and replays one exchange exactly", async () => {
    const o = await offer(),
      request = req(),
      c = await issue(o.policyId, IDS.customerA, request);
    expect(await issue(o.policyId, IDS.customerA, request)).toEqual(c);
    const current = await wallet();
    expect(current.balance).toBe(90);
    expect(current.coupons).toHaveLength(1);
    expect(current.coupons![0]).toMatchObject({
      id: c.id,
      policyId: o.policyId,
      targeted: true,
      status: "available",
    });
    expect(
      (
        await db.query<{ n: number }>(
          "SELECT count(*)::int n FROM private.benefit_events WHERE kind='exchange'",
        )
      ).rows[0].n,
    ).toBe(1);
  });
  it("validates caller, counselor, single product and quantity before server price calculation", async () => {
    const o = await offer(),
      c = await issue(o.policyId);
    await expect(quote(c.id, IDS.tarotistId, IDS.customerB)).rejects.toThrow(/COUPON_NOT_FOUND/);
    await expect(quote(c.id, IDS.otherTarotistId)).rejects.toThrow(/COUPON_TARGET_UNAVAILABLE/);
    for (const args of ["'booking_30',2", "'other',1"])
      await expect(
        rpc(
          IDS.customerA,
          "coupon_quote_create",
          `${q(c.id)},${q(IDS.tarotistId)},${args},${req()}`,
        ),
      ).rejects.toThrow(/COUPON_INVALID/);
    const value = await quote(c.id);
    expect(value).toMatchObject({
      baseAmount: o.referencePrice,
      discountAmount: 100,
      finalAmount: o.referencePrice - 100,
      quantity: 1,
      productCode: "booking_30",
      testMode: true,
      status: "quoted",
    });
    expect((await quote(c.id)).id).toBe(value.id);
    await expect(
      rpc(IDS.customerA, "benefit_coupon_action", `${q(c.id)},'use',1,${req()}`),
    ).rejects.toThrow(/COUPON_QUOTE_REQUIRED/);
  });
  it("applies and cancels exactly one coupon without booking/payment mutation or generic undo bypass", async () => {
    const before = (await db.query("SELECT to_jsonb(b) row FROM public.bookings b ORDER BY id"))
      .rows;
    const o = await offer(),
      c = await issue(o.policyId),
      v = await quote(c.id),
      request = req(),
      accepted = await action(v, "accept", IDS.customerA, request);
    expect(accepted.status).toBe("accepted");
    expect(await action(v, "accept", IDS.customerA, request)).toEqual(accepted);
    expect((await wallet()).coupons![0]).toMatchObject({ status: "used", revision: 2 });
    await expect(
      rpc(IDS.customerA, "benefit_coupon_action", `${q(c.id)},'undo_use',2,${req()}`),
    ).rejects.toThrow(/COUPON_QUOTE_REQUIRED/);
    await expect(action(v)).rejects.toThrow(/COUPON_CONFLICT/);
    const cancelled = await action(accepted, "cancel");
    expect(cancelled.status).toBe("cancelled");
    expect((await wallet()).coupons![0]).toMatchObject({ status: "available", revision: 3 });
    expect((await wallet()).balance).toBe(90);
    expect(
      (await db.query("SELECT to_jsonb(b) row FROM public.bookings b ORDER BY id")).rows,
    ).toEqual(before);
  });
  it("prevents pending gift spending and permits only the receiving owner after acceptance", async () => {
    const o = await offer(),
      c = await issue(o.policyId),
      v = await quote(c.id);
    const gift = await rpc<{ id: string; revision: number }>(
      IDS.customerA,
      "benefit_gift_send",
      `${q(c.id)},${q(IDS.customerB)},1,${req()}`,
    );
    await expect(action(v)).rejects.toThrow(/COUPON_UNUSABLE|GIFT_PENDING/);
    await rpc(
      IDS.customerB,
      "benefit_gift_respond",
      `${q(gift.id)},'accept',${gift.revision},${req()}`,
    );
    await expect(action(v, "cancel")).rejects.toThrow(/COUPON_NOT_FOUND/);
    const received = await quote(c.id, IDS.tarotistId, IDS.customerB);
    expect(received.id).not.toBe(v.id);
    expect((await action(received, "accept", IDS.customerB)).status).toBe("accepted");
    expect((await wallet(IDS.customerB)).coupons![0].giftReceived).toBe(true);
  });
  it("keeps lifetime issuance limits after refund and rejects hidden or repriced targets", async () => {
    const o = await offer({ perUserLimit: 1 }),
      c = await issue(o.policyId),
      v = await quote(c.id);
    await rpc<BenefitCouponResult>(
      IDS.customerA,
      "benefit_coupon_action",
      `${q(c.id)},'return',1,${req()}`,
    );
    await expect(issue(o.policyId)).rejects.toThrow(/BENEFIT_LIMIT/);
    await expect(action(v)).rejects.toThrow(/COUPON_UNUSABLE/);
    await db.query("UPDATE public.tarotists SET price_30min=price_30min+1 WHERE id=$1", [
      IDS.tarotistId,
    ]);
    expect((await rpc<CouponOfferPage>(null, "counselor_coupon_list")).items).toHaveLength(0);
    await expect(issue(o.policyId, IDS.customerB)).rejects.toThrow(/COUPON_TARGET_UNAVAILABLE/);
  });
  it("evaluates expiry from server time and preserves the original expiry when cancelling use", async () => {
    const o = await offer(),
      c = await issue(o.policyId),
      v = await quote(c.id),
      accepted = await action(v);
    // Deliberate in-memory boundary fixture, not natural elapsed-time evidence.
    await db.query(
      "UPDATE private.benefit_coupons SET expires_at=now()-interval '1 second' WHERE id=$1",
      [c.id],
    );
    await action(accepted, "cancel");
    expect((await wallet()).coupons![0].status).toBe("expired");
    await expect(quote(c.id)).rejects.toThrow(/COUPON_UNUSABLE/);
    const d = await rpc<QuoteDashboard>(IDS.customerB, "coupon_quote_dashboard");
    expect(d.quotes).toHaveLength(0);
  });
});
