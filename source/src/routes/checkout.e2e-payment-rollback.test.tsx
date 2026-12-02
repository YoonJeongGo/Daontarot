import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

// 토스트 캡쳐 — 실제 <Toaster /> 없이 호출 여부만 검증합니다.
const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    error: (...args: unknown[]) => toastError(...args),
  },
  Toaster: () => null,
}));

// 서버 함수 모킹 — jsdom 에서 createServerFn + auth 미들웨어를 통과시킬 수 없으므로
// 가벼운 fake 로 교체해 실패/성공 경로를 명시적으로 제어합니다.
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
  return {
    ...actual,
    useServerFn: <T,>(fn: T) => fn,
  };
});

// Capture useNavigate calls so we can assert the failure/cancel flow
// redirects users back to /consult with the original tarotistId pre-filled.
// We override AFTER installRouteHarness runs (which itself doMocks
// @tanstack/react-router); the helper does the override per-test below.
const navigateMock = vi.fn();
function overrideNavigate(search: Record<string, unknown>) {
  vi.doMock("@tanstack/react-router", async () => {
    const actual =
      await vi.importActual<typeof import("@tanstack/react-router")>("@tanstack/react-router");
    return {
      ...actual,
      Link: ({ children, ...props }: { children?: React.ReactNode } & Record<string, unknown>) => {
        const {
          activeProps: _a,
          activeOptions: _o,
          preload: _p,
          ...rest
        } = props as Record<string, unknown>;
        return <a {...(rest as Record<string, unknown>)}>{children as React.ReactNode}</a>;
      },
      useNavigate: () => navigateMock,
      useRouter: () => ({ invalidate: () => {} }),
      useSearch: () => search,
      useParams: () => ({}),
      createFileRoute: ((path: string) => {
        const inner = (
          actual.createFileRoute as unknown as (p: string) => (opts: unknown) => unknown
        )(path);
        return (opts: unknown) => {
          const route = inner(opts) as Record<string, unknown>;
          route.useSearch = () => search;
          route.useParams = () => ({});
          return route;
        };
      }) as unknown as typeof actual.createFileRoute,
    };
  });
}

const bookingId = "22222222-2222-2222-2222-222222222222";
const tarotistId = "11111111-1111-1111-1111-111111111111";
const userFixture = {
  id: "33333333-3333-3333-3333-333333333333",
  email: "u@example.com",
};

const paymentSettingsFixture = {
  bank_name: "카카오뱅크",
  account_number: "3333-12-3456789",
  account_holder: "다온",
  toss_link: null,
  instructions: null,
};

function makeBookingRow(
  overrides: Partial<{
    status: "pending_payment" | "confirmed" | "cancelled";
    depositor_name: string | null;
    paid_at: string | null;
  }> = {},
) {
  return {
    id: bookingId,
    booking_date: "2099-05-01",
    booking_time: "13:00:00",
    price: 50000,
    status: "pending_payment" as const,
    depositor_name: null as string | null,
    memo: null as string | null,
    paid_at: null as string | null,
    tarotist_id: tarotistId,
    user_id: userFixture.id,
    tarotists: { name: "다온", title: "타로 마스터" },
    ...overrides,
  };
}

function setupCheckout(bookingRow: ReturnType<typeof makeBookingRow>) {
  cancelBookingMock.mockImplementation(async ({ data }: { data: { bookingId: string } }) => {
    Object.assign(bookingRow, {
      status: "cancelled",
      refund_amount: 0,
      refund_policy_applied: "not_paid",
    });
    return {
      ok: true,
      bookingId: data.bookingId,
      status: "cancelled",
      refundAmount: 0,
      refundPolicy: "not_paid",
      cancelledAt: "2026-10-25T00:00:00.000Z",
      hoursUntilStart: 1000,
      alreadyCancelled: false,
    };
  });
  installRouteHarness({
    reset: true,
    auth: { user: userFixture },
    supabase: makeSupabaseClient({
      bookings: { single: bookingRow },
      payment_settings: { single: paymentSettingsFixture },
      profiles: { single: { display_name: "홍길동", phone: "01012345678" } },
    }),
    search: { bookingId },
  });
  // Override the router mock so navigate() calls are captured.
  overrideNavigate({ bookingId });
}

