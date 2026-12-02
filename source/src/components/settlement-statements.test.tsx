import type { ReactNode } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Statement, StatementDashboard } from "@/lib/settlement-statements";

const api = vi.hoisted(() => ({
  dashboard: vi.fn(),
  get: vi.fn(),
  monthly: vi.fn(),
  review: vi.fn(),
  admin: false,
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: { id: "actor" }, loading: false }) }));
vi.mock("@/hooks/use-admin-access", () => ({
  useAdminAccess: () => ({ isAdmin: api.admin, loading: false }),
}));
vi.mock("@/lib/use-unsaved-changes", () => ({
  useUnsavedChanges: () => ({ clear: () => {}, confirmDiscard: () => true }),
}));
vi.mock("./site-header", () => ({ SiteHeader: () => null }));
vi.mock("./site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/lib/settlement-statements.functions", () => ({
  statementDashboardFn: api.dashboard,
  statementMonthlyFn: api.monthly,
  statementMonthlyExportFn: vi.fn(),
  statementGetFn: api.get,
  statementPolicyCreateFn: vi.fn(),
  statementCalculateFn: vi.fn(),
  statementReviewFn: api.review,
  statementExportFn: vi.fn(),
}));
import { SettlementStatements } from "./settlement-statements";

const fixture = (): Statement => ({
  id: "statement",
  counselorId: "counselor",
  counselorName: "합성 상담사",
  period: "2026-10",
  policy: { id: "policy", name: "합성 규칙", version: 1, commissionBps: 1250 },
  sourceHash: "synthetic",
  state: "unreviewed",
  revision: 1,
  createdAt: "2026-10-29T00:00:00Z",
  history: [],
  rows: [
    {
      bookingId: "booking",
      customerId: "customer",
      customerLabel: "합성 고객",
      date: "2026-10-01",
      time: "10:00",
      status: "completed",
      bookingAmount: 30000,
      reportedAmount: 0,
      verifiedReceiptAmount: 30000,
      testReceiptAmount: 0,
      refundAmount: 5000,
      completedRefundAmount: 0,
      pendingRefundAmount: 5000,
      refundedAt: null,
      refundReviewRequired: true,
      refundEvidenceVersion: 1,
      plannedAmount: 0,
      paymentStatus: "paid",
      environment: "live",
      confirmationBasis: "provider_verified",
      updatedAt: "2026-10-29T00:00:00Z",
    },
  ],
  totals: {
    bookings: 1,
    bookingAmount: 30000,
    reportedAmount: 0,
    verifiedReceiptAmount: 30000,
    testReceiptAmount: 0,
    refundAmount: 5000,
    completedRefundAmount: 0,
    pendingRefundAmount: 5000,
    refundReviewCount: 1,
    refundEvidenceVersion: 1,
    plannedAmount: 0,
  },
});
beforeEach(() => {
  vi.clearAllMocks();
  api.admin = false;
  api.monthly.mockResolvedValue({ actorId: "actor", months: [] });
});
async function open(statement: Statement, manage = false) {
  api.admin = manage;
  const dashboard: StatementDashboard = {
    actorId: "actor",
    admin: manage,
    period: statement.period,
    counselors: [{ id: statement.counselorId, name: statement.counselorName }],
    policies: [statement.policy],
    statements: [
      {
        id: statement.id,
        counselorId: statement.counselorId,
        counselorName: statement.counselorName,
        state: statement.state,
        createdAt: statement.createdAt,
        policyVersion: 1,
        totals: statement.totals,
      },
    ],
  };
  api.dashboard.mockResolvedValue(dashboard);
  api.get.mockResolvedValue({ actorId: "actor", statement });
  render(<SettlementStatements manage={manage} period="2026-10" onPeriodChange={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "명세 보기" }));
  await screen.findByTestId("statement-booking-row");
}
describe("refund evidence in statement screens", () => {
  it("shows gross receipts, pending refund and the held estimate without treating an estimate as paid", async () => {
    await open(fixture());
    expect(screen.getByTestId("statement-total-verifiedReceiptAmount")).toHaveTextContent(
      "30,000원",
    );
    expect(screen.getByTestId("statement-total-completedRefundAmount")).toHaveTextContent("0원");
    expect(screen.getByTestId("statement-total-pendingRefundAmount")).toHaveTextContent("5,000원");
    expect(screen.getByTestId("statement-refund-review")).toHaveTextContent("환불 확인 필요 1건");
    expect(screen.getByTestId("statement-row-refund-review")).toHaveTextContent("정산 보류");
    expect(screen.getByTestId("statement-row-plannedAmount")).toHaveTextContent("0원");
    expect(screen.queryByText(/환불 시각 기록:/)).not.toBeInTheDocument();
  });
  it("shows completed partial refund with its timestamp and the remaining estimate", async () => {
    const value = fixture();
    Object.assign(value.rows[0], {
      paymentStatus: "refunded",
      refundedAt: "2026-10-28T01:00:00Z",
      completedRefundAmount: 5000,
      pendingRefundAmount: 0,
      refundReviewRequired: false,
      plannedAmount: 21875,
    });
    Object.assign(value.totals, {
      completedRefundAmount: 5000,
      pendingRefundAmount: 0,
      refundReviewCount: 0,
      plannedAmount: 21875,
    });
    await open(value);
    const row = within(screen.getByTestId("statement-booking-row"));
    expect(row.getByTestId("statement-row-verifiedReceiptAmount")).toHaveTextContent("30,000원");
    expect(row.getByTestId("statement-row-completedRefundAmount")).toHaveTextContent("5,000원");
    expect(row.getByTestId("statement-row-plannedAmount")).toHaveTextContent("21,875원");
    expect(row.getByText(/환불 시각 기록:/)).toBeInTheDocument();
    expect(screen.queryByTestId("statement-refund-review")).not.toBeInTheDocument();
  });
  it("preserves old snapshots as explicitly old calculations without inventing missing evidence", async () => {
    const value = fixture();
    delete value.totals.refundEvidenceVersion;
    delete value.rows[0].refundEvidenceVersion;
    delete value.rows[0].completedRefundAmount;
    delete value.rows[0].pendingRefundAmount;
    delete value.rows[0].refundReviewRequired;
    await open(value);
    expect(screen.getByTestId("statement-legacy-warning")).toHaveTextContent("다시 계산해 주세요");
    expect(screen.getAllByText("이전 수납 계산액")).toHaveLength(2);
    expect(
      within(screen.getByRole("region", { name: "명세 상세" })).queryByText("검증된 총수납"),
    ).not.toBeInTheDocument();
    expect(screen.queryByTestId("statement-total-completedRefundAmount")).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("undefined");
  });
});

