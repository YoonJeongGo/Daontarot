import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

// ---- sonner toasts ----
const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    error: (...args: unknown[]) => toastError(...args),
  },
  Toaster: () => null,
}));

// react-day-picker는 jsdom에서 다루기 번거롭기 때문에, 날짜 선택 UI를
// 테스트가 직접 컨트롤할 수 있도록 단순한 버튼 묶음으로 모킹한다.
// onSelect를 그대로 호출하므로 체크아웃의 setEditDate 흐름은 실제와 동일하다.
vi.mock("@/components/ui/calendar", () => ({
  Calendar: ({ onSelect }: { onSelect?: (d: Date | undefined) => void }) => (
    <div data-testid="mock-calendar">
      <button
        type="button"
        data-testid="pick-day-1"
        onClick={() => onSelect?.(new Date("2099-05-01T00:00:00"))}
      >
        2099-05-01
      </button>
      <button
        type="button"
        data-testid="pick-day-2"
        onClick={() => onSelect?.(new Date("2099-05-02T00:00:00"))}
      >
        2099-05-02
      </button>
      <button
        type="button"
        data-testid="pick-day-3"
        onClick={() => onSelect?.(new Date("2099-05-03T00:00:00"))}
      >
        2099-05-03
      </button>
    </div>
  ),
}));

const userFixture = {
  id: "33333333-3333-3333-3333-333333333333",
  email: "u@example.com",
};
const bookingId = "22222222-2222-2222-2222-222222222222";
const tarotistId = "11111111-1111-1111-1111-111111111111";

function makeBooking() {
  return {
    id: bookingId,
    booking_date: "2099-05-01",
    booking_time: "13:00:00",
    price: 50000,
    status: "pending_payment",
    depositor_name: null,
    memo: null,
    paid_at: null,
    tarotist_id: tarotistId,
    tarotists: { name: "다온", title: "타로 마스터" },
  };
}

const paymentSettingsFixture = {
  bank_name: "카카오뱅크",
  account_number: "3333-12-3456789",
  account_holder: "다온",
  toss_link: null,
  instructions: null,
};

/**
 * 날짜별로 booked 슬롯을 다르게 응답하는 Supabase fake.
 * rpc 호출 인자(_booking_date)를 모두 캡쳐해 호출 횟수/순서를 검증한다.
 * `delayMs`가 주어지면 응답을 지연시켜 동시 호출(레이스) 시나리오를 만든다.
 */
function makeSupabaseWithSlotsByDate(
  booking: ReturnType<typeof makeBooking>,
  slotsByDate: Record<string, string[]>,
  options: { delayMs?: number; resolveOrder?: "fifo" | "lifo" } = {},
) {
  const base = makeSupabaseClient({
    bookings: { single: booking },
    payment_settings: { single: paymentSettingsFixture },
    tarotist_availability: {
      list: Array.from({ length: 7 }, (_, day_of_week) => ({
        day_of_week,
        start_time: "10:00",
        end_time: "22:00",
        slot_duration_min: 30,
      })),
    },
  });
  const rpcCalls: Array<{ fn: string; params: Record<string, unknown> | undefined }> = [];
  // 응답을 외부에서 트리거할 수 있도록 보관해두면 동시 요청 시 응답 순서를 뒤바꿀 수 있다.
  const pending: Array<{
    date: string;
    resolve: (v: { data: Array<{ booking_time: string }>; error: null }) => void;
  }> = [];

  return {
    supabase: {
      ...base,
      rpc: (fn: string, params?: Record<string, unknown>) => {
        // The date-rule RPC is a separate prerequisite, not an occupied-slot
        // request. Keep this scenario's slot counts/delays scoped to its RPC.
        if (fn !== "get_occupied_booking_starts") return base.rpc(fn, params);
        rpcCalls.push({ fn, params });
        const date = String(params?._booking_date ?? "");
        const slots = slotsByDate[date] ?? [];
        const payload = {
          data: slots.map((t) => ({ booking_time: `${t}:00` })),
          error: null as null,
        };
        if (options.delayMs) {
          return new Promise((resolve) => {
            pending.push({ date, resolve });
            setTimeout(() => {
              // 등록 순서가 아니라 호출 순서대로 풀기 위해 자기 자신을 큐에서 제거
              const idx = pending.findIndex((p) => p.resolve === resolve);
              if (idx >= 0) pending.splice(idx, 1);
              resolve(payload);
            }, options.delayMs);
          });
        }
        return Promise.resolve(payload);
      },
    } as unknown as ReturnType<typeof makeSupabaseClient>,
    rpcCalls,
  };
}

