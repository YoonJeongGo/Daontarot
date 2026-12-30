import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import {
  installRouteHarness,
  makeSupabaseClient,
  type SupabaseFixtures,
} from "@/test/route-harness";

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

// 서버 함수 모킹 — 실제 reportPaymentFn 은 createServerFn + requireSupabaseAuth
// 미들웨어를 통해 동작하므로 jsdom 환경에서는 직접 호출할 수 없습니다.
// 입금 보고가 성공한 결과를 그대로 돌려주는 fake 로 교체합니다.
const reportPaymentMock = vi.fn(
  async ({ data }: { data: { bookingId: string; depositorName: string } }) => ({
    ok: true,
    bookingId: data.bookingId,
    status: "pending_payment" as const,
    paidAt: null,
    reportedAt: "2026-06-03T01:00:00.000Z",
    depositorName: data.depositorName,
    alreadyReported: false,
  }),
);
vi.mock("@/lib/report-payment.functions", () => ({
  reportPaymentFn: reportPaymentMock,
}));
vi.mock("@/lib/profile.functions", () => ({
  saveProfileFn: vi.fn(async () => ({ ok: true })),
  saveDisplayNameFn: vi.fn(async () => ({ ok: true })),
}));
// useServerFn(fn) 은 보통 RPC 래퍼를 만들지만, 테스트에선 그냥 fn 을 그대로 돌려줍니다.
vi.mock("@tanstack/react-start", async () => {
  const actual =
    await vi.importActual<typeof import("@tanstack/react-start")>("@tanstack/react-start");
  return {
    ...actual,
    useServerFn: <T,>(fn: T) => fn,
  };
});

const tarotistFixture = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "daon",
  name: "다온",
  title: "타로 마스터",
  specialty: "연애",
  years: 10,
  rating: 4.9,
  reviews_count: 120,
  price_30min: 50000,
};

const bookingId = "22222222-2222-4222-8222-222222222222";
const userFixture = {
  id: "33333333-3333-4333-8333-333333333333",
  email: "u@example.com",
};

const paymentSettingsFixture = {
  bank_name: "카카오뱅크",
  account_number: "3333-12-3456789",
  account_holder: "다온",
  toss_link: null,
  instructions: null,
};

