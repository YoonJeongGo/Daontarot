import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

vi.mock("@/lib/toast-dedupe", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
  Toaster: () => null,
}));

const userId = "33333333-3333-3333-3333-333333333333";
const bookingId = "77777777-7777-7777-7777-777777777777";

const baseBooking = {
  id: bookingId,
  user_id: userId,
  tarotist_id: "11111111-1111-1111-1111-111111111111",
  booking_date: "2026-05-10",
  booking_time: "13:00:00",
  status: "pending_payment" as string,
  paid_at: null as string | null,
  pending_reschedule_date: null,
  pending_reschedule_time: null,
  reschedule_status: null as string | null,
  tarotists: { name: "다온", title: "타로 마스터" },
};

async function renderWith(booking: Record<string, unknown>) {
  const availability = Array.from({ length: 7 }, (_, dow) => ({
    day_of_week: dow,
    start_time: "10:00:00",
    end_time: "12:00:00",
    slot_duration_min: 30,
  }));
  const base = makeSupabaseClient({
    bookings: { single: booking },
    tarotist_availability: { list: availability },
  });
  const supabase = {
    ...base,
    rpc: async () => ({ data: [], error: null }),
    channel: () => {
      const ch: Record<string, unknown> = {};
      Object.assign(ch, {
        on: () => ch,
        subscribe: () => ch,
        unsubscribe: () => {},
      });
      return ch;
    },
    removeChannel: () => {},
  };
  installRouteHarness({
    reset: true,
    auth: { user: { id: userId, email: "u@example.com" } },
    supabase: supabase as never,
    search: { tab: "change" },
  });
  const router = await import("@tanstack/react-router");
  vi.spyOn(router, "useParams").mockReturnValue({ bookingId } as never);
  const mod = await import("./booking-change.$bookingId");
  const Component = mod.Route.options.component as React.ComponentType;
  render(<Component />);
  if (booking.status === "pending_payment" && (booking.paid_at || booking.deposit_reported_at)) {
    await waitFor(() =>
      expect(document.body.textContent).toContain("입금 확인 중에는 예약을 변경할 수 없어요"),
    );
  } else
    await waitFor(() => expect(document.querySelector("[data-approval-action]")).not.toBeNull());
}

const action = () => document.querySelector("[data-approval-action]") as HTMLButtonElement;
const guidance = () => document.querySelector("[data-approval-state]") as HTMLElement;

describe("/booking-change/{id} — CTA matrix by paid_at", () => {
  beforeEach(() => {
    cleanup();
    vi.resetModules();
  });

  it("paid_at=null (입금 대기): 상담사 정보 노출 + 즉시 변경 CTA('변경 저장'), 초기 disabled", async () => {
    await renderWith({ ...baseBooking, paid_at: null, status: "pending_payment" });
    // 상담사 이름/타이틀 노출
    const text = document.body.textContent ?? "";
    expect(text).toContain("다온");
    expect(text).toContain("타로 마스터");
    expect(text).toContain("입금 대기");
    // CTA = none(즉시 변경) + 초기 비활성
    const btn = action();
    expect(btn.getAttribute("data-approval-action")).toBe("none");
    expect(btn.textContent).toMatch(/변경 저장/);
    expect(btn.disabled).toBe(true);
    expect(guidance().getAttribute("data-approval-state")).toBe("none");
  });

  it.each([{ paid_at: "2026-05-02T00:00:00Z" }, { deposit_reported_at: "2026-05-02T00:00:00Z" }])(
    "입금 대조 중에는 변경을 차단하고 고객센터를 안내한다 %j",
    async (overrides) => {
      await renderWith({ ...baseBooking, ...overrides, status: "pending_payment" });
      expect(document.body.textContent).toContain("고객센터에 입금·취소 문의");
      expect(document.body.textContent).toContain("다시 이체하지 마세요");
      expect(action()).toBeNull();
      expect(guidance()).toBeNull();
    },
  );

  it("paid_at=set + status=confirmed (결제 완료): 변경 승인 요청 CTA, 초기 disabled", async () => {
    await renderWith({
      ...baseBooking,
      paid_at: "2026-05-02T00:00:00Z",
      status: "confirmed",
    });
    expect(document.body.textContent ?? "").toContain("결제 완료");
    const btn = action();
    expect(btn.getAttribute("data-approval-action")).toBe("idle");
    expect(btn.disabled).toBe(true);
  });

  it("변경 승인 상태 매트릭스: pending/approved/rejected는 모두 초기 disabled를 유지", async () => {
    for (const status of ["pending", "approved", "rejected"] as const) {
      cleanup();
      await renderWith({
        ...baseBooking,
        paid_at: "2026-05-02T00:00:00Z",
        status: "confirmed",
        reschedule_status: status,
      });
      const btn = action();
      expect(btn.getAttribute("data-approval-action"), `state=${status}`).toBe(status);
      expect(btn.disabled, `state=${status}`).toBe(true);
    }
  });
});
