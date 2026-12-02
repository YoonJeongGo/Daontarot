// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import {
  assertGiftRunMoneyUnchanged,
  reconcileGiftCheckpoint,
  validateGiftLedger,
  readOwnedCouponLedgerEvidence,
  type GiftLedgerEvent,
  type GiftLedgerSnapshot,
} from "../../scripts/e2e/benefit-gifts-ledger.mjs";

function fixture() {
  const owners = { customer_a: "a", customer_b: "b" };
  const runId: string = "2026-10-29T15-26-59-809Z";
  const createdAt = "2026-10-29T15:27:00.000Z";
  const event = (
    id: string,
    ownerId: string,
    points: number,
    balanceAfter: number,
  ): GiftLedgerEvent => ({
    id,
    actorId: ownerId,
    ownerId,
    kind: "attendance",
    policyId: "policy",
    couponId: null,
    points,
    balanceAfter,
    createdAt,
    kstDay: "2026-10-30",
    policyAttendancePoints: 100,
  });
  const events = [
    event("1", "a", 100, 100),
    event("2", "b", 100, 100),
    { ...event("3", "a", -40, 60), kind: "exchange", couponId: "gift" },
    event("4", "a", 100, 160),
    event("5", "b", 100, 200),
  ];
  const snapshot = {
    wallets: [
      { userId: "a", balance: 160 },
      { userId: "b", balance: 200 },
    ],
    events,
    attendance: ["a", "b"].map((userId) => ({
      userId,
      day: "2026-10-30",
      policyId: "policy",
      points: 100,
      createdAt,
    })),
  };
  const common = { day: "2026-10-30", runId, sourceFingerprint: "original-fingerprint" };
  const attendanceProofs = {
    "2026-10-30:customer_a": { ...common, viaApplication: true },
    "2026-10-30:customer_b": { ...common, request1: "one", request2: "two", winnerRequest: "two" },
  };
  const step = (name: string, role: string) => ({
    name,
    role,
    status: "PASS",
    startedAt: "2026-10-29T15:26:59.000Z",
    finishedAt: "2026-10-29T15:27:01.000Z",
  });
  const receipts = {
    [runId]: {
      runId,
      sourceFingerprint: "original-fingerprint",
      status: "FAIL",
      sourceStable: false,
      freshIdentityChecks: ["customer_a", "customer_b"].map((role) => ({
        role,
        purpose: "login",
        matched: true,
      })),
      checks: [
        step("benefit_customer_menu_attendance_application_credit_or_owned_resume", "customer_a"),
        step("benefit_first_attendance_concurrent_requests_or_owned_same_day_replay", "customer_b"),
      ],
      benefits: {
        day: "2026-10-30",
        syntheticOnly: true,
        policyIds: { flow: "policy" },
        applicationMutations: [
          { label: "customer_attend", role: "customer_a", responseStatus: 200 },
        ],
        attendanceConcurrency: { newCreditThisRun: true, success: 1, denied: 1 },
      },
    },
  };
  return {
    snapshot,
    owners,
    checkpoint: { customer_a: 60, customer_b: 100 },
    couponId: "gift",
    policyId: "policy",
    attendanceProofs,
    receipts,
    runId,
  };
}

