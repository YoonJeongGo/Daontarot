// Read-only proof reconciliation. Historical gift checkpoints never change.
import { createHash } from "node:crypto";
const sha = (value) => createHash("sha256").update(value).digest("hex");
const ensure = (value, code) => {
  if (!value) throw Object.assign(new Error(code), { safeCode: code });
};
const pair = (snapshot, owners) =>
  Object.fromEntries(
    Object.entries(owners).map(([role, owner]) => [
      role,
      snapshot.wallets.find((w) => w.userId === owner)?.balance ?? 0,
    ]),
  );
const eventId = (event) => BigInt(event.id);

// An explicitly pinned, already-completed counselor-coupon pair can coexist with
// an older gift checkpoint. This is not an arbitrary event/policy allowlist.
export function readOwnedCouponLedgerEvidence(bundle) {
  const parsed = {};
  for (const key of ["ownedState", "claimReceipt", "returnReceipt"]) {
    const file = bundle?.[key];
    ensure(
      typeof file?.text === "string" &&
        /^[a-f0-9]{64}$/.test(file.sha256 || "") &&
        sha(file.text) === file.sha256,
      "GIFT_COUPON_EVIDENCE_HASH_MISMATCH",
    );
    parsed[key] = JSON.parse(file.text);
  }
  const state = parsed.ownedState;
  ensure(
    state.schemaVersion === 1 && state.syntheticOnly === true && state.completed === true,
    "GIFT_COUPON_COMPLETED_OWNED_STATE_REQUIRED",
  );
  const decode = (n) => {
    if (n?.t === 1 && typeof n.s === "string") return n.s;
    if (n?.t === 0 && Number.isFinite(n.s)) return n.s;
    ensure(
      n?.t === 10 &&
        Array.isArray(n.p?.k) &&
        Array.isArray(n.p?.v) &&
        n.p.k.length === n.p.v.length &&
        n.p.k.every(
          (k) => typeof k === "string" && !["__proto__", "constructor", "prototype"].includes(k),
        ),
      "GIFT_COUPON_REQUEST_SHAPE_INVALID",
    );
    return Object.fromEntries(n.p.k.map((k, i) => [k, decode(n.p.v[i])]));
  };
  const steps = [
    [
      "exchange",
      "claimReceipt",
      "coupon-claim",
      "coupon_customer_real_application_claim_existing_wallet_and_quote",
    ],
    [
      "return",
      "returnReceipt",
      "coupon-return",
      "coupon_owned_cleanup_preserves_audit_balance_old_bookings_and_policy",
    ],
  ].map(([kind, key, label, stepName]) => {
    const receipt = parsed[key],
      attempt = state.attempts?.find((a) => a.runId === receipt.runId);
    const captures = attempt?.appRequests?.filter((r) => r.label === label) || [];
    const checks = receipt.checks?.filter((c) => c.name === stepName && c.status === "PASS") || [];
    ensure(
      receipt.finishedAt &&
        receipt.sourceStable === true &&
        receipt.sourceFingerprint === receipt.sourceFingerprintAfter &&
        attempt?.sourceFingerprint === receipt.sourceFingerprint &&
        captures.length === 1 &&
        checks.length === 1 &&
        receipt.freshIdentityChecks?.some(
          (c) => c.role === "customer_a" && c.purpose === "login" && c.matched === true,
        ) &&
        receipt.productionWrites === 0 &&
        receipt.providerApiCalls === 0 &&
        receipt.externalWebhookReceipts === 0 &&
        receipt.coupons?.globalPolicyPreserved === true &&
        receipt.coupons?.existingBookingsPreserved === true,
      "GIFT_COUPON_OWNED_RECEIPT_REQUIRED",
    );
    const capture = captures[0],
      requestHash = sha(capture.body);
    ensure(
      receipt.coupons.applicationMutations?.some(
        (m) =>
          m.label === label &&
          m.role === "customer_a" &&
          m.responseStatus === 200 &&
          m.requestBodySha256 === requestHash,
      ),
      "GIFT_COUPON_APPLICATION_HASH_REQUIRED",
    );
    const data = decode(JSON.parse(capture.body).t).data;
    ensure(
      data &&
        /^[a-f0-9-]{36}$/i.test(data.requestId || "") &&
        (kind === "exchange"
          ? data.policyId === state.policyId && Object.keys(data).length === 2
          : data.id === state.couponId &&
            data.action === "return" &&
            Number.isInteger(data.expectedRevision) &&
            Object.keys(data).length === 4),
      "GIFT_COUPON_REQUEST_TARGET_MISMATCH",
    );
    return { kind, receipt, step: checks[0], data, requestHash };
  });
  ensure(
    steps[0].receipt.runId !== steps[1].receipt.runId &&
      steps[0].data.requestId !== steps[1].data.requestId,
    "GIFT_COUPON_DISTINCT_ORIGINAL_REQUESTS_REQUIRED",
  );
  return { state, steps, eventPins: bundle.eventPins };
}