describe("statement approval freshness in the screen", () => {
  it("keeps old review history visible but disables approval of stale source", async () => {
    const s = fixture();
    s.calculationVersion = 2;
    s.policySnapshotVersion = 1;
    s.freshness = { current: false, reasons: ["source_changed"] };
    s.state = "reviewed";
    await open(s, true);
    fireEvent.change(screen.getByRole("textbox", { name: "검토 사유" }), {
      target: { value: "변경 원자료 재검토" },
    });
    expect(screen.getByTestId("statement-stale-warning")).toBeVisible();
    expect(screen.getByRole("button", { name: "검토 완료" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "재검토" })).toBeEnabled();
    expect(api.review).not.toHaveBeenCalled();
  });
  it("offers approval only with a current source and shows saved calculation time/version", async () => {
    const s = fixture();
    s.calculationVersion = 2;
    s.policySnapshotVersion = 1;
    s.freshness = { current: true, reasons: [] };
    await open(s, true);
    fireEvent.change(screen.getByRole("textbox", { name: "검토 사유" }), {
      target: { value: "현재 명세 원자료 확인" },
    });
    expect(screen.queryByTestId("statement-stale-warning")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "검토 완료" })).toBeEnabled();
    expect(screen.getByTestId("statement-calculation-basis")).toHaveTextContent(
      "계산 v2 · 적용 규칙 v1",
    );
  });
});