describe("gift historical checkpoint and current-run money invariants", () => {
  it("reconciles only proven later attendance while preserving the original checkpoint", () => {
    const f = fixture(),
      original = structuredClone(f.checkpoint);
    const result = reconcileGiftCheckpoint(f);
    expect(f.checkpoint).toEqual(original);
    expect(result.historicalCheckpoint).toEqual({ customer_a: 60, customer_b: 100 });
    expect(result.balances).toEqual({ customer_a: 160, customer_b: 200 });
    expect(result.adjustments).toHaveLength(2);
    expect(result.adjustments[0]).toMatchObject({ receiptStatus: "FAIL", sourceStable: false });
    expect(result.adjustments[0].scope).toContain("not an overall integration PASS");
  });
  it("rejects replacing the original checkpoint with today's balance", () => {
    const f = fixture();
    f.checkpoint.customer_a = 160;
    expect(() => reconcileGiftCheckpoint(f)).toThrow("GIFT_ORIGINAL_CHECKPOINT_MISMATCH");
  });
  it("rejects attendance without its owned actual execution receipt", () => {
    const f = fixture();
    delete f.receipts[f.runId];
    expect(() => reconcileGiftCheckpoint(f)).toThrow("GIFT_OWNED_ATTENDANCE_RECEIPT_REQUIRED");
  });
  it("rejects a matching amount from an unrelated return event", () => {
    const f = fixture();
    f.snapshot.events[3].kind = "return";
    expect(() => reconcileGiftCheckpoint(f)).toThrow("GIFT_UNOWNED_POST_CHECKPOINT_MONEY_EVENT");
  });
  it.each(["actor", "policy", "day", "receipt-source", "step-status", "application-proof"])(
    "rejects forged attendance provenance: %s",
    (kind) => {
      const f = fixture();
      if (kind === "actor") f.snapshot.events[3].actorId = "stranger";
      if (kind === "policy") f.snapshot.events[3].policyId = "other-policy";
      if (kind === "day") f.snapshot.events[3].kstDay = "2026-10-31";
      if (kind === "receipt-source") f.receipts[f.runId].sourceFingerprint = "other";
      if (kind === "step-status") f.receipts[f.runId].checks[0].status = "FAIL";
      if (kind === "application-proof") f.receipts[f.runId].benefits.applicationMutations = [];
      expect(() => reconcileGiftCheckpoint(f)).toThrow(/GIFT_/);
    },
  );
  it("rejects a duplicate same-day attendance credit even when balance arithmetic matches", () => {
    const f = fixture();
    f.snapshot.events.push({ ...f.snapshot.events[3], id: "6", balanceAfter: 260 });
    f.snapshot.wallets[0].balance = 260;
    expect(() => reconcileGiftCheckpoint(f)).toThrow("GIFT_DUPLICATE_ATTENDANCE_CREDIT");
  });
  it("rejects direct wallet changes that have no matching event", () => {
    const f = fixture();
    f.snapshot.wallets[0].balance++;
    expect(() => validateGiftLedger(f.snapshot, f.owners)).toThrow("GIFT_WALLET_LEDGER_MISMATCH");
  });
  it("allows no money changes during a resumed gift run", () => {
    const f = fixture();
    expect(
      assertGiftRunMoneyUnchanged({
        before: f.snapshot,
        after: structuredClone(f.snapshot),
        owners: f.owners,
      }),
    ).toMatchObject({ giftPointDelta: { customer_a: 0, customer_b: 0 }, newMoneyEvents: [] });
  });
  it("rejects offsetting exchange/refund changes even when final balances are unchanged", () => {
    const f = fixture(),
      after = structuredClone(f.snapshot);
    after.events.push(
      {
        ...after.events[3],
        id: "6",
        kind: "exchange",
        points: -40,
        balanceAfter: 120,
        couponId: "other",
      },
      {
        ...after.events[3],
        id: "7",
        kind: "return",
        points: 40,
        balanceAfter: 160,
        couponId: "other",
      },
    );
    expect(() =>
      assertGiftRunMoneyUnchanged({ before: f.snapshot, after, owners: f.owners }),
    ).toThrow("GIFT_RUN_UNEXPECTED_MONEY_EVENT");
  });
  it("rejects newly occurring attendance during the gift run", () => {
    const f = fixture(),
      after = structuredClone(f.snapshot);
    after.events.push({ ...after.events[3], id: "6", balanceAfter: 260 });
    after.wallets[0].balance = 260;
    expect(() =>
      assertGiftRunMoneyUnchanged({ before: f.snapshot, after, owners: f.owners }),
    ).toThrow("GIFT_RUN_UNEXPECTED_MONEY_EVENT");
  });
  it("permits only the single planned initial coupon exchange, separating its cost from gifts", () => {
    const f = fixture(),
      before = structuredClone(f.snapshot),
      after = structuredClone(f.snapshot);
    after.events.push({
      ...after.events[3],
      id: "6",
      kind: "exchange",
      couponId: "new-gift",
      points: -40,
      balanceAfter: 120,
    });
    after.wallets[0].balance = 120;
    expect(
      assertGiftRunMoneyUnchanged({
        before,
        after,
        owners: f.owners,
        allowedExchangeCouponId: "new-gift",
      }),
    ).toMatchObject({
      allowedInitialExchangePoints: -40,
      giftPointDelta: { customer_a: 0, customer_b: 0 },
    });
    expect(() =>
      assertGiftRunMoneyUnchanged({
        before,
        after,
        owners: f.owners,
        allowedExchangeCouponId: "wrong",
      }),
    ).toThrow("GIFT_RUN_UNEXPECTED_MONEY_EVENT");
  });
});