function ownedCouponAdjustments({ snapshot, owners, policyId, couponId, evidence, exchange }) {
  if (!evidence) return [];
  const { state, steps, eventPins } = evidence;
  ensure(
    state.ownerId === owners.customer_a &&
      state.policyId !== policyId &&
      state.couponId !== couponId &&
      Array.isArray(eventPins) &&
      eventPins.length === 2 &&
      new Set(eventPins.map((e) => e.id)).size === 2,
    "GIFT_COUPON_DISTINCT_OWNED_TARGET_REQUIRED",
  );
  const events = snapshot.events.filter((e) => e.couponId === state.couponId && e.points !== 0);
  ensure(events.length === 2, "GIFT_COUPON_EXACT_PAIR_REQUIRED");
  const ordered = events.toSorted((a, b) => (eventId(a) < eventId(b) ? -1 : 1));
  return ordered.map((event, index) => {
    const proof = steps[index],
      pin = eventPins.find((p) => String(p.id) === String(event.id));
    ensure(
      eventId(event) > eventId(exchange) &&
        event.kind === proof.kind &&
        event.ownerId === state.ownerId &&
        event.actorId === state.ownerId &&
        event.policyId === state.policyId &&
        event.points === (index === 0 ? -1 : 1) &&
        pin?.sha256 === sha(JSON.stringify(event)),
      "GIFT_COUPON_EVENT_PIN_MISMATCH",
    );
    const when = Date.parse(event.createdAt);
    ensure(
      Number.isFinite(when) &&
        when >= Date.parse(proof.step.startedAt) &&
        when <= Date.parse(proof.step.finishedAt),
      "GIFT_COUPON_EVENT_TIME_MISMATCH",
    );
    const requests =
      snapshot.requests?.filter(
        (r) => r.requestId === proof.data.requestId && r.actorId === state.ownerId,
      ) || [];
    const request = requests[0];
    ensure(
      requests.length === 1 &&
        Date.parse(request.createdAt) === when &&
        request.response?.id === state.couponId &&
        request.response.balance === event.balanceAfter &&
        (index === 0
          ? request.operation === "benefit_exchange" && request.payload?.policyId === state.policyId
          : request.operation === "benefit_coupon_action" &&
            request.payload?.id === state.couponId &&
            request.payload.action === "return" &&
            request.payload.revision === proof.data.expectedRevision),
      "GIFT_COUPON_DATABASE_REQUEST_MISMATCH",
    );
    return {
      role: "customer_a",
      eventId: event.id,
      points: event.points,
      kind: event.kind,
      runId: proof.receipt.runId,
      sourceFingerprint: proof.receipt.sourceFingerprint,
      receiptStatus: proof.receipt.status,
      sourceStable: proof.receipt.sourceStable,
      scope:
        "Pinned original counselor-coupon exchange/return pair only; not a new gift write or overall historical PASS",
    };
  });
}
export function validateGiftLedger(snapshot, owners) {
  const balances = pair(snapshot, owners),
    ids = new Set();
  for (const event of snapshot.events) {
    ensure(
      /^\d+$/.test(String(event.id)) && !ids.has(String(event.id)),
      "GIFT_LEDGER_DUPLICATE_ID",
    );
    ids.add(String(event.id));
    ensure(Number.isSafeInteger(event.points), "GIFT_LEDGER_INVALID_POINTS");
  }
  for (const [role, owner] of Object.entries(owners)) {
    let sum = 0;
    const events = snapshot.events
      .filter((e) => e.ownerId === owner)
      .sort((a, b) => (eventId(a) < eventId(b) ? -1 : 1));
    for (const event of events) {
      sum += event.points;
      ensure(sum >= 0 && event.balanceAfter === sum, "GIFT_LEDGER_BALANCE_CHAIN_MISMATCH");
    }
    ensure(
      Number.isSafeInteger(balances[role]) && balances[role] === sum,
      "GIFT_WALLET_LEDGER_MISMATCH",
    );
  }
  return balances;
}

