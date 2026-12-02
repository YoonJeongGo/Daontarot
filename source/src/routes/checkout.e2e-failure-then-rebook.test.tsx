import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient, makeRouterModule } from "@/test/route-harness";

/**
 * E2E: 결제 실패 후 재예약 흐름.
 *
 * 1) /checkout — 입금 보고 서버 함수가 실패한다.
 *    → 결과 확인 실패를 알리고 기존 예약과 입력을 유지한다. 자동 이동하지 않는다.
 * 2) 별도 /consult 방문 — 같은 상담사가 선택된 상태에서 다른 날/시간 슬롯을 골라
 *    새 예약을 만든다. bookings.insert 가 새로운 id 로 성공하고
 *    /checkout 으로 새 bookingId 와 함께 이동한다.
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
  saveDisplayNameFn: vi.fn(async () => ({ ok: true })),
  saveProfileFn: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@tanstack/react-start", async () => {
  const actual =
    await vi.importActual<typeof import("@tanstack/react-start")>("@tanstack/react-start");
  return { ...actual, useServerFn: <T,>(fn: T) => fn };
});

const tarotistId = "11111111-1111-4111-8111-111111111111";
const oldBookingId = "22222222-2222-4222-8222-222222222222";
const newBookingId = "33333333-3333-4333-8333-333333333333";
const userId = "44444444-4444-4444-8444-444444444444";

const tarotistFixture = {
  id: tarotistId,
  slug: "daon",
  name: "다온",
  title: "타로 마스터",
  specialty: "연애",
  years: 10,
  rating: 4.9,
  reviews_count: 120,
  price_30min: 50000,
};

const failedBooking = {
  id: oldBookingId,
  booking_date: "2099-05-01",
  booking_time: "13:00:00",
  price: 50000,
  party_size: 1,
  duration_min: 30,
  payment_status: "unpaid",
  payment_environment: "live",
  contact_phone: null,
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
let scheduleReady: Promise<void> = Promise.resolve();

function overrideRouter(search: Record<string, unknown>) {
  vi.doMock("@tanstack/react-router", async () => {
    const mod = await makeRouterModule(search);
    return { ...mod, useNavigate: () => navigateMock };
  });
}

/** consult 페이지용 supabase 클라이언트 — bookings.insert 는 새로운 id 로 성공한다. */
function makeConsultClient() {
  const availability = Array.from({ length: 7 }, (_, dow) => ({
    day_of_week: dow,
    start_time: "10:00:00",
    end_time: "17:00:00",
    slot_duration_min: 30,
  }));
  return {
    from(table: string) {
      let pendingInsert: Record<string, unknown> | null = null;
      let projection = "";
      const builder: Record<string, unknown> = {};
      const chain = () => builder;
      Object.assign(builder, {
        select: (columns: string) => {
          projection = columns;
          return builder;
        },
        insert: (p: Record<string, unknown>) => {
          pendingInsert = p;
          return builder;
        },
        update: chain,
        delete: chain,
        upsert: chain,
        eq: chain,
        filter: chain,
        neq: chain,
        in: chain,
        is: chain,
        order: chain,
        limit: chain,
        range: chain,
        gt: chain,
        gte: chain,
        lt: chain,
        lte: chain,
        like: chain,
        ilike: chain,
        maybeSingle: async () => {
          if (table === "bookings") return { data: failedBooking, error: null };
          if (table === "payment_settings") return { data: paymentSettingsFixture, error: null };
          if (table === "profiles")
            return { data: { display_name: "홍길동", phone: "01012345678" }, error: null };
          if (table === "app_settings") {
            return {
              data: {
                value: ["pending_payment", "confirmed"],
                updated_at: "2099-01-01T00:00:00Z",
              },
              error: null,
            };
          }
          return { data: null, error: null };
        },
        single: async () => {
          if (pendingInsert && table === "bookings") {
            const saved = {
              ...pendingInsert,
              payment_status: "unpaid",
              payment_environment: "live",
            } as Record<string, unknown>;
            return {
              data: Object.fromEntries(
                projection.split(",").map((column) => [column, saved[column]]),
              ),
              error: null,
            };
          }
          return { data: null, error: null };
        },
        then: (resolve: (v: { data: unknown; error: unknown }) => unknown) => {
          if (table === "tarotists") return resolve({ data: [tarotistFixture], error: null });
          if (table === "tarotist_availability")
            return resolve({ data: availability, error: null });
          return resolve({ data: [], error: null });
        },
      });
      return builder;
    },
    rpc: async (name: string) => {
      if (name === "get_tarotist_date_availability_range") await scheduleReady;
      return { data: [], error: null };
    },
    channel: () => {
      const ch: Record<string, unknown> = {};
      ch.on = () => ch;
      ch.subscribe = () => ch;
      return ch;
    },
    removeChannel: () => {},
    auth: makeSupabaseClient().auth,
  };
}

