import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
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

const bookingId = "55555555-5555-5555-5555-555555555555";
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

function getStepperItems() {
  const stepper = screen.getByRole("list", { name: "결제 진행 단계" });
  return within(stepper).getAllByRole("listitem");
}

const REFUND_BUSINESS_DAYS_TEXT = /환불 정보 기록은 실제 송금과 별도입니다/;

beforeEach(() => {
  toastSuccess.mockClear();
  toastError.mockClear();
  reportPaymentMock.mockReset();
  cancelBookingMock.mockReset();
});

describe("E2E: 취소/환불 단계 인디케이터 & 안내 문구 분기", () => {
  it("입금 대기(awaiting_deposit) 단계: 결제 진행 트랙(입금 대기/관리자 확인/예약 확정)이 표시되고 환불 안내는 없음", async () => {
    await setupCheckout(makeBookingRow());
    const checkout = await import("./checkout");
    render(<checkout.CheckoutPage />);

    await screen.findByText(/예약 정보/);

    const items = getStepperItems();
    expect(items.map((el) => el.textContent)).toEqual([
      expect.stringContaining("입금 대기"),
      expect.stringContaining("입금 보고"),
      expect.stringContaining("예약 확정"),
    ]);
    // 1번째 단계가 활성
    expect(items[0].getAttribute("aria-current")).toBe("step");
    expect(items[1].getAttribute("aria-current")).toBeNull();

    // 환불 안내는 노출되지 않아야 함
    expect(screen.queryByText(REFUND_BUSINESS_DAYS_TEXT)).not.toBeInTheDocument();
    expect(screen.queryByText("환불 정보 기록")).not.toBeInTheDocument();
    expect(screen.queryByText("취소된 예약입니다")).not.toBeInTheDocument();
  });

  it("입금 확인 중(verifying) 단계: 두 번째 단계가 활성, 환불 문구는 여전히 미노출", async () => {
    await setupCheckout(
      makeBookingRow({ paid_at: "2026-05-01T00:00:00Z", depositor_name: "홍길동" }),
    );
    const checkout = await import("./checkout");
    render(<checkout.CheckoutPage />);

    await screen.findByText(/예약 정보/);

    const items = getStepperItems();
    expect(items[1].getAttribute("aria-current")).toBe("step");
    // 결제 진행 트랙이 유지되어야 함
    expect(items[0].textContent).toMatch(/입금 대기/);
    expect(items[2].textContent).toMatch(/예약 확정/);

    expect(screen.queryByText(REFUND_BUSINESS_DAYS_TEXT)).not.toBeInTheDocument();
    expect(screen.queryByText("환불 정보 기록")).not.toBeInTheDocument();
  });

  it("입금 전 취소: 인디케이터가 '예약 접수 / 예약 취소 / 종료' 트랙으로 전환되고 환불 안내는 미노출", async () => {
    await setupCheckout(makeBookingRow());
    const checkout = await import("./checkout");
    render(<checkout.CheckoutPage />);
    await screen.findByText(/예약 정보/);

    await clickCancelFlow();
    await closeSuccessfulCancellation();
    expect(cancelBookingMock).toHaveBeenCalledExactlyOnceWith({ data: { bookingId } });
    await screen.findByText("취소된 예약입니다");

    const items = getStepperItems();
    expect(items.map((el) => el.textContent)).toEqual([
      expect.stringContaining("예약 접수"),
      expect.stringContaining("예약 취소"),
      expect.stringContaining("종료"),
    ]);
    // 결제 트랙 라벨은 사라져야 함
    expect(items.some((el) => /관리자 확인/.test(el.textContent ?? ""))).toBe(false);
    expect(items.some((el) => /예약 확정/.test(el.textContent ?? ""))).toBe(false);
    // 두 번째 단계가 활성
    expect(items[1].getAttribute("aria-current")).toBe("step");

    // 환불 안내(영업일 1~3일)는 입금 전이므로 노출되지 않음
    expect(screen.queryByText(REFUND_BUSINESS_DAYS_TEXT)).not.toBeInTheDocument();
    // 대신 추가 환불 절차 없음 안내가 보여야 함
    expect(
      screen.getByText("입금 전 단계에서 취소되어 추가 환불 절차는 없습니다."),
    ).toBeInTheDocument();
  });

  it("입금 후 취소: 인디케이터가 '예약 접수 / 환불 정보 기록 / 송금 확인 필요' 트랙으로 전환되고 실제 송금과 별도인 환불 안내가 노출", async () => {
    await setupCheckout(
      makeBookingRow({
        status: "confirmed",
        paid_at: "2026-05-01T00:00:00Z",
        depositor_name: "홍길동",
      }),
    );
    const checkout = await import("./checkout");
    render(<checkout.CheckoutPage />);
    await screen.findByText(/예약 정보/);

    await clickCancelFlow();
    await closeSuccessfulCancellation();
    expect(cancelBookingMock).toHaveBeenCalledExactlyOnceWith({ data: { bookingId } });
    await screen.findByText("취소된 예약입니다");

    const items = getStepperItems();
    expect(items.map((el) => el.textContent)).toEqual([
      expect.stringContaining("예약 접수"),
      expect.stringContaining("환불 정보 기록"),
      expect.stringContaining("송금 확인 필요"),
    ]);
    expect(items[1].getAttribute("aria-current")).toBe("step");

    // 환불 안내(영업일 1~3일)는 입금 후 취소에서만 보임
    await waitFor(() => {
      expect(screen.getByText(REFUND_BUSINESS_DAYS_TEXT)).toBeInTheDocument();
    });
    // 입금 전용 문구는 노출되지 않아야 함
    expect(
      screen.queryByText("입금 전 단계에서 취소되어 추가 환불 절차는 없습니다."),
    ).not.toBeInTheDocument();
    // 환불 진행 중임을 명시하는 본문 안내도 함께 노출
    expect(screen.getByText(/환불 승인 · 송금 대기/)).toBeInTheDocument();
  });
});