export function reconcileGiftCheckpoint({
  snapshot,
  owners,
  checkpoint,
  couponId,
  policyId,
  attendanceProofs,
  receipts,
  ownedCouponEvidence,
}) {
  const balances = validateGiftLedger(snapshot, owners);
  const exchanges = snapshot.events.filter((e) => e.kind === "exchange" && e.couponId === couponId);
  ensure(
    exchanges.length === 1 &&
      exchanges[0].ownerId === owners.customer_a &&
      exchanges[0].actorId === owners.customer_a &&
      exchanges[0].policyId === policyId &&
      exchanges[0].points === -40,
    "GIFT_ORIGINAL_EXCHANGE_REQUIRED",
  );
  const exchange = exchanges[0],
    adjustments = ownedCouponAdjustments({
      snapshot,
      owners,
      policyId,
      couponId,
      evidence: ownedCouponEvidence,
      exchange,
    }),
    days = new Set();
  for (const [role, owner] of Object.entries(owners)) {
    const historical = snapshot.events
      .filter((e) => e.ownerId === owner && eventId(e) <= eventId(exchange))
      .reduce((sum, e) => sum + e.points, 0);
    ensure(historical === checkpoint[role], "GIFT_ORIGINAL_CHECKPOINT_MISMATCH");
    for (const e of snapshot.events.filter(
      (e) => e.ownerId === owner && eventId(e) > eventId(exchange) && e.points !== 0,
    )) {
      if (adjustments.some((a) => a.eventId === e.id && a.kind && a.role === role)) continue;
      ensure(
        e.kind === "attendance" &&
          e.actorId === owner &&
          e.policyId === policyId &&
          e.couponId === null &&
          e.points === 100 &&
          e.policyAttendancePoints === e.points,
        "GIFT_UNOWNED_POST_CHECKPOINT_MONEY_EVENT",
      );
      const key = e.kstDay + ":" + role,
        proof = attendanceProofs[key],
        receipt = proof && receipts[proof.runId];
      ensure(!days.has(key), "GIFT_DUPLICATE_ATTENDANCE_CREDIT");
      days.add(key);
      const attendance = snapshot.attendance.filter(
        (a) => a.userId === owner && a.day === e.kstDay,
      );
      ensure(
        attendance.length === 1 &&
          attendance[0].policyId === e.policyId &&
          attendance[0].points === e.points &&
          attendance[0].createdAt === e.createdAt,
        "GIFT_ATTENDANCE_ROW_MISMATCH",
      );
      ensure(
        proof?.day === e.kstDay &&
          receipt?.runId === proof.runId &&
          receipt.sourceFingerprint === proof.sourceFingerprint &&
          receipt.benefits?.day === e.kstDay &&
          receipt.benefits?.syntheticOnly === true &&
          receipt.benefits?.policyIds?.flow === policyId &&
          receipt.freshIdentityChecks?.some(
            (c) => c.role === role && c.purpose === "login" && c.matched === true,
          ),
        "GIFT_OWNED_ATTENDANCE_RECEIPT_REQUIRED",
      );
      const name =
        role === "customer_a"
          ? "benefit_customer_menu_attendance_application_credit_or_owned_resume"
          : "benefit_first_attendance_concurrent_requests_or_owned_same_day_replay";
      const step = receipt.checks?.find(
        (c) => c.name === name && c.role === role && c.status === "PASS",
      );
      ensure(
        step &&
          Date.parse(e.createdAt) >= Date.parse(step.startedAt) &&
          Date.parse(e.createdAt) <= Date.parse(step.finishedAt),
        "GIFT_ATTENDANCE_STEP_PROOF_REQUIRED",
      );
      if (role === "customer_a")
        ensure(
          proof.viaApplication === true &&
            receipt.benefits.applicationMutations?.some(
              (m) => m.label === "customer_attend" && m.role === role && m.responseStatus === 200,
            ),
          "GIFT_ATTENDANCE_APPLICATION_PROOF_REQUIRED",
        );
      else
        ensure(
          proof.winnerRequest &&
            [proof.request1, proof.request2].includes(proof.winnerRequest) &&
            receipt.benefits.attendanceConcurrency?.newCreditThisRun === true &&
            receipt.benefits.attendanceConcurrency?.success === 1 &&
            receipt.benefits.attendanceConcurrency?.denied === 1,
          "GIFT_ATTENDANCE_CONCURRENCY_PROOF_REQUIRED",
        );
      adjustments.push({
        role,
        eventId: e.id,
        day: e.kstDay,
        points: e.points,
        runId: proof.runId,
        sourceFingerprint: proof.sourceFingerprint,
        receiptStatus: receipt.status,
        sourceStable: receipt.sourceStable,
        scope: "Named successful attendance mutation only; not an overall integration PASS",
      });
    }
    ensure(
      checkpoint[role] +
        adjustments.filter((a) => a.role === role).reduce((sum, a) => sum + a.points, 0) ===
        balances[role],
      "GIFT_RECONCILIATION_MISMATCH",
    );
  }
  return {
    historicalCheckpoint: { ...checkpoint },
    originalExchangeEventId: exchange.id,
    adjustments,
    balances,
  };
}

