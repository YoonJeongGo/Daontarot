import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    error: (...args: unknown[]) => toastError(...args),
  },
  Toaster: () => null,
}));

const cancelBookingMock = vi.fn();
vi.mock("@/lib/cancel-booking.functions", () => ({
  cancelBookingFn: (args: unknown) => cancelBookingMock(args),
}));
const reportPaymentMock = vi.fn();
vi.mock("@/lib/report-payment.functions", () => ({
  reportPaymentFn: (args: unknown) => reportPaymentMock(args),
}));
vi.mock("@/lib/profile.functions", () => ({
  saveProfileFn: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@tanstack/react-start", async () => {
  const actual =
    await vi.importActual<typeof import("@tanstack/react-start")>("@tanstack/react-start");
  return { ...actual, useServerFn: <T,>(fn: T) => fn };
});

const bookingId = "44444444-4444-4444-4444-444444444444";
const tarotistId = "11111111-1111-1111-1111-111111111111";
const userFixture = {
  id: "33333333-3333-3333-3333-333333333333",
  email: "u@example.com",
};

type Status = "pending_payment" | "confirmed" | "cancelled";
function makeBookingRow(
  overrides: Partial<{
    status: Status;
    depositor_name: string | null;
    paid_at: string | null;
  }> = {},
) {
  return {
    id: bookingId,
    booking_date: "2099-05-01",
    booking_time: "13:00:00",
    price: 50000,
    status: "pending_payment" as Status,
    depositor_name: null as string | null,
    memo: null as string | null,
    paid_at: null as string | null,
    tarotist_id: tarotistId,
    user_id: userFixture.id,
    tarotists: { name: "다온", title: "타로 마스터" },
    ...overrides,
  };
}

// The route uses the shared server cancellation contract. The local fixture
// commits its returned state so the hook's follow-up SELECT sees that state.
async function setupCheckout(booking: ReturnType<typeof makeBookingRow>, failFirst = false) {
  const directUpdate = vi.fn();
  const client = makeSupabaseClient({
    bookings: { single: booking },
    payment_settings: {
      single: {
        bank_name: "테스트은행",
        account_number: "000-0000",
        account_holder: "테스트",
        toss_link: null,
        instructions: null,
      },
    },
    profiles: { single: { display_name: "홍길동", phone: "01012345678" } },
  });
  const from = client.from;
  client.from = (table: string) => {
    const builder = from(table);
    builder.update = (patch: Record<string, unknown>) => {
      directUpdate(table, patch);
      throw new Error("Cancellation must use the server function, not a browser UPDATE");
    };
    return builder;
  };
  cancelBookingMock.mockImplementation(async ({ data }: { data: { bookingId: string } }) => {
    const result = {
      ok: true,
      bookingId: data.bookingId,
      status: "cancelled",
      refundPolicy: booking.paid_at ? "full" : "not_paid",
      refundAmount: booking.paid_at ? booking.price : 0,
      cancelledAt: "2026-10-25T00:00:00.000Z",
      hoursUntilStart: 1000,
      alreadyCancelled: false,
    };
    Object.assign(booking, {
      status: result.status,
      refund_amount: result.refundAmount,
      refund_policy_applied: result.refundPolicy,
      cancelled_at: result.cancelledAt,
    });
    return result;
  });
  if (failFirst)
    cancelBookingMock.mockRejectedValueOnce(new Error("환불 처리 중 충돌이 발생했습니다"));
  installRouteHarness({
    reset: true,
    auth: { user: userFixture },
    supabase: client,
    search: { bookingId },
  });
  return directUpdate;
}

async function clickCancelFlow() {
  fireEvent.click(screen.getAllByRole("button", { name: /예약 취소/ })[0]);
  const confirm = await screen.findByRole("button", { name: "예약 취소" });
  expect(confirm).toBeDisabled();
  expect(cancelBookingMock).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("checkbox", { name: /예약 취소에 동의/ }));
  expect(confirm).toBeEnabled();
  fireEvent.click(confirm);
}

async function closeSuccessfulCancellation() {
  await screen.findByRole("heading", { name: "예약 취소 완료" });
  fireEvent.click(screen.getByRole("button", { name: "확인" }));
}

beforeEach(() => {
  toastSuccess.mockClear();
  toastError.mockClear();
  reportPaymentMock.mockReset();
  cancelBookingMock.mockReset();
});

