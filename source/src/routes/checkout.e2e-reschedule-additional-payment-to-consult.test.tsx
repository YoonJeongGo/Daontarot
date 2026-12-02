import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient, makeRouterModule } from "@/test/route-harness";

/**
 * E2E: 재예약(reschedule)으로 인해 /checkout 에서 추가 결제를 완료한 뒤
 * 사용자가 /consult 로 되돌아가는 흐름.
 *
 *  1) 결제가 최종 확정(alreadyReported=false, status="confirmed")되는 경우
 *  2) 이미 접수되어 관리자 승인 대기 중(alreadyReported=true,
 *     status="pending_payment") 인 경우
 *
 *  두 시나리오 모두 성공 토스트와 함께 /consult(tarotistId 유지) 로 이동해야 한다.
 */

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (...a: unknown[]) => toastSuccess(...a),
    error: (...a: unknown[]) => toastError(...a),
  },
  Toaster: () => null,
}));
vi.mock("@/lib/toast-dedupe", () => ({
  toast: Object.assign((..._a: unknown[]) => undefined, {
    success: toastSuccess,
    error: toastError,
  }),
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

const tarotistId = "11111111-1111-1111-1111-111111111111";
const bookingId = "22222222-2222-2222-2222-222222222222";
const userId = "44444444-4444-4444-4444-444444444444";

const rescheduleBooking = {
  id: bookingId,
  booking_date: "2099-06-01",
  booking_time: "14:00:00",
  price: 60000,
  status: "pending_payment" as const,
  depositor_name: null,
  memo: null,
  paid_at: null,
  tarotist_id: tarotistId,
  user_id: userId,
  tarotists: { name: "다온", title: "타로 마스터" },
};

const paymentSettingsFixture = {
  bank_name: "카카오뱅크",
  account_number: "3333-12-3456789",
  account_holder: "다온",
  toss_link: null,
  instructions: null,
};

const navigateMock = vi.fn();

function overrideRouter(search: Record<string, unknown>) {
  vi.doMock("@tanstack/react-router", async () => {
    const mod = await makeRouterModule(search);
    return { ...mod, useNavigate: () => navigateMock };
  });
}

async function mountCheckoutWithReschedule() {
  installRouteHarness({
    reset: true,
    auth: { user: { id: userId, email: "u@example.com" } },
    supabase: makeSupabaseClient({
      bookings: { single: rescheduleBooking },
      payment_settings: { single: paymentSettingsFixture },
      tarotist_availability: {
        list: Array.from({ length: 7 }, (_, day_of_week) => ({
          day_of_week,
          start_time: "10:00",
          end_time: "22:00",
          slot_duration_min: 30,
        })),
      },
      profiles: { single: { display_name: "홍길동", phone: "01012345678" } },
    }),
    search: { bookingId, reschedule: true },
  });
  overrideRouter({ bookingId, reschedule: true });
  const mod = await import("./checkout");
  return render(<mod.CheckoutPage />);
}

async function submitDeposit() {
  await screen.findByText(/예약 정보/);
  fireEvent.change(screen.getByLabelText(/입금자명/), {
    target: { value: "홍길동" },
  });
  fireEvent.click(await screen.findByRole("button", { name: /입금 완료 보고/ }));
}

beforeEach(() => {
  cleanup();
  toastSuccess.mockReset();
  toastError.mockReset();
  reportPaymentMock.mockReset();
  navigateMock.mockReset();
});

describe("E2E: 재예약 추가 결제 성공 → /consult 복귀", () => {
  it("결제가 최종 확정되면 성공 토스트 후 /consult 로 이동한다", async () => {
    reportPaymentMock.mockResolvedValueOnce({
      ok: true,
      bookingId,
      status: "confirmed",
      paidAt: "2099-01-01T00:00:00Z",
      depositorName: "홍길동",
      alreadyReported: false,
    });

    await mountCheckoutWithReschedule();
    await submitDeposit();

    await waitFor(() => {
      expect(reportPaymentMock).toHaveBeenCalledTimes(1);
      expect(navigateMock).toHaveBeenCalledWith({
        to: "/consult",
        search: { tarotistId },
      });
    });
    expect(toastSuccess.mock.calls.some((c) => String(c[0]).includes("재예약 결제가 완료"))).toBe(
      true,
    );
    expect(toastError).not.toHaveBeenCalled();
  });

  it("결제가 이미 접수돼 관리자 승인 대기 중이면 안내 토스트 후 /consult 로 이동한다", async () => {
    reportPaymentMock.mockResolvedValueOnce({
      ok: true,
      bookingId,
      status: "pending_payment",
      paidAt: "2099-01-01T00:00:00Z",
      depositorName: "홍길동",
      alreadyReported: true,
    });

    await mountCheckoutWithReschedule();
    await submitDeposit();

    await waitFor(() => {
      expect(reportPaymentMock).toHaveBeenCalledTimes(1);
      expect(navigateMock).toHaveBeenCalledWith({
        to: "/consult",
        search: { tarotistId },
      });
    });
    expect(
      toastSuccess.mock.calls.some((c) =>
        String(c[0]).includes("입금 보고 후 자동으로 예약이 확정"),
      ),
    ).toBe(true);
    expect(toastError).not.toHaveBeenCalled();
  });
});