export function assertGiftRunMoneyUnchanged({
  before,
  after,
  owners,
  allowedExchangeCouponId = null,
}) {
  const oldBalances = validateGiftLedger(before, owners),
    newBalances = validateGiftLedger(after, owners);
  const old = before.events.filter((e) => e.points !== 0),
    now = after.events.filter((e) => e.points !== 0);
  const previousIds = new Set(old.map((e) => String(e.id)));
  ensure(
    before.events.every(
      (e) =>
        JSON.stringify(after.events.find((n) => String(n.id) === String(e.id))) ===
        JSON.stringify(e),
    ),
    "GIFT_EXISTING_MONEY_EVENT_CHANGED",
  );
  const added = now.filter((e) => !previousIds.has(String(e.id)));
  ensure(
    allowedExchangeCouponId
      ? added.length === 1 &&
          added[0].kind === "exchange" &&
          added[0].couponId === allowedExchangeCouponId &&
          added[0].ownerId === owners.customer_a &&
          added[0].actorId === owners.customer_a &&
          added[0].points === -40
      : added.length === 0,
    "GIFT_RUN_UNEXPECTED_MONEY_EVENT",
  );
  ensure(
    newBalances.customer_a === oldBalances.customer_a - (allowedExchangeCouponId ? 40 : 0) &&
      newBalances.customer_b === oldBalances.customer_b,
    "GIFT_RUN_POINT_DELTA_MISMATCH",
  );
  return {
    before: oldBalances,
    after: newBalances,
    allowedInitialExchangePoints: allowedExchangeCouponId ? -40 : 0,
    giftPointDelta: { customer_a: 0, customer_b: 0 },
    newMoneyEvents: added.map((e) => ({ id: e.id, kind: e.kind, points: e.points })),
  };
}
