import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
  Toaster: () => null,
}));

const userId = "33333333-3333-3333-3333-333333333333";
const bookingId = "55555555-5555-5555-5555-555555555555";

const baseBooking: {
  id: string;
  user_id: string;
  tarotist_id: string;
  booking_date: string;
  booking_time: string;
  status: "confirmed" | "pending_payment" | "completed" | "cancelled";
  paid_at: string | null;
  pending_reschedule_date: string | null;
  pending_reschedule_time: string | null;
  reschedule_status: null | "pending" | "approved" | "rejected";
  tarotists: { name: string; title: string } | null;
} = {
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

async function renderCase(opts: { tab: "change" | "history"; booking: typeof baseBooking }) {
  installRouteHarness({
    reset: true,
    auth: { user: { id: userId, email: "u@example.com" } },
    supabase: makeSupabaseClient({
      bookings: { single: opts.booking },
      tarotist_availability: { list: [] },
    }),
    search: { tab: opts.tab },
  });
  const router = await import("@tanstack/react-router");
  vi.spyOn(router, "useParams").mockReturnValue({ bookingId } as never);
  const mod = await import("./booking-change.$bookingId");
  const Component = mod.Route.options.component as React.ComponentType;
  render(<Component />);
  await waitFor(() => expect(screen.getByRole("tab", { name: /시간 변경/ })).toBeInTheDocument());
}

function getPanels() {
  const tabs = screen.getAllByRole("tab");
  const map: Record<string, HTMLElement> = {};
  for (const tab of tabs) {
    const key = /시간 변경/.test(tab.textContent ?? "") ? "change" : "history";
    const panelId = tab.getAttribute("aria-controls")!;
    map[key] = document.getElementById(panelId)!;
  }
  return map as { change: HTMLElement; history: HTMLElement };
}

/**
 * Radix Tabs marks the inactive panel with the `hidden` attribute and
 * data-state="inactive". It does NOT add aria-hidden because `hidden` already
 * removes the panel from the accessibility tree. We assert the consistent
 * shape: active panel is visible (no `hidden`, data-state="active"), inactive
 * panel is hidden (`hidden` attr present, data-state="inactive"), and neither
 * panel sets aria-hidden="true" while it is the active one.
 */
function expectPanelVisibility(panel: HTMLElement, state: "active" | "inactive") {
  expect(panel.getAttribute("role")).toBe("tabpanel");
  expect(panel.getAttribute("data-state")).toBe(state);
  if (state === "active") {
    expect(panel.hasAttribute("hidden")).toBe(false);
    // active panel must not be hidden from AT
    expect(panel.getAttribute("aria-hidden")).not.toBe("true");
  } else {
    expect(panel.hasAttribute("hidden")).toBe(true);
    // inactive panel may set aria-hidden, but if present it must be "true",
    // never "false" (which would conflict with the `hidden` attribute).
    const ah = panel.getAttribute("aria-hidden");
    expect(ah === null || ah === "true").toBe(true);
  }
}

type Case = {
  label: string;
  tab: "change" | "history";
  booking: typeof baseBooking;
};

const cases: Case[] = [
  {
    label: "reschedule_status=null, change tab",
    tab: "change",
    booking: { ...baseBooking, reschedule_status: null },
  },
  {
    label: "reschedule_status=null, history tab",
    tab: "history",
    booking: { ...baseBooking, reschedule_status: null },
  },
  {
    label: "reschedule_status=pending, change tab",
    tab: "change",
    booking: {
      ...baseBooking,
      reschedule_status: "pending",
      pending_reschedule_date: "2026-05-12",
      pending_reschedule_time: "15:00:00",
    },
  },
  {
    label: "reschedule_status=pending, history tab",
    tab: "history",
    booking: {
      ...baseBooking,
      reschedule_status: "pending",
      pending_reschedule_date: "2026-05-12",
      pending_reschedule_time: "15:00:00",
    },
  },
  {
    label: "reschedule_status=approved, change tab",
    tab: "change",
    booking: { ...baseBooking, reschedule_status: "approved" },
  },
  {
    label: "reschedule_status=approved, history tab",
    tab: "history",
    booking: { ...baseBooking, reschedule_status: "approved" },
  },
  {
    label: "reschedule_status=rejected, change tab",
    tab: "change",
    booking: { ...baseBooking, reschedule_status: "rejected" },
  },
  {
    label: "reschedule_status=rejected, history tab",
    tab: "history",
    booking: { ...baseBooking, reschedule_status: "rejected" },
  },
];

describe("booking-change panels — hidden / aria-hidden consistency", () => {
  beforeEach(() => {
    cleanup();
    vi.resetModules();
  });

  it.each(cases)("$label", async (c) => {
    await renderCase({ tab: c.tab, booking: c.booking });
    const panels = getPanels();
    expectPanelVisibility(panels[c.tab], "active");
    const other = c.tab === "change" ? "history" : "change";
    expectPanelVisibility(panels[other], "inactive");

    // Cross-check: exactly one panel is visible at any time
    const visible = [panels.change, panels.history].filter((p) => !p.hasAttribute("hidden"));
    expect(visible).toHaveLength(1);
  });
});