describe("E2E: 환불/취소 전이 → status=cancelled 및 결제 UI 갱신", () => {
  it("입금 완료(paid_at) 상태에서 서버 취소 호출 + 환불 안내 노출", async () => {
    const directUpdate = await setupCheckout(
      makeBookingRow({
        status: "confirmed",
        paid_at: "2026-05-01T00:00:00Z",
        depositor_name: "홍길동",
      }),
    );

    const checkout = await import("./checkout");
    render(<checkout.CheckoutPage />);
    await screen.findByText(/예약 정보/);
    expect(screen.getAllByText(/예약 확정/).length).toBeGreaterThan(0);

    await clickCancelFlow();

    await waitFor(() => {
      expect(cancelBookingMock).toHaveBeenCalledExactlyOnceWith({ data: { bookingId } });
      expect(directUpdate).not.toHaveBeenCalled();
    });

    await closeSuccessfulCancellation();
    const ok = toastSuccess.mock.calls.map((c) => String(c[0]));
    expect(ok.some((m) => m.includes("예약이 취소되었습니다"))).toBe(true);

    expect(await screen.findByText("취소된 예약입니다")).toBeInTheDocument();
    expect(screen.queryAllByText("입금 확인 중").length).toBe(0);
    expect(screen.getByText(/환불 정보 기록은 실제 송금과 별도입니다/)).toBeInTheDocument();

    const reportBtn = screen.getByRole("button", { name: /취소된 예약/ });
    expect(reportBtn).toBeDisabled();
    expect(screen.getByText("새로 예약하기")).toBeInTheDocument();
    expect(reportPaymentMock).not.toHaveBeenCalled();
  });

  it("미입금(awaiting_deposit) 상태에서 취소 → status=cancelled, 결제 진행 UI 비활성화", async () => {
    const directUpdate = await setupCheckout(makeBookingRow());

    const checkout = await import("./checkout");
    render(<checkout.CheckoutPage />);
    await screen.findByText(/예약 정보/);

    await clickCancelFlow();

    await waitFor(() => {
      expect(cancelBookingMock).toHaveBeenCalledExactlyOnceWith({ data: { bookingId } });
      expect(directUpdate).not.toHaveBeenCalled();
    });

    await closeSuccessfulCancellation();
    expect(await screen.findByText("취소된 예약입니다")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /입금 완료 보고/ })).not.toBeInTheDocument();
    expect(screen.getByText("새로 예약하기")).toBeInTheDocument();
  });

  it("서버 취소 실패 시 상태를 보존하고 재시도 성공 후에만 취소로 전이한다", async () => {
    const directUpdate = await setupCheckout(
      makeBookingRow({
        status: "confirmed",
        paid_at: "2026-05-01T00:00:00Z",
        depositor_name: "홍길동",
      }),
      true,
    );

    const checkout = await import("./checkout");
    render(<checkout.CheckoutPage />);
    await screen.findByText(/예약 정보/);
    expect(screen.getAllByText(/예약 확정/).length).toBeGreaterThan(0);

    await clickCancelFlow();

    await waitFor(() => {
      expect(cancelBookingMock).toHaveBeenCalledExactlyOnceWith({ data: { bookingId } });
      expect(directUpdate).not.toHaveBeenCalled();
      const errors = toastError.mock.calls.map((c) => String(c[0]));
      expect(errors).toContain("환불 처리 중 충돌이 발생했습니다");
    });

    expect(screen.queryByText("취소된 예약입니다")).not.toBeInTheDocument();
    expect(screen.queryByText(/환불 정보 기록은 실제 송금과 별도입니다/)).not.toBeInTheDocument();
    expect(screen.getAllByText(/예약 확정/).length).toBeGreaterThan(0);

    const ok = toastSuccess.mock.calls.map((c) => String(c[0]));
    expect(ok.some((m) => m.includes("예약이 취소되었습니다"))).toBe(false);
    expect(screen.getByRole("heading", { name: "예약 취소 실패" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    await closeSuccessfulCancellation();
    expect(cancelBookingMock).toHaveBeenCalledTimes(2);
    expect(cancelBookingMock).toHaveBeenLastCalledWith({ data: { bookingId } });
    expect(directUpdate).not.toHaveBeenCalled();
    expect(screen.getByText("취소된 예약입니다")).toBeInTheDocument();
    expect(screen.queryAllByText("입금 확인 중")).toHaveLength(0);
  });
});