beforeEach(() => {
  toastSuccess.mockClear();
  toastError.mockClear();
  reportPaymentMock.mockReset();
  cancelBookingMock.mockReset();
  navigateMock.mockReset();
});

describe("E2E: 결제 실패 / 취소 시 예약 상태 롤백", () => {
  it("입금 보고 응답이 실패하면 결과 불명 안내와 입력을 유지하고 재예약을 강요하지 않는다", async () => {
    // 서버 함수는 실패를 던진다 → bookings 가 paid_at 으로 전이되어선 안 됨.
    reportPaymentMock.mockRejectedValueOnce(new Error("입금 보고 저장 실패: 네트워크 오류"));
    setupCheckout(makeBookingRow());

    const checkout = await import("./checkout");
    render(<checkout.CheckoutPage />);
    await screen.findByText(/예약 정보/);

    // 입금자명 입력 → 입금 완료 보고 클릭
    fireEvent.change(screen.getByLabelText(/입금자명/), {
      target: { value: "홍길동" },
    });
    const reportBtn = await screen.findByRole("button", {
      name: /입금 완료 보고/,
    });
    fireEvent.click(reportBtn);

    // Lost-response failures keep the existing booking and entered depositor.
    await waitFor(() => {
      expect(reportPaymentMock).toHaveBeenCalledTimes(1);
      const errors = toastError.mock.calls.map((c) => String(c[0]));
      expect(errors.some((m) => m.includes("입금 보고 결과를 확인하지 못했어요"))).toBe(true);
    });
    await waitFor(() => {
      expect(navigateMock).not.toHaveBeenCalled();
      expect(screen.getByLabelText(/입금자명/)).toHaveValue("홍길동");
    });
    // 예약 확정 토스트는 절대 뜨면 안 된다.
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(screen.queryByText("결제 확정 완료")).not.toBeInTheDocument();
    expect(reportBtn).toBeEnabled();
    expect(cancelBookingMock).not.toHaveBeenCalled();
  });

  it("'예약 취소'를 확정하면 status=cancelled 로 전이되고 예약 선택 화면(/consult)으로 되돌린다", async () => {
    setupCheckout(makeBookingRow());

    const checkout = await import("./checkout");
    render(<checkout.CheckoutPage />);
    await screen.findByText(/예약 정보/);

    // 다이얼로그 트리거 — 푸터 우측의 '예약 취소' 버튼.
    // (AlertDialogAction 도 같은 텍스트를 쓰므로 첫 번째 트리거만 누른다.)
    const cancelTriggers = screen.getAllByRole("button", {
      name: /예약 취소/,
    });
    fireEvent.click(cancelTriggers[0]);

    // 다이얼로그 내부의 확정 액션 클릭
    const confirm = await screen.findByRole("button", { name: "예약 취소" });
    expect(confirm).toBeDisabled();
    expect(cancelBookingMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox", { name: /예약 취소에 동의/ }));
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);

    // 결제 취소 안내 토스트가 떠야 함
    await waitFor(() => {
      const messages = toastSuccess.mock.calls.map((c) => String(c[0]));
      expect(messages.some((m) => m.includes("예약이 취소되었습니다"))).toBe(true);
    });
    // /consult 로 되돌리고, 원래 선택했던 tarotistId 를 search 로 전달해
    // 사용자가 곧장 같은 상담사를 다시 고를 수 있게 한다.
    await waitFor(() => {
      expect(navigateMock).toHaveBeenCalledWith({
        to: "/consult",
        search: { tarotistId },
      });
    });
    expect(cancelBookingMock).toHaveBeenCalledExactlyOnceWith({ data: { bookingId } });
    expect(await screen.findByText("취소된 예약입니다")).toBeInTheDocument();
    expect(toastError).not.toHaveBeenCalled();
    // 서버 입금 보고는 호출조차 되지 않아야 함
    expect(reportPaymentMock).not.toHaveBeenCalled();
  });
});
