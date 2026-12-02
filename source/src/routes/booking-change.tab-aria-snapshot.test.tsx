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

/**
 * Stable, ARIA-focused shape of the tab UI.
 * We avoid full DOM snapshots (class names, ids) so the snapshot stays
 * resilient to styling changes while still asserting the active/inactive
 * accessibility contract for both tabs and their panels.
 */
function snapshotTabsAria() {
  const tabs = screen.getAllByRole("tab").map((tab) => {
    const panelId = tab.getAttribute("aria-controls");
    const panel = panelId ? document.getElementById(panelId) : null;
    return {
      name: (tab.textContent ?? "").replace(/\s+/g, " ").trim(),
      ariaSelected: tab.getAttribute("aria-selected"),
      dataState: tab.getAttribute("data-state"),
      tabindex: tab.getAttribute("tabindex"),
      panel: panel
        ? {
            role: panel.getAttribute("role"),
            dataState: panel.getAttribute("data-state"),
            labelledByMatchesTab: panel.getAttribute("aria-labelledby") === tab.id,
            hidden: panel.hasAttribute("hidden"),
          }
        : null,
    };
  });
  return tabs;
}

describe("booking-change tabs — ARIA snapshot", () => {
  beforeEach(() => {
    cleanup();
    vi.resetModules();
  });

  it("renders the expected ARIA shape when 시간 변경 is active", async () => {
    await renderWithTab("change");
    expect(snapshotTabsAria()).toMatchInlineSnapshot(`
      [
        {
          "ariaSelected": "true",
          "dataState": "active",
          "name": "시간 변경",
          "panel": {
            "dataState": "active",
            "hidden": false,
            "labelledByMatchesTab": true,
            "role": "tabpanel",
          },
          "tabindex": "-1",
        },
        {
          "ariaSelected": "false",
          "dataState": "inactive",
          "name": "변경 내역",
          "panel": {
            "dataState": "inactive",
            "hidden": true,
            "labelledByMatchesTab": true,
            "role": "tabpanel",
          },
          "tabindex": "-1",
        },
      ]
    `);
  });

  it("renders the expected ARIA shape when 변경 내역 is active", async () => {
    await renderWithTab("history");
    expect(snapshotTabsAria()).toMatchInlineSnapshot(`
      [
        {
          "ariaSelected": "false",
          "dataState": "inactive",
          "name": "시간 변경",
          "panel": {
            "dataState": "inactive",
            "hidden": true,
            "labelledByMatchesTab": true,
            "role": "tabpanel",
          },
          "tabindex": "-1",
        },
        {
          "ariaSelected": "true",
          "dataState": "active",
          "name": "변경 내역",
          "panel": {
            "dataState": "active",
            "hidden": false,
            "labelledByMatchesTab": true,
            "role": "tabpanel",
          },
          "tabindex": "-1",
        },
      ]
    `);
  });
});
