import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
  Toaster: () => null,
}));

const userId = "33333333-3333-3333-3333-333333333333";
const bookingId = "55555555-5555-5555-5555-555555555555";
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
  const router = await import("@tanstack/react-router");
  vi.spyOn(router, "useParams").mockReturnValue({ bookingId } as never);
  const mod = await import("./booking-change.$bookingId");
  const Component = mod.Route.options.component as React.ComponentType;
  render(<Component />);
  await waitFor(() => {
    expect(screen.getByRole("tab", { name: /시간 변경/ })).toBeInTheDocument();
  });
}

function getTabStates() {
  const tabs = screen.getAllByRole("tab");
  const change = tabs.find((t) => /시간 변경/.test(t.textContent ?? ""))!;
  const history = tabs.find((t) => /변경 내역/.test(t.textContent ?? ""))!;
  return {
    change: change.getAttribute("data-state"),
    history: history.getAttribute("data-state"),
  };
}

describe("booking-change tab — casing & whitespace fallback", () => {
  beforeEach(() => {
    cleanup();
    vi.resetModules();
  });

  const cases: Array<[string, unknown]> = [
    ["History (capitalized)", "History"],
    ["HISTORY (uppercase)", "HISTORY"],
    ["hIsToRy (mixed)", "hIsToRy"],
    ["leading space", " history"],
    ["trailing space", "history "],
    ["surrounding spaces", " history "],
    ["leading tab", "\thistory"],
    ["double space", "history  "],
  ];

  it.each(cases)("activates 시간 변경 (and not 변경 내역) for tab=%s", async (_label, value) => {
    await renderWithTab(value);
    const states = getTabStates();
    expect(states.change).toBe("active");
    expect(states.history).toBe("inactive");
  });

  it("activates 변경 내역 only for the exact 'history' string", async () => {
    await renderWithTab("history");
    const states = getTabStates();
    expect(states.history).toBe("active");
    expect(states.change).toBe("inactive");
  });
});
