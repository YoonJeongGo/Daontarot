import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
  Toaster: () => null,
}));

const userId = "33333333-3333-3333-3333-333333333333";
const bookingId = "66666666-6666-6666-6666-666666666666";

const baseBooking = {
  id: bookingId,
  user_id: userId,
  tarotist_id: "11111111-1111-1111-1111-111111111111",
  booking_date: "2026-05-10",
  booking_time: "13:00:00",
  status: "confirmed" as const,
  paid_at: "2026-05-01T00:00:00Z",
  pending_reschedule_date: null,
  pending_reschedule_time: null,
  reschedule_status: null as string | null,
  tarotists: { name: "다온", title: "타로 마스터" },
};

async function renderWith(booking: Record<string, unknown>) {
  installRouteHarness({
    reset: true,
    auth: { user: { id: userId, email: "u@example.com" } },
    supabase: makeSupabaseClient({
      bookings: { single: booking },
      tarotist_availability: { list: [] },
    }),
    search: { tab: "change" },
  });
  const router = await import("@tanstack/react-router");
  vi.spyOn(router, "useParams").mockReturnValue({ bookingId } as never);
  const mod = await import("./booking-change.$bookingId");
  const Component = mod.Route.options.component as React.ComponentType;
  render(<Component />);
  await waitFor(() => expect(document.querySelector("[data-approval-state]")).not.toBeNull());
}

function getGuidance() {
  return document.querySelector("[data-approval-state]") as HTMLElement;
}
function getActionButton() {
  return document.querySelector("[data-approval-action]") as HTMLButtonElement;
}

describe("booking-change — approval state UI", () => {
  beforeEach(() => {
    cleanup();
    vi.resetModules();
  });

  it("none: 결제 전(즉시 변경) 안내와 '변경 저장' 골드 버튼", async () => {
    await renderWith({
      ...baseBooking,
      status: "pending_payment",
      paid_at: null,
      reschedule_status: null,
    });
    const g = getGuidance();
    expect(g.getAttribute("data-approval-state")).toBe("none");
    expect(g.textContent).toMatch(/24시간 전까지 무료로 변경/);
    const btn = getActionButton();
    expect(btn.getAttribute("data-approval-action")).toBe("none");
    expect(btn.textContent).toMatch(/변경 저장/);
    expect(btn.className).toMatch(/bg-gold-gradient/);
  });

  it("idle: 결제 완료 + reschedule_status null → 변경 승인 요청 안내/버튼", async () => {
    await renderWith({ ...baseBooking, reschedule_status: null });
    const g = getGuidance();
    expect(g.getAttribute("data-approval-state")).toBe("idle");
    expect(g.textContent).toMatch(/관리자의 변경 승인이 필요/);
    const btn = getActionButton();
    expect(btn.getAttribute("data-approval-action")).toBe("idle");
    expect(btn.textContent).toMatch(/변경 승인 요청 보내기/);
    expect(btn.className).toMatch(/bg-gold-gradient/);
  });

  it("pending: 대기 중 안내(blue tone)와 '변경 승인 요청 갱신하기' 버튼", async () => {
    await renderWith({ ...baseBooking, reschedule_status: "pending" });
    const g = getGuidance();
    expect(g.getAttribute("data-approval-state")).toBe("pending");
    expect(g.className).toMatch(/blue-500/);
    expect(g.textContent).toMatch(/변경 승인 대기 중/);
    const btn = getActionButton();
    expect(btn.getAttribute("data-approval-action")).toBe("pending");
    expect(btn.textContent).toMatch(/변경 승인 요청 갱신하기/);
    expect(btn.className).toMatch(/bg-gold-gradient/);
  });

  it("approved: 승인 안내(emerald tone)와 outline 스타일의 '새 변경 승인 요청' 버튼", async () => {
    await renderWith({ ...baseBooking, reschedule_status: "approved" });
    const g = getGuidance();
    expect(g.getAttribute("data-approval-state")).toBe("approved");
    expect(g.className).toMatch(/emerald-500/);
    expect(g.textContent).toMatch(/승인되어/);
    const btn = getActionButton();
    expect(btn.getAttribute("data-approval-action")).toBe("approved");
    expect(btn.textContent).toMatch(/새 변경 승인 요청 보내기/);
    // outline variant uses gold border, not gold gradient background
    expect(btn.className).not.toMatch(/bg-gold-gradient/);
    expect(btn.className).toMatch(/border-gold/);
  });

  it("rejected: 반려 안내(destructive tone)와 '변경 승인 다시 요청하기' 골드 버튼", async () => {
    await renderWith({ ...baseBooking, reschedule_status: "rejected" });
    const g = getGuidance();
    expect(g.getAttribute("data-approval-state")).toBe("rejected");
    expect(g.className).toMatch(/destructive/);
    expect(g.textContent).toMatch(/반려/);
    const btn = getActionButton();
    expect(btn.getAttribute("data-approval-action")).toBe("rejected");
    expect(btn.textContent).toMatch(/변경 승인 다시 요청하기/);
    expect(btn.className).toMatch(/bg-gold-gradient/);
  });
});