// 페이지 간 상태 전이를 시뮬레이션하기 위한 가변 예약 레코드.
// /consult INSERT → /checkout 입금 보고 후 운영자 확인 단계마다
// 이 객체를 patch 하고, 다음 단계의 픽스처로 사용합니다.
function makeBookingRow(
  overrides: Partial<{
    status: "pending_payment" | "confirmed";
    depositor_name: string | null;
    memo: string | null;
    paid_at: string | null;
    payment_status: string;
    deposit_reported_at: string | null;
  }> = {},
) {
  return {
    id: bookingId,
    booking_date: "2026-06-04",
    booking_time: "13:00:00",
    price: 50000,
    party_size: 1,
    duration_min: 30,
    payment_status: "unpaid",
    payment_environment: "live",
    contact_phone: null,
    status: "pending_payment" as const,
    depositor_name: null as string | null,
    memo: null as string | null,
    paid_at: null as string | null,
    pending_reschedule_date: null,
    pending_reschedule_time: null,
    reschedule_status: null,
    tarotist_id: tarotistFixture.id,
    user_id: userFixture.id,
    tarotists: { name: tarotistFixture.name, title: tarotistFixture.title },
    ...overrides,
  };
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date("2026-06-03T09:00:00+09:00"));
  toastSuccess.mockClear();
  toastError.mockClear();
  reportPaymentMock.mockClear();
  vi.spyOn(globalThis.crypto, "randomUUID").mockReturnValue(bookingId);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("E2E: /consult → /checkout 입금 보고 후 운영자 확인 → /mypage 예약 확정", () => {
  it(
    "예약 생성부터 결제 완료(예약 확정)까지 전체 흐름을 검증한다",
    { timeout: 15000 },
    async () => {
      const began = vi.getRealSystemTime();
      const phase = (name: string) => {
        if (process.env.DAON_TEST_PHASE_TRACE === "1")
          console.info("[payment-flow phase]", name, vi.getRealSystemTime() - began);
      };
      phase("start");
      // 모든 요일에 10:00–17:00 / 30분 슬롯이 열려 있도록 가용시간을 픽스처로 주입.
      // 이 데이터가 없으면 /consult 의 slot 그리드가 비어 13:00 슬롯이 렌더되지 않는다.
      const availabilityFixture = [0, 1, 2, 3, 4, 5, 6].map((dow) => ({
        day_of_week: dow,
        start_time: "10:00:00",
        end_time: "17:00:00",
        slot_duration_min: 30,
      }));

      // ===== Step A: /consult 에서 예약 생성 =====
      const consultBooking = makeBookingRow();
      // One user visits all three pages in the same application session. Keep
      // its mocked client/module graph and update only the stored fixture rows.
      // Resetting all modules at every navigation needlessly reloads the app
      // graph three times inside the flow's unchanged timeout.
      const scenario: SupabaseFixtures = {
        tarotists: { list: [tarotistFixture] },
        tarotist_availability: { list: availabilityFixture },
        bookings: { single: consultBooking },
        payment_settings: { single: paymentSettingsFixture },
      };
      const baseClient = makeSupabaseClient(scenario);
      const client = {
        ...baseClient,
        from: (table: string) => {
          const builder = baseClient.from(table);
          if (table !== "bookings") return builder;
          let creation: Record<string, unknown> | null = null;
          let projection = "";
          const originalSingle = builder.single as () => Promise<unknown>;
          builder.insert = (payload: Record<string, unknown>) => {
            creation = {
              ...payload,
              payment_status: "unpaid",
              payment_environment: "live",
              memo: payload.memo ?? null,
              contact_phone: payload.contact_phone ?? null,
            };
            Object.assign(consultBooking, creation);
            return builder;
          };
          builder.select = (columns: string) => {
            projection = columns;
            return builder;
          };
          builder.single = async () =>
            creation
              ? {
                  data: Object.fromEntries(
                    projection.split(",").map((column) => [column, creation![column]]),
                  ),
                  error: null,
                }
              : originalSingle();
          return builder;
        },
      };
      installRouteHarness({
        reset: true,
        auth: { user: userFixture },
        supabase: client,
        search: { bookingId },
      });

      const consult = await import("./consult");
      phase("consult imported");
      const consultUtils = render(<consult.ConsultPage />);

      const card = await screen.findByRole("button", { name: /다온/ }, { timeout: 3000 });
      fireEvent.click(card);

      const grid = await screen.findByTestId("consult-date-grid");
      const dateButtons = grid.querySelectorAll<HTMLButtonElement>("button");
      fireEvent.click(dateButtons[1]);

      const slot = await screen.findByTestId("slot-13:00");
      fireEvent.click(slot);

      fireEvent.click(await screen.findByRole("button", { name: /예약 접수하기/ }));

      await waitFor(() => {
        const messages = toastSuccess.mock.calls.map((c) => String(c[0]));
        expect(messages.some((m) => m.includes("예약이 접수되었습니다"))).toBe(true);
      });
      consultUtils.unmount();
      phase("booking created");
      toastSuccess.mockClear();

      // ===== Step B: /checkout 에서 입금 완료 보고 =====
      // 결제 보고 전: status=pending_payment, paid_at=null
      scenario.bookings = { single: makeBookingRow() };
      scenario.profiles = { single: { display_name: "홍길동", phone: "01012345678" } };

      const checkout = await import("./checkout");
      phase("checkout imported");
      const checkoutUtils = render(<checkout.CheckoutPage />);

      await screen.findByText(/예약 정보/);
      expect(screen.getByText(/50,000원/)).toBeInTheDocument();
      // 보고 전: '입금 완료 보고' 버튼이 노출
      const reportBtn = await screen.findByRole("button", {
        name: /입금 완료 보고/,
      });
      expect(reportBtn).toBeEnabled();

      fireEvent.change(screen.getByLabelText(/입금자명/), {
        target: { value: "홍길동" },
      });
      fireEvent.click(reportBtn);

      await waitFor(() => {
        const messages = toastSuccess.mock.calls.map((c) => String(c[0]));
        expect(messages.some((m) => m.includes("입금 보고가 접수됐어요"))).toBe(true);
      });
      expect(reportPaymentMock).toHaveBeenCalledExactlyOnceWith({
        data: {
          bookingId,
          depositorName: "홍길동",
          memo: null,
        },
      });
      expect(await screen.findByText("입금 확인 중")).toBeInTheDocument();
      expect(screen.queryByText("결제 확정 완료")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "예약 취소" })).toBeNull();
      expect(screen.queryByText("입금 계좌")).toBeNull();
      expect(screen.queryByRole("button", { name: "상담 일정 변경" })).toBeNull();
      const paymentResult = await reportPaymentMock.mock.results[0].value;
      expect(toastError).not.toHaveBeenCalled();
      checkoutUtils.unmount();
      phase("deposit reported");
      toastSuccess.mockClear();

      // ===== Step C: Simulate the separate bank receipt verification before loading mypage. =====
      const confirmedBooking = makeBookingRow({
        status: "confirmed",
        payment_status: "paid",
        deposit_reported_at: paymentResult.reportedAt,
        depositor_name: paymentResult.depositorName,
        paid_at: "2026-06-03T01:05:00.000Z",
      });

      // ===== Step D: /mypage 에서 '예약 확정' 배지 및 후속 UI 검증 =====
      scenario.bookings = { list: [confirmedBooking] };
      scenario.profiles = { single: { display_name: "홍길동", avatar_url: null } };
      scenario.user_preferences = {
        single: {
          booking_email_enabled: true,
          marketing_email_enabled: false,
          reading_email_enabled: true,
        },
      };

      const mypageMod = await import("./mypage");
      phase("mypage imported");
      const MyPage = mypageMod.Route.options.component as React.ComponentType;
      render(<MyPage />);

      // 예약 확정 배지가 보여야 한다
      const badge = await screen.findByText("예약 확정", undefined, {
        timeout: 3000,
      });
      expect(badge).toBeInTheDocument();

      // paid_at 이 채워졌으므로 '입금 안내' / '입금 확인 중' 버튼은 노출되지 않는다
      expect(screen.queryByRole("link", { name: /입금 안내/ })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /입금 확인 중/ })).not.toBeInTheDocument();

      // 카드에 타로이스트 이름/타이틀이 표시되어야 한다
      const tarotistText = await screen.findByTestId(`tarotist-text-${bookingId}`);
      expect(within(tarotistText).getByText(/다온/)).toBeInTheDocument();
      phase("finished");
    },
  );
});
