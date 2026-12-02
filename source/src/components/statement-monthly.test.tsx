import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StatementMonthly as Monthly } from "@/lib/settlement-statements";
const api = vi.hoisted(() => ({ get: vi.fn(), export: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/settlement-statements.functions", () => ({
  statementMonthlyFn: api.get,
  statementMonthlyExportFn: api.export,
}));
import { StatementMonthly } from "./statement-monthly";
const actor = "10000000-0000-4000-8000-000000000001",
  other = "10000000-0000-4000-8000-000000000002";
const response = (): Monthly => ({
  actorId: actor,
  counselorId: actor,
  policyId: actor,
  from: "2026-01",
  to: "2026-02",
  months: [
    {
      period: "2026-01",
      statement: {
        id: actor,
        counselorId: actor,
        counselorName: "상담사",
        period: "2026-01",
        policy: { id: actor, version: 1, name: "시험", commissionBps: 1250 },
        policySnapshotVersion: 1,
        calculationVersion: 2,
        createdAt: "2026-10-29T00:00:00Z",
        sourceHash: "a".repeat(64),
        revision: 1,
        state: "unreviewed",
        freshness: { current: true, reasons: [] },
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
      },
    },
    { period: "2026-02", statement: null },
  ],
});
const props = {
  actorId: actor,
  counselorId: actor,
  policyId: actor,
  period: "2026-02",
  refresh: 0,
  onSelect: vi.fn(),
};
beforeEach(() => {
  vi.clearAllMocks();
  api.get.mockResolvedValue(response());
});
describe("monthly statement graph, range and account boundaries", () => {
  it("shows table and graph from the same saved snapshot and separates no statement from zero", async () => {
    render(<StatementMonthly {...props} />);
    const table = await screen.findByTestId("statement-monthly-table");
    expect(within(table).getByText("0원")).toBeVisible();
    expect(within(table).getByText("명세 없음")).toBeVisible();
    fireEvent.change(screen.getByRole("combobox", { name: "표시 금액" }), {
      target: { value: "pendingRefundAmount" },
    });
    expect(within(table).getByText("5,000원")).toBeVisible();
    const graph = screen.getByTestId("statement-monthly-chart");
    expect(graph.querySelector('[data-period="2026-01"]')).toHaveAttribute("data-value", "5000");
    expect(graph.querySelector('[data-period="2026-02"]')).toHaveAttribute("data-value", "");
    fireEvent.click(screen.getByRole("button", { name: "2026-01 명세 보기" }));
    expect(props.onSelect).toHaveBeenCalledWith(actor);
  });
  it("rejects reversed/overlong ranges before a server call and reloads a valid range", async () => {
    render(<StatementMonthly {...props} />);
    await screen.findByTestId("statement-monthly-table");
    fireEvent.change(screen.getByLabelText("시작 월"), { target: { value: "2023-01" } });
    fireEvent.click(screen.getByRole("button", { name: "기간 조회" }));
    expect(screen.getByRole("alert")).toHaveTextContent("24개월");
    expect(api.get).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText("시작 월"), { target: { value: "2026-02" } });
    fireEvent.click(screen.getByRole("button", { name: "기간 조회" }));
    await vi.waitFor(() =>
      expect(api.get).toHaveBeenCalledWith({
        data: { counselorId: actor, policyId: actor, from: "2026-02", to: "2026-02" },
      }),
    );
  });
  it("masks an earlier account's late response and never displays untrusted raw errors", async () => {
    let resolve!: (v: Monthly) => void;
    api.get
      .mockReturnValueOnce(
        new Promise<Monthly>((r) => {
          resolve = r;
        }),
      )
      .mockRejectedValueOnce(new Error("private table secret"));
    const view = render(<StatementMonthly {...props} />);
    await vi.waitFor(() => expect(api.get).toHaveBeenCalledTimes(1));
    view.rerender(<StatementMonthly {...props} actorId={other} />);
    await screen.findByRole("alert");
    await act(async () => resolve(response()));
    expect(screen.queryByTestId("statement-monthly-table")).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("private table secret");
  });
});
