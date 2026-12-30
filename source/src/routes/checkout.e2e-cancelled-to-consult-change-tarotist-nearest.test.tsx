import { defaultParseSearch, defaultStringifySearch } from "@tanstack/router-core";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient, makeRouterModule } from "@/test/route-harness";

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

const tarotist1 = {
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

const tarotist2 = {
  id: "10000000-0000-4000-8000-000000000002",
  slug: "raon",
  name: "라온",
  title: "타로 리더",
  specialty: "직장",
  years: 8,
  rating: 4.8,
  reviews_count: 95,
  price_30min: 45000,
};

const bookingId = "20000000-0000-4000-8000-000000000001";
const userFixture = { id: "30000000-0000-4000-8000-000000000001", email: "u@example.com" };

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
  tarotist_id: tarotist1.id,
  user_id: userFixture.id,
  tarotists: { name: tarotist1.name, title: tarotist1.title },
};

const paymentSettingsFixture = {
  bank_name: "카카오뱅크",
  account_number: "3333-12-3456789",
  account_holder: "다온",
  toss_link: null,
  instructions: null,
};

// 2026-06-03 = 수요일 (day_of_week=3)
const FIXED_NOW = new Date("2026-06-01T12:00:00Z");

describe("E2E: 취소→새로 예약하기→상담사 변경 시 시간이 무효이면 직접 재선택", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(FIXED_NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("13:00이 불가능하면 14:00을 직접 고르기 전까지 예약 접수를 막는다", async () => {
    // checkout (cancelled)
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
    await screen.findByText(/취소된 예약입니다/);
    await screen.findByText(/^새로 예약하기$/);
    const rebookLink = await screen.findByRole("link", { name: "새로 예약하기" });
    const rebookUrl = new URL(rebookLink.getAttribute("href")!, "https://local.invalid");
    const resumedSearch = defaultParseSearch(rebookUrl.search);
    expect(rebookUrl.pathname).toBe("/consult");
    expect(resumedSearch).toEqual({
      tarotistId: tarotist1.id,
      date: "2026-06-03",
      time: "13:00",
      partySize: 3,
    });
    checkoutUtils.unmount();

    // consult with prefill — tarotist2 는 수요일 14:00~17:00 → 13:00 슬롯 없음
    vi.resetModules();
    const availabilityRows = [
      {
        tarotist_id: tarotist1.id,
        day_of_week: 3,
        start_time: "10:00",
        end_time: "18:00",
        slot_duration_min: 30,
        is_active: true,
      },
      {
        tarotist_id: tarotist2.id,
        day_of_week: 3,
        start_time: "14:00",
        end_time: "17:00",
        slot_duration_min: 30,
        is_active: true,
      },
    ];
    const baseClient = makeSupabaseClient({
      tarotists: { list: [tarotist1, tarotist2] },
    });
    const supabase = {
      ...baseClient,
      from: (table: string) => {
        if (table !== "tarotist_availability") return baseClient.from(table);
        const filters: { col: string; val: unknown }[] = [];
        const builder: Record<string, unknown> = {};
        const chain = () => builder;
        Object.assign(builder, {
          select: chain,
          eq: (col: string, val: unknown) => {
            filters.push({ col, val });
            return builder;
          },
          order: chain,
          limit: chain,
          then: (resolve: (v: { data: unknown; error: null }) => unknown) => {
            const data = availabilityRows.filter((r) =>
              filters.every((f) => (r as Record<string, unknown>)[f.col] === f.val),
            );
            return resolve({ data, error: null });
          },
        });
        return builder;
      },
    };
    installRouteHarness({
      reset: false,
      auth: { user: userFixture },
      supabase: supabase as ReturnType<typeof makeSupabaseClient>,
      search: resumedSearch,
    });

    const consultMod = await import("./consult");
    render(<consultMod.ConsultPage />);

    // Prefill 확인: 13:00 슬롯이 선택된 상태로 표시된다.
    const firstCard = await screen.findByRole("button", {
      name: /다온 타로 선생님/,
    });
    expect(firstCard).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "3명" })).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => {
      expect(screen.getByTestId("slot-13:00")).toHaveAttribute("aria-pressed", "true");
    });
    expect(screen.getByText(/다온 · 2026년 6\/3 13:00 \(한국 시간\)/)).toBeInTheDocument();

    // 상담사 변경 → 라온 (수요일 14:00~17:00)
    const secondCard = await screen.findByRole("button", {
      name: /라온 타로 선생님/,
    });
    fireEvent.click(secondCard);

    await waitFor(() => {
      expect(secondCard).toHaveAttribute("aria-pressed", "true");
    });

    // 13:00 슬롯은 더 이상 존재하지 않는다.
    await waitFor(() => {
      expect(screen.queryByTestId("slot-13:00")).not.toBeInTheDocument();
    });

    // 원래 선택은 요약에 남아도 유효하지 않은 시간으로 접수할 수 없다.
    const next = await screen.findByTestId("slot-14:00");
    expect(next).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText(/라온 · 2026년 6\/3 13:00 \(한국 시간\)/)).toBeInTheDocument();
    expect(await screen.findByText(/선택한 시간은 예약할 수 없습니다/)).toBeVisible();
    const submit = screen.getByRole("button", { name: "예약 접수하기" });
    expect(submit).toBeDisabled();

    fireEvent.click(next);
    expect(next).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/라온 · 2026년 6\/3 14:00 \(한국 시간\)/)).toBeVisible();
    expect(screen.queryByText(/선택한 시간은 예약할 수 없습니다/)).not.toBeInTheDocument();
    expect(submit).toBeEnabled();
    expect(screen.getByRole("button", { name: "3명" })).toHaveAttribute("aria-pressed", "true");
  });
});
