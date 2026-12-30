import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

// Capture sonner toasts so we can assert the "payment success" message
// without rendering the real <Toaster />.
const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    error: (...args: unknown[]) => toastError(...args),
  },
  Toaster: () => null,
}));

const reportPaymentMock = vi.fn(
  async ({ data }: { data: { bookingId: string; depositorName: string } }) => ({
    ok: true,
    bookingId: data.bookingId,
    status: "pending_payment",
    paidAt: null,
    reportedAt: "2026-06-03T01:00:00.000Z",
    depositorName: data.depositorName,
    alreadyReported: false,
  }),
);
vi.mock("@/lib/report-payment.functions", () => ({ reportPaymentFn: reportPaymentMock }));
vi.mock("@/lib/profile.functions", () => ({
  saveDisplayNameFn: vi.fn(async () => ({ ok: true })),
  saveProfileFn: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@tanstack/react-start", async () => ({
  ...(await vi.importActual<typeof import("@tanstack/react-start")>("@tanstack/react-start")),
  useServerFn: <T,>(fn: T) => fn,
}));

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
const userId = "33333333-3333-4333-8333-333333333333";
const bookingFixture = {
  id: bookingId,
  booking_date: "2026-06-04",
  booking_time: "13:00:00",
  price: 50000,
  party_size: 1,
  duration_min: 30,
  user_id: userId,
  tarotist_id: tarotistFixture.id,
  payment_status: "unpaid",
  payment_environment: "live",
  contact_phone: null,
  status: "pending_payment",
  depositor_name: null,
  memo: "상담용 비공개 내용".repeat(75),
  deposit_note: null,
  tarotists: { name: "다온", title: "타로 마스터" },
};

const paymentSettingsFixture = {
  bank_name: "카카오뱅크",
  account_number: "3333-12-3456789",
  account_holder: "다온",
  toss_link: null,
  instructions: null,
};

const userFixture = {
  id: userId,
  email: "u@example.com",
};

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

describe("/consult → /checkout payment success integration", () => {
  it("submits a reservation, then files an 입금 완료 보고 on checkout", async () => {
    // INSERT returns exactly the stored fields selected by the current caller;
    // checkout reads the same booking, including its stored participant count.
    const baseSupabase = makeSupabaseClient({
      tarotists: { list: [tarotistFixture] },
      tarotist_availability: {
        list: [0, 1, 2, 3, 4, 5, 6].map((day_of_week) => ({
          day_of_week,
          start_time: "10:00",
          end_time: "17:00",
          slot_duration_min: 30,
        })),
      },
      profiles: { single: { display_name: "홍길동", phone: "01012345678" } },
      bookings: { single: bookingFixture },
      payment_settings: { single: paymentSettingsFixture },
    });
    const fakeSupabase = {
      ...baseSupabase,
      from: (table: string) => {
        const builder = baseSupabase.from(table);
        if (table !== "bookings") return builder;
        let creation: Record<string, unknown> | null = null;
        let projection = "";
        const originalSingle = builder.single as () => Promise<unknown>;
        builder.insert = (payload: Record<string, unknown>) => {
          creation = { ...payload, payment_status: "unpaid", payment_environment: "live" };
          Object.assign(bookingFixture, creation);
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
      supabase: fakeSupabase,
      search: { bookingId },
    });

    // ---- Step A: render /consult and submit a booking ----
    const consult = await import("./consult");
    const consultUtils = render(<consult.ConsultPage />);

    const card = await screen.findByRole("button", { name: /다온/ }, { timeout: 3000 });
    fireEvent.click(card);

    const grid = await screen.findByTestId("consult-date-grid");
    const dateButtons = grid.querySelectorAll<HTMLButtonElement>("button");
    fireEvent.click(dateButtons[1]);

    const slot = await screen.findByTestId("slot-13:00");
    fireEvent.click(slot);

    const confirm = await screen.findByRole("button", {
      name: /예약 접수하기/,
    });
    fireEvent.click(confirm);

    await waitFor(() => {
      expect(toastSuccess).toHaveBeenCalledWith(
        expect.stringContaining("예약이 접수되었습니다"),
        expect.objectContaining({ id: expect.any(String) }),
      );
    });

    // Unmount /consult before mounting /checkout to avoid duplicate DOM.
    consultUtils.unmount();
    toastSuccess.mockClear();

    // ---- Step B: render /checkout for the new bookingId and report payment ----
    const checkout = await import("./checkout");
    render(<checkout.CheckoutPage />);

    // Booking summary should appear once the load promise resolves.
    await screen.findByText(/예약 정보/);
    expect(screen.getByText(/50,000원/)).toBeInTheDocument();

    expect(screen.getByLabelText(/입금 메모/)).toHaveValue("");
    const depositorInput = screen.getByLabelText(/입금자명/) as HTMLInputElement;
    fireEvent.change(depositorInput, { target: { value: "홍길동" } });

    const reportBtn = screen.getByRole("button", { name: /입금 완료 보고/ });
    fireEvent.click(reportBtn);

    // A report only requests bank verification.
    await waitFor(() => {
      expect(toastSuccess).toHaveBeenCalledWith(
        expect.stringContaining("입금 보고가 접수됐어요"),
        expect.objectContaining({ id: expect.any(String) }),
      );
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
    expect(toastError).not.toHaveBeenCalled();
  });
});
