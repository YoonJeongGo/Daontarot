import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  makeAuthModule,
  makeRouterModule,
  makeSupabaseClient,
  type HarnessAuth,
} from "@/test/route-harness";
const signals = vi.hoisted(() => ({ report: vi.fn(), success: vi.fn(), error: vi.fn() }));
vi.mock("@tanstack/react-start", async () => ({
  ...(await vi.importActual<typeof import("@tanstack/react-start")>("@tanstack/react-start")),
  useServerFn: (fn: unknown) => fn,
}));
vi.mock("@/lib/report-payment.functions", () => ({ reportPaymentFn: signals.report }));
vi.mock("@/lib/toast-dedupe", () => ({ toast: signals }));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
type Result = { data: unknown; error: null };
function deferred() {
  let resolve!: (value: Result) => void;
  const promise = new Promise<Result>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const booking = (name: string) => ({
  id: "30000000-0000-4000-8000-000000000001",
  price: 41000,
  booking_date: "2099-10-28",
  booking_time: "10:00",
  party_size: 3,
  duration_min: 30,
  payment_status: "unpaid",
  status: "pending_payment",
  depositor_name: name,
  memo: "상담용 비공개 내용".repeat(75),
  deposit_note: "이체 시각 16시 30분",
  paid_at: null,
});
async function setup(pendingA = false) {
  vi.resetModules();
  const auth: HarnessAuth = { user: { id: "a" } };
  const a = deferred(),
    b = deferred();
  if (!pendingA) a.resolve({ data: booking("A합성비공개"), error: null });
  const calls: Array<[string, unknown]> = [];
  const base = makeSupabaseClient({
    payment_settings: { single: null },
    profiles: { single: null },
  });
  const client = {
    ...base,
    from: (table: string) => {
      const query = base.from(table),
        owner = auth.user?.id;
      if (table === "bookings") {
        query.eq = (column: string, value: unknown) => {
          calls.push([column, value]);
          return query;
        };
        query.filter = (column: string, op: string, value: unknown) => {
          calls.push([`${column}:${op}`, value]);
          return query;
        };
        query.maybeSingle = () => (owner === "a" ? a.promise : b.promise);
      }
      return query;
    },
  };
  vi.doMock("@/lib/auth", () => ({ useAuth: () => makeAuthModule(auth).useAuth() }));
  vi.doMock("@/integrations/supabase/client", () => ({ supabase: client }));
  vi.doMock("@tanstack/react-router", () => makeRouterModule({ bookingId: booking("").id }));
  const { PaymentCheckoutPage } = await import("./payments.checkout");
  const view = render(<PaymentCheckoutPage />);
  return { auth, a, b, view, PaymentCheckoutPage, calls };
}
beforeEach(() => vi.clearAllMocks());
describe("legacy payment checkout account boundary", () => {
  it("shows the saved party size, duration and price without filing a payment report", async () => {
    await setup();
    expect(
      await screen.findByText("타로 상담 2099-10-28 10:00 (3명 · 30분) · 41,000원"),
    ).toBeVisible();
    expect(screen.getByLabelText(/입금 메모/)).toHaveValue("이체 시각 16시 30분");
    expect(signals.report).not.toHaveBeenCalled();
  });
  it("scopes reads to the actor/live environment and ignores old account responses", async () => {
    const { auth, a, b, view, PaymentCheckoutPage, calls } = await setup(true);
    auth.user = { id: "b" };
    view.rerender(<PaymentCheckoutPage />);
    await act(async () => {
      b.resolve({ data: booking("B합성"), error: null });
    });
    expect(await screen.findByLabelText("입금자명")).toHaveValue("B합성");
    await act(async () => {
      a.resolve({ data: booking("A합성비공개"), error: null });
    });
    expect(screen.queryByDisplayValue("A합성비공개")).not.toBeInTheDocument();
    expect(calls).toContainEqual(["user_id", "a"]);
    expect(calls).toContainEqual(["user_id", "b"]);
    expect(calls).toContainEqual(["payment_environment:eq", "live"]);
  });
  it("clears private drafts and suppresses a previous account's late report notification", async () => {
    let resolve!: (value: unknown) => void;
    signals.report.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const { auth, b, view, PaymentCheckoutPage } = await setup();
    expect(await screen.findByLabelText("입금자명")).toHaveValue("A합성비공개");
    fireEvent.click(screen.getByTestId("deposit-report-button"));
    await waitFor(() => expect(signals.report).toHaveBeenCalledTimes(1));
    auth.user = { id: "b" };
    view.rerender(<PaymentCheckoutPage />);
    await act(async () => {
      b.resolve({ data: booking("B합성"), error: null });
      resolve({ alreadyReported: false });
    });
    expect(screen.queryByDisplayValue("A합성비공개")).not.toBeInTheDocument();
    expect(signals.success).not.toHaveBeenCalled();
    expect(screen.getByLabelText("입금자명")).toHaveValue("B합성");
  });
});

describe("입금 보고와 은행 확인", () => {
  const reportedAt = "2099-10-27T22:23:40Z";
  it("보고 직후 결제·재보고를 막고 확인 중 및 취소 문의 경로를 안내한다", async () => {
    signals.report.mockResolvedValueOnce({
      bookingId: booking("").id,
      ok: true,
      status: "pending_payment",
      reportedAt,
      paidAt: null,
      depositorName: "A합성비공개",
      alreadyReported: false,
    });
    await setup();
    fireEvent.click(await screen.findByTestId("deposit-report-button"));
    expect(await screen.findByTestId("deposit-pending")).toBeVisible();
    expect(screen.queryByTestId("deposit-report-button")).toBeNull();
    expect(screen.queryByTestId("deposit-confirmed")).toBeNull();
    expect(screen.getByText("고객센터에 입금·취소 문의")).toHaveAttribute("to", "/support");
  });
  it("실시간 입금 검토에 들어가면 원래 입금 기한이 지나도 오류를 보여주고 추가 이체를 막는다", async () => {
    const { a } = await setup(true);
    await act(async () => {
      a.resolve({
        data: {
          ...booking("가상"),
          is_instant: true,
          payment_due_at: "2020-01-01T00:00:00Z",
          deposit_reported_at: reportedAt,
          deposit_flagged_at: reportedAt,
        },
        error: null,
      });
    });
    expect(await screen.findByTestId("deposit-pending")).toHaveTextContent("입금 내역 확인 필요");
    expect(screen.getByRole("alert")).toHaveTextContent("다시 이체하지 마세요.");
    expect(screen.queryByTestId("deposit-report-button")).toBeNull();
  });
  it.each([
    ["self_report", "deposit-pending"],
    ["bank_verified", "deposit-confirmed"],
  ])("기존 확정 건의 실제 입금 대조 근거를 확인한다 (%s)", async (basis, expected) => {
    const { a } = await setup(true);
    await act(async () => {
      a.resolve({
        data: {
          ...booking("가상"),
          status: "confirmed",
          payment_route: "self_report",
          confirmation_basis: basis,
          payment_status: "paid",
          paid_at: reportedAt,
        },
        error: null,
      });
    });
    expect(await screen.findByTestId(expected)).toBeVisible();
    expect(screen.queryByTestId("deposit-report-button")).toBeNull();
  });
  it.each([
    ["paid", "환불 승인 · 송금 대기"],
    ["refunded", "환불 완료"],
  ])("환불 예정과 실제 송금을 구분한다 (%s)", async (payment_status, expected) => {
    const { a } = await setup(true);
    await act(async () => {
      a.resolve({
        data: {
          ...booking("가상"),
          status: "cancelled",
          payment_status,
          refund_amount: 41000,
          paid_at: reportedAt,
        },
        error: null,
      });
    });
    expect(await screen.findByTestId("deposit-closed")).toHaveTextContent(expected);
    expect(screen.queryByTestId("deposit-report-button")).toBeNull();
  });
});

it("예약 상담도 입금 보고 기한을 넘기면 재이체와 보고를 막는다", async () => {
  const { a } = await setup(true);
  await act(async () => {
    a.resolve({
      data: { ...booking("가상"), payment_due_at: "2020-01-01T00:00:00Z" },
      error: null,
    });
  });
  expect(await screen.findByRole("alert")).toHaveTextContent("입금 보고 기한이 지났어요");
  expect(screen.queryByTestId("deposit-report-button")).toBeNull();
});