beforeEach(() => {
  cleanup();
  scheduleReady = Promise.resolve();
  toastSuccess.mockReset();
  toastError.mockReset();
  reportPaymentMock.mockReset();
  navigateMock.mockReset();
  vi.spyOn(globalThis.crypto, "randomUUID").mockReturnValue(newBookingId);
});
afterEach(() => vi.restoreAllMocks());

describe("E2E: 결제 실패 → 재예약", () => {
  it("입금 보고 실패 시 기존 예약을 유지하며, 별도로 선택한 새 예약 흐름도 동작한다", async () => {
    // ===== Step 1: /checkout — 결제 실패 =====
    reportPaymentMock.mockRejectedValueOnce(new Error("입금 보고 저장 실패: 네트워크 오류"));
    const search: Record<string, unknown> = { bookingId: oldBookingId };
    // Both screens belong to one caller session. Share its client and module
    // graph; only the deliberate destination changes after the first unmount.
    installRouteHarness({
      reset: true,
      auth: { user: { id: userId, email: "u@example.com" } },
      supabase: makeConsultClient(),
      search,
    });
    overrideRouter(search);

    const checkoutMod = await import("./checkout");
    const first = render(<checkoutMod.CheckoutPage />);
    await screen.findByText(/예약 정보/);

    fireEvent.change(screen.getByLabelText(/입금자명/), {
      target: { value: "홍길동" },
    });
    fireEvent.click(await screen.findByRole("button", { name: /입금 완료 보고/ }));

    await waitFor(() => {
      expect(reportPaymentMock).toHaveBeenCalledTimes(1);
      expect(
        toastError.mock.calls.some((c) =>
          String(c[0]).includes("입금 보고 결과를 확인하지 못했어요"),
        ),
      ).toBe(true);
      expect(navigateMock).not.toHaveBeenCalled();
      expect(screen.getByLabelText(/입금자명/)).toHaveValue("홍길동");
    });
    expect(toastSuccess).not.toHaveBeenCalled();
    first.unmount();

    // Separate, deliberate navigation to /consult; the failure itself never redirects.
    navigateMock.mockReset();
    toastSuccess.mockReset();
    toastError.mockReset();
    delete search.bookingId;
    search.tarotistId = tarotistId;

    // The counselor card can render before its date schedule has loaded.
    // Defer only this second screen's schedule response to exercise that boundary.
    let releaseSchedule!: () => void;
    scheduleReady = new Promise<void>((resolve) => {
      releaseSchedule = resolve;
    });
    const consultMod = await import("./consult");
    render(<consultMod.ConsultPage />);

    // 상담사 자동 선택 확인
    const card = await screen.findByRole("button", {
      name: /다온 타로 선생님/,
    });
    expect(card).toHaveAttribute("aria-pressed", "true");

    // 새 날짜(내일) → 슬롯 13:00 선택 → 예약 접수
    const grid = await screen.findByTestId("consult-date-grid");
    const dateButtons = grid.querySelectorAll<HTMLButtonElement>("button");
    expect(dateButtons[1]).toBeDisabled();
    releaseSchedule();
    await waitFor(() => expect(dateButtons[1]).toBeEnabled());
    fireEvent.click(dateButtons[1]);
    const slot = await screen.findByTestId("slot-13:00");
    await waitFor(() => expect(slot).toBeEnabled());
    fireEvent.click(slot);
    const confirm = await screen.findByRole("button", { name: /예약 접수하기/ });
    fireEvent.click(confirm);

    await waitFor(() => {
      expect(toastSuccess).toHaveBeenCalled();
      expect(navigateMock).toHaveBeenCalledWith({
        to: "/checkout",
        search: { bookingId: newBookingId },
      });
    });
    expect(toastError).not.toHaveBeenCalled();
  });
});
