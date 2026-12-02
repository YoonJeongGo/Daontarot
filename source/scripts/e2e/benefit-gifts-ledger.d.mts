export interface GiftLedgerEvent {
  id: string;
  actorId: string;
  ownerId: string;
  kind: string;
  policyId: string;
  couponId: string | null;
  points: number;
  balanceAfter: number;
  createdAt: string;
  kstDay: string;
  policyAttendancePoints: number;
}
export interface GiftLedgerSnapshot {
  wallets: { userId: string; balance: number }[];
  events: GiftLedgerEvent[];
  attendance: {
    userId: string;
    day: string;
    policyId: string;
    points: number;
    createdAt: string;
  }[];
  requests?: {
    actorId: string;
    requestId: string;
    operation: string;
    payload: Record<string, unknown>;
    response: Record<string, unknown>;
    createdAt: string;
  }[];
}
export function readOwnedCouponLedgerEvidence(bundle: unknown): unknown;
export type GiftOwners = { customer_a: string; customer_b: string };
export function validateGiftLedger(
  snapshot: GiftLedgerSnapshot,
  owners: GiftOwners,
): Record<string, number>;
export function reconcileGiftCheckpoint(input: {
  snapshot: GiftLedgerSnapshot;
  owners: GiftOwners;
  checkpoint: Record<string, number>;
  couponId: string;
  policyId: string;
  attendanceProofs: Record<string, unknown>;
  receipts: Record<string, unknown>;
  ownedCouponEvidence?: unknown;
}): {
  historicalCheckpoint: Record<string, number>;
  originalExchangeEventId: string;
  adjustments: Record<string, unknown>[];
  balances: Record<string, number>;
};
export function assertGiftRunMoneyUnchanged(input: {
  before: GiftLedgerSnapshot;
  after: GiftLedgerSnapshot;
  owners: GiftOwners;
  allowedExchangeCouponId?: string | null;
}): {
  before: Record<string, number>;
  after: Record<string, number>;
  allowedInitialExchangePoints: number;
  giftPointDelta: Record<string, number>;
  newMoneyEvents: Pick<GiftLedgerEvent, "id" | "kind" | "points">[];
};
