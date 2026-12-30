import { defaultParseSearch, defaultStringifySearch } from "@tanstack/router-core";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient, makeRouterModule } from "@/test/route-harness";

// Toast capture — checkout renders <Toaster /> references but we mock sonner
// so tests don't need the DOM toaster.
const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    error: (...args: unknown[]) => toastError(...args),
  },
  Toaster: () => null,
}));

vi.mock("@tanstack/react-start", async () => {
  const actual =
    await vi.importActual<typeof import("@tanstack/react-start")>("@tanstack/react-start");
  return {
    ...actual,
    useServerFn: <T,>(fn: T) => fn,
  };
});

vi.mock("@/lib/report-payment.functions", () => ({
  reportPaymentFn: vi.fn(async () => ({
    status: "confirmed",
    paidAt: new Date().toISOString(),
    depositorName: "홍길동",
  })),
}));
vi.mock("@/lib/profile.functions", () => ({
  saveDisplayNameFn: vi.fn(async () => ({ ok: true })),
  saveProfileFn: vi.fn(async () => ({ ok: true })),
}));

const tarotistFixture = {
  id: "10000000-0000-4000-8000-000000000001",
  slug: "daon",
  name: "다온",
  title: "타로 마스터",
  specialty: "연애",
  years: 10,
  rating: 4.9,
  reviews_count: 120,
  price_30min: 50000,
};

const bookingId = "20000000-0000-4000-8000-000000000001";
const userFixture = {
  id: "30000000-0000-4000-8000-000000000001",
  email: "u@example.com",
};

const bookingFixture = {
  id: bookingId,
  booking_date: "2026-06-03",
  booking_time: "13:00:00",
  price: 150000,
  party_size: 3,
  duration_min: 30,
  payment_status: "unpaid",
  payment_environment: "live",
  status: "cancelled" as const,
  depositor_name: null as string | null,
  memo: null as string | null,
  paid_at: null as string | null,
  tarotist_id: tarotistFixture.id,
  user_id: userFixture.id,
  tarotists: { name: tarotistFixture.name, title: tarotistFixture.title },
};

const paymentSettingsFixture = {
  bank_name: "카카오뱅크",
  account_number: "3333-12-3456789",
  account_holder: "다온",
  toss_link: null,
  instructions: null,
};

// 2026-06-01 is Monday; 2026-06-03 is Wednesday (day_of_week=3).
const FIXED_NOW = new Date("2026-06-01T12:00:00Z");

describe("E2E: 취소된 예약 → 새로 예약하기 → consult prefill 복원", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(FIXED_NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("checkout '새로 예약하기'가 consult로 tarotistId·date·time을 전달하고 선택 UI가 복원된다", async () => {
    // ===== Step 1: checkout (cancelled booking) =====
    installRouteHarness({
      reset: true,
      auth: { user: userFixture },
      supabase: makeSupabaseClient({
        bookings: { single: bookingFixture },
        payment_settings: { single: paymentSettingsFixture },
        profiles: { single: { display_name: "홍길동", phone: "01012345678" } },
      }),
      search: { bookingId },
    });

    vi.doMock("@tanstack/react-router", async () => {
      const router = await makeRouterModule({ bookingId });
      return {
        ...router,
        Link: (props: Parameters<typeof router.Link>[0]) =>
          router.Link({
            ...props,
            href:
              String(props.to ?? "#") +
              defaultStringifySearch((props.search ?? {}) as Record<string, unknown>),
          }),
      };
    });
    const checkoutMod = await import("./checkout");
    const checkoutUtils = render(<checkoutMod.CheckoutPage />);

    // Cancelled banner should be visible.
    await screen.findByText(/취소된 예약입니다/);

    // The "새로 예약하기" action must exist.
    const newBookingBtn = await screen.findByText(/^새로 예약하기$/);
    expect(newBookingBtn).toBeInTheDocument();

    const rebookLink = await screen.findByRole("link", { name: "새로 예약하기" });
    const rebookUrl = new URL(rebookLink.getAttribute("href")!, "https://local.invalid");
    const resumedSearch = defaultParseSearch(rebookUrl.search);
    expect(rebookUrl.pathname).toBe("/consult");
    expect(resumedSearch).toEqual({
      tarotistId: tarotistFixture.id,
      date: "2026-06-03",
      time: "13:00",
      partySize: 3,
    });
    checkoutUtils.unmount();

    // ===== Step 2: consult with prefill params =====
    vi.resetModules();
    installRouteHarness({
      reset: false,
      auth: { user: userFixture },
      supabase: makeSupabaseClient({
        tarotists: { list: [tarotistFixture] },
        tarotist_availability: {
          list: [
            {
              day_of_week: 3,
              start_time: "10:00",
              end_time: "18:00",
              slot_duration_min: 30,
            },
          ],
        },
      }),
      search: resumedSearch,
    });

    const consultMod = await import("./consult");
    render(<consultMod.ConsultPage />);

    // 1) Tarotist is auto-selected (pinned to top + aria-pressed).
    const tarotistCard = await screen.findByRole("button", {
      name: /다온 타로 선생님/,
    });
    expect(tarotistCard).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "3명" })).toHaveAttribute("aria-pressed", "true");

    // 2) Date prefill causes slot area to render.
    await waitFor(() => {
      expect(screen.getByTestId("slot-13:00")).toHaveAttribute("aria-pressed", "true");
    });

    // 3) Prefilled time slot is visually selected.
    const slot = screen.getByTestId("slot-13:00");
    expect(slot.className).toContain("border-gold");
    expect(slot.className).toContain("bg-gold/15");
    expect(slot.className).toContain("text-gold");

    // 4) Booking summary shows the restored selection.
    expect(screen.getByText(/다온 · 2026년 6\/3 13:00 \(한국 시간\)/)).toBeInTheDocument();
  });
});