async function enterEditMode() {
  fireEvent.click(await screen.findByRole("button", { name: /상담 일정 변경/ }));
  // 첫 슬롯 로딩이 끝날 때까지 대기
  await screen.findByTestId("edit-slot-10:00");
}

async function openDatePopover() {
  // PopoverTrigger 안의 "날짜 선택" 또는 현재 날짜 텍스트가 들어있는 버튼
  const popoverTriggers = screen.getAllByRole("button");
  const trigger = popoverTriggers.find((b) => /2099-05|날짜 선택/.test(b.textContent ?? ""));
  if (!trigger) throw new Error("date popover trigger not found");
  fireEvent.click(trigger);
  await screen.findByTestId("mock-calendar");
}

describe("/checkout 인라인 편집 — 날짜 변경 슬롯 로딩 무결성", () => {
  beforeEach(() => {
    toastSuccess.mockClear();
    toastError.mockClear();
  });

  it("날짜를 바꾸면 새 날짜의 슬롯이 정확히 갱신된다 (rpc 인자에 새 날짜 포함)", async () => {
    const booking = makeBooking();
    const { supabase, rpcCalls } = makeSupabaseWithSlotsByDate(booking, {
      "2099-05-01": ["14:00"], // 첫 화면: 14:00만 막힘
      "2099-05-02": ["10:00", "10:30", "11:00"], // 다른 날: 오전 슬롯 막힘
    });
    installRouteHarness({
      reset: true,
      auth: { user: userFixture },
      supabase,
      search: { bookingId },
    });
    const checkout = await import("./checkout");
    render(<checkout.CheckoutPage />);

    await enterEditMode();

    // 첫 진입 시 5/1 기준으로 14:00이 비활성
    await waitFor(() => {
      expect(screen.getByTestId("edit-slot-14:00")).toBeDisabled();
    });
    expect(screen.getByTestId("edit-slot-10:00")).not.toBeDisabled();

    // 날짜를 5/2로 변경
    await openDatePopover();
    fireEvent.click(screen.getByTestId("pick-day-2"));

    // 새 날짜 슬롯이 반영될 때까지 대기 (10:00이 disabled로 바뀌어야 함)
    await waitFor(() => {
      expect(screen.getByTestId("edit-slot-10:00")).toBeDisabled();
    });
    expect(screen.getByTestId("edit-slot-10:30")).toBeDisabled();
    expect(screen.getByTestId("edit-slot-11:00")).toBeDisabled();
    // 5/1에서 막혀있던 14:00은 다시 활성
    expect(screen.getByTestId("edit-slot-14:00")).not.toBeDisabled();

    // rpc는 두 날짜에 대해 한 번씩만 호출됐어야 한다.
    const dates = rpcCalls.map((c) => c.params?._booking_date);
    expect(dates).toEqual(["2099-05-01", "2099-05-02"]);
    expect(rpcCalls.every((c) => c.fn === "get_occupied_booking_starts")).toBe(true);
  });

  it("편집 진입 후 무관한 입력(입금자명) 변경은 중복 rpc 요청을 발생시키지 않는다", async () => {
    const booking = makeBooking();
    const { supabase, rpcCalls } = makeSupabaseWithSlotsByDate(booking, {
      "2099-05-01": ["14:00"],
    });
    installRouteHarness({
      reset: true,
      auth: { user: userFixture },
      supabase,
      search: { bookingId },
    });
    const checkout = await import("./checkout");
    render(<checkout.CheckoutPage />);

    await enterEditMode();
    await waitFor(() => expect(rpcCalls).toHaveLength(1));

    // 입금자명 입력을 여러 번 바꿔도 슬롯 RPC는 다시 호출되면 안 된다.
    const depositor = screen.getByLabelText(/입금자명/) as HTMLInputElement;
    fireEvent.change(depositor, { target: { value: "홍" } });
    fireEvent.change(depositor, { target: { value: "홍길" } });
    fireEvent.change(depositor, { target: { value: "홍길동" } });

    // 메모도 변경
    const memo = screen.getByLabelText(/메모/) as HTMLTextAreaElement;
    fireEvent.change(memo, { target: { value: "abc" } });

    // 충분한 시간을 흘려보내도 RPC는 그대로 1회.
    await new Promise((r) => setTimeout(r, 50));
    expect(rpcCalls).toHaveLength(1);
  });

  it("빠르게 날짜를 두 번 바꿔도(레이스) UI에는 마지막으로 선택한 날짜의 슬롯이 남는다", async () => {
    const booking = makeBooking();
    // 5/2 응답은 느리게, 5/3 응답은 빠르게 — 순서가 뒤집힐 수 있는 시나리오
    const slotsByDate: Record<string, string[]> = {
      "2099-05-01": ["14:00"],
      "2099-05-02": ["10:00", "10:30", "11:00"],
      "2099-05-03": ["20:00", "20:30", "21:00"],
    };
    // 첫 로딩(5/1)은 즉시, 이후 변경분에 대해서만 지연을 주는 방식이 까다로워서,
    // 모든 호출을 균일하게 지연시키되 5/2 → 5/3 순으로 빠르게 트리거한다.
    const { supabase, rpcCalls } = makeSupabaseWithSlotsByDate(booking, slotsByDate, {
      delayMs: 40,
    });
    installRouteHarness({
      reset: true,
      auth: { user: userFixture },
      supabase,
      search: { bookingId },
    });
    const checkout = await import("./checkout");
    render(<checkout.CheckoutPage />);

    await enterEditMode();
    // 첫 호출(5/1) 응답 완료 대기
    await waitFor(() => {
      expect(screen.getByTestId("edit-slot-14:00")).toBeDisabled();
    });

    // 5/2 → 5/3 빠른 연속 선택
    await openDatePopover();
    fireEvent.click(screen.getByTestId("pick-day-2"));
    // popover가 열린 상태에서 다른 날짜를 즉시 다시 누른다.
    fireEvent.click(screen.getByTestId("pick-day-3"));

    // 모든 지연 응답이 정리될 때까지 대기
    await act(async () => {
      await new Promise((r) => setTimeout(r, 120));
    });

    // 최종 UI는 5/3 기준이어야 한다.
    await waitFor(() => {
      expect(screen.getByTestId("edit-slot-20:00")).toBeDisabled();
      expect(screen.getByTestId("edit-slot-21:00")).toBeDisabled();
    });
    // 5/2에서 막혔던 10:00은 다시 활성
    expect(screen.getByTestId("edit-slot-10:00")).not.toBeDisabled();
    // 5/1에서 막혔던 14:00도 다시 활성
    expect(screen.getByTestId("edit-slot-14:00")).not.toBeDisabled();

    // rpc는 호출된 순서대로 5/1, 5/2, 5/3 정확히 3회.
    const dates = rpcCalls.map((c) => c.params?._booking_date);
    expect(dates).toEqual(["2099-05-01", "2099-05-02", "2099-05-03"]);
  });
});
