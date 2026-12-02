import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
  Toaster: () => null,
}));

const userId = "33333333-3333-3333-3333-333333333333";
const bookingId = "44444444-4444-4444-4444-444444444444";
const bookingFixture = {
  id: bookingId,
  user_id: userId,
  tarotist_id: "11111111-1111-1111-1111-111111111111",
  booking_date: "2026-05-10",
  booking_time: "13:00:00",
  status: "confirmed",
  paid_at: "2026-05-01T00:00:00Z",
  pending_reschedule_date: null,
  pending_reschedule_time: null,
  reschedule_status: null,
  tarotists: { name: "다온", title: "타로 마스터" },
};

async function renderWithTab(tab: unknown) {
  installRouteHarness({
    reset: true,
    auth: { user: { id: userId, email: "u@example.com" } },
    supabase: makeSupabaseClient({
      bookings: { single: bookingFixture },
      tarotist_availability: { list: [] },
    }),
    search: { tab },
  });
  // useParams in the harness returns {}, so stub it for this route.
  const router = await import("@tanstack/react-router");
  vi.spyOn(router, "useParams").mockReturnValue({ bookingId } as never);

  const mod = await import("./booking-change.$bookingId");
  const Component = mod.Route.options.component as React.ComponentType;
  render(<Component />);
  // Wait until the booking finishes loading and tabs render.
  await waitFor(() => {
    expect(screen.getByRole("tab", { name: /시간 변경/ })).toBeInTheDocument();
  });
}

function activeTabName() {
  const tabs = screen.getAllByRole("tab");
  const active = tabs.find((t) => t.getAttribute("data-state") === "active");
  return active?.textContent?.trim() ?? null;
}

describe("booking-change tab follows URL search.tab", () => {
  beforeEach(() => {
    cleanup();
    vi.resetModules();
  });

  it("activates 변경 내역 tab when search.tab=history", async () => {
    await renderWithTab("history");
    expect(activeTabName()).toMatch(/변경 내역/);
  });

  it("activates 시간 변경 tab when search.tab=change", async () => {
    await renderWithTab("change");
    expect(activeTabName()).toMatch(/시간 변경/);
  });

  it("falls back to 시간 변경 tab for unknown search.tab", async () => {
    await renderWithTab("bogus");
    expect(activeTabName()).toMatch(/시간 변경/);
  });

  it("falls back to 시간 변경 tab when search.tab is missing", async () => {
    await renderWithTab(undefined);
    expect(activeTabName()).toMatch(/시간 변경/);
  });
});
