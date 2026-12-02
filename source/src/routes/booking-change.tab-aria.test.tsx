import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, cleanup, act } from "@testing-library/react";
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

function getTabs() {
  const tabs = screen.getAllByRole("tab");
  const change = tabs.find((t) => /시간 변경/.test(t.textContent ?? ""))!;
  const history = tabs.find((t) => /변경 내역/.test(t.textContent ?? ""))!;
  return { change, history };
}

describe("booking-change tabs — ARIA accessibility", () => {
  beforeEach(() => {
    cleanup();
    vi.resetModules();
  });

  it("exposes a tablist with two role=tab elements", async () => {
    await renderWithTab("change");
    expect(screen.getByRole("tablist")).toBeInTheDocument();
    expect(screen.getAllByRole("tab")).toHaveLength(2);
  });

  it("active tab has aria-selected=true and inactive=false (change)", async () => {
    await renderWithTab("change");
    const { change, history } = getTabs();
    expect(change.getAttribute("aria-selected")).toBe("true");
    expect(history.getAttribute("aria-selected")).toBe("false");
    // roving tabindex: inactive tab is removed from tab order
    expect(history.getAttribute("tabindex")).toBe("-1");
    // disabled state should not be set
    expect(change.hasAttribute("aria-disabled")).toBe(false);
    expect(history.hasAttribute("aria-disabled")).toBe(false);
    // data-state mirrors aria-selected
    expect(change.getAttribute("data-state")).toBe("active");
    expect(history.getAttribute("data-state")).toBe("inactive");
  });

  it("active tab has aria-selected=true and inactive=false (history)", async () => {
    await renderWithTab("history");
    const { change, history } = getTabs();
    expect(history.getAttribute("aria-selected")).toBe("true");
    expect(change.getAttribute("aria-selected")).toBe("false");
    expect(change.getAttribute("tabindex")).toBe("-1");
  });

  it("each tab controls a panel via aria-controls and the active panel is visible", async () => {
    await renderWithTab("change");
    const { change, history } = getTabs();
    const changePanelId = change.getAttribute("aria-controls");
    const historyPanelId = history.getAttribute("aria-controls");
    expect(changePanelId).toBeTruthy();
    expect(historyPanelId).toBeTruthy();
    expect(changePanelId).not.toBe(historyPanelId);

    const activePanel = document.getElementById(changePanelId!);
    expect(activePanel).not.toBeNull();
    expect(activePanel!.getAttribute("role")).toBe("tabpanel");
    expect(activePanel!.getAttribute("aria-labelledby")).toBe(change.id);
    expect(activePanel!.getAttribute("data-state")).toBe("active");
  });

  it("invalid tab values keep aria-selected on 시간 변경", async () => {
    await renderWithTab("bogus");
    const { change, history } = getTabs();
    expect(change.getAttribute("aria-selected")).toBe("true");
    expect(history.getAttribute("aria-selected")).toBe("false");
  });
});