const checksum = (value: string) => createHash("sha256").update(value).digest("hex");
function couponPairFixture() {
  const f = fixture(),
    snapshot: GiftLedgerSnapshot = f.snapshot;
  const times = ["2026-10-30T12:35:52.931Z", "2026-10-30T12:46:55.762Z"];
  const ids = ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"];
  const runs = ["claim-run", "return-run"],
    labels = ["coupon-claim", "coupon-return"];
  const nodes = (value: unknown): unknown =>
    typeof value === "string"
      ? { t: 1, s: value }
      : typeof value === "number"
        ? { t: 0, s: value }
        : {
            t: 10,
            p: { k: Object.keys(value as object), v: Object.values(value as object).map(nodes) },
          };
  const requests = [
    { policyId: "coupon-policy", requestId: ids[0] },
    { id: "owned-coupon", action: "return", expectedRevision: 5, requestId: ids[1] },
  ];
  const bodies = requests.map((data) => JSON.stringify({ t: nodes({ data }) }));
  const events = times.map((createdAt, i) => ({
    ...snapshot.events[3],
    id: String(i + 6),
    createdAt,
    kind: i === 0 ? "exchange" : "return",
    policyId: "coupon-policy",
    couponId: "owned-coupon",
    points: i === 0 ? -1 : 1,
    balanceAfter: i === 0 ? 159 : 160,
  }));
  snapshot.events.push(...events);
  snapshot.requests = requests.map((data, i) => ({
    actorId: "a",
    requestId: ids[i],
    operation: i === 0 ? "benefit_exchange" : "benefit_coupon_action",
    payload:
      i === 0
        ? { policyId: "coupon-policy" }
        : { id: "owned-coupon", action: "return", revision: 5 },
    response: { id: "owned-coupon", balance: i === 0 ? 159 : 160 },
    createdAt: times[i],
  }));
  const receipts = runs.map((runId, i) => ({
    runId,
    sourceFingerprint: "owned-fingerprint",
    sourceFingerprintAfter: "owned-fingerprint",
    sourceStable: true,
    finishedAt: times[i],
    status: i === 0 ? "FAIL" : "PASS",
    productionWrites: 0,
    providerApiCalls: 0,
    externalWebhookReceipts: 0,
    freshIdentityChecks: [{ role: "customer_a", purpose: "login", matched: true }],
    checks: [
      {
        name:
          i === 0
            ? "coupon_customer_real_application_claim_existing_wallet_and_quote"
            : "coupon_owned_cleanup_preserves_audit_balance_old_bookings_and_policy",
        status: "PASS",
        startedAt: new Date(Date.parse(times[i]) - 1000).toISOString(),
        finishedAt: new Date(Date.parse(times[i]) + 1000).toISOString(),
      },
    ],
    coupons: {
      globalPolicyPreserved: true,
      existingBookingsPreserved: true,
      applicationMutations: [
        {
          label: labels[i],
          role: "customer_a",
          responseStatus: 200,
          requestBodySha256: checksum(bodies[i]),
        },
      ],
    },
  }));
  const state = {
    schemaVersion: 1,
    syntheticOnly: true,
    completed: true,
    ownerId: "a",
    policyId: "coupon-policy",
    couponId: "owned-coupon",
    attempts: runs.map((runId, i) => ({
      runId,
      sourceFingerprint: "owned-fingerprint",
      appRequests: [{ label: labels[i], body: bodies[i] }],
    })),
  };
  const pinned = (value: unknown) => {
    const text = JSON.stringify(value);
    return { text, sha256: checksum(text) };
  };
  const bundle = {
    ownedState: pinned(state),
    claimReceipt: pinned(receipts[0]),
    returnReceipt: pinned(receipts[1]),
    eventPins: events.map((e) => ({ id: e.id, sha256: checksum(JSON.stringify(e)) })),
  };
  return { ...f, snapshot, bundle, state, couponReceipts: receipts, pinned };
}
describe("pinned counselor coupon pair beside an immutable gift checkpoint", () => {
  it("accepts exactly proven original -1/+1 and preserves gift balances/checkpoint without claiming the failed original run passed", () => {
    const f = couponPairFixture(),
      original = structuredClone(f.checkpoint);
    const result = reconcileGiftCheckpoint({
      ...f,
      ownedCouponEvidence: readOwnedCouponLedgerEvidence(f.bundle),
    });
    expect(f.checkpoint).toEqual(original);
    expect(result.balances).toEqual({ customer_a: 160, customer_b: 200 });
    expect(result.adjustments.filter((a) => a.kind)).toEqual([
      expect.objectContaining({ kind: "exchange", points: -1, receiptStatus: "FAIL" }),
      expect.objectContaining({ kind: "return", points: 1, receiptStatus: "PASS" }),
    ]);
    expect(
      assertGiftRunMoneyUnchanged({
        before: f.snapshot,
        after: structuredClone(f.snapshot),
        owners: f.owners,
      }).newMoneyEvents,
    ).toEqual([]);
  });
  it("keeps unknown post-checkpoint coupons rejected without explicit proof", () => {
    expect(() => reconcileGiftCheckpoint(couponPairFixture())).toThrow(
      "GIFT_UNOWNED_POST_CHECKPOINT_MONEY_EVENT",
    );
  });
  it.each([
    "file-hash",
    "application-hash",
    "owner",
    "policy",
    "step-time",
    "step-status",
    "event-pin",
    "request-row",
    "extra-event",
  ])("rejects changed provenance: %s", (kind) => {
    const f = couponPairFixture();
    if (kind === "file-hash") f.bundle.claimReceipt.sha256 = "0".repeat(64);
    if (kind === "application-hash") {
      f.couponReceipts[0].coupons.applicationMutations[0].requestBodySha256 = "0".repeat(64);
      f.bundle.claimReceipt = f.pinned(f.couponReceipts[0]);
    }
    if (kind === "owner") {
      f.state.ownerId = "b";
      f.bundle.ownedState = f.pinned(f.state);
    }
    if (kind === "policy") {
      f.snapshot.events[5].policyId = "other-policy";
      f.bundle.eventPins[0].sha256 = checksum(JSON.stringify(f.snapshot.events[5]));
    }
    if (kind === "step-time") {
      f.couponReceipts[0].checks[0].finishedAt = "2026-10-30T12:00:00.000Z";
      f.bundle.claimReceipt = f.pinned(f.couponReceipts[0]);
    }
    if (kind === "step-status") {
      f.couponReceipts[0].checks[0].status = "FAIL";
      f.bundle.claimReceipt = f.pinned(f.couponReceipts[0]);
    }
    if (kind === "event-pin") f.bundle.eventPins[0].sha256 = "0".repeat(64);
    if (kind === "request-row") f.snapshot.requests![0].response.balance = 999;
    if (kind === "extra-event")
      f.snapshot.events.push({ ...f.snapshot.events[5], id: "8", points: 0 });
    if (kind === "extra-event") {
      f.snapshot.events[7].points = -1;
      f.snapshot.events[7].balanceAfter = 159;
      f.snapshot.wallets[0].balance = 159;
    }
    expect(() =>
      reconcileGiftCheckpoint({
        ...f,
        ownedCouponEvidence: readOwnedCouponLedgerEvidence(f.bundle),
      }),
    ).toThrow(/GIFT_/);
  });
  it("rejects a different offsetting amount even when the entire balance chain still matches", () => {
    const f = couponPairFixture();
    f.snapshot.events[5].points = -2;
    f.snapshot.events[5].balanceAfter = 158;
    f.snapshot.events[6].points = 2;
    f.bundle.eventPins = f.snapshot.events
      .slice(5)
      .map((e) => ({ id: e.id, sha256: checksum(JSON.stringify(e)) }));
    expect(() =>
      reconcileGiftCheckpoint({
        ...f,
        ownedCouponEvidence: readOwnedCouponLedgerEvidence(f.bundle),
      }),
    ).toThrow("GIFT_COUPON_EVENT_PIN_MISMATCH");
  });
});
