import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
  Toaster: () => null,
}));

const userId = "33333333-3333-3333-3333-333333333333";
const bookingId = "55555555-5555-5555-5555-555555555555";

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
  reschedule_status: null,
  tarotists: { name: "다온", title: "타로 마스터" },
};

async function renderWith(opts: {
  tab?: unknown;
  booking?: Record<string, unknown> | null;
  availability?: unknown[];
}) {
  installRouteHarness({
    reset: true,
    auth: { user: { id: userId, email: "u@example.com" } },
    supabase: makeSupabaseClient({
      bookings: { single: opts.booking ?? baseBooking },
      tarotist_availability: { list: opts.availability ?? [] },
    }),
    search: { tab: opts.tab ?? "change" },
  });
  const router = await import("@tanstack/react-router");
  vi.spyOn(router, "useParams").mockReturnValue({ bookingId } as never);
  const mod = await import("./booking-change.$bookingId");
  const Component = mod.Route.options.component as React.ComponentType;
  render(<Component />);
}

function assertAriaIntact(activeName: RegExp, inactiveName: RegExp) {
  const tablist = screen.getByRole("tablist");
  expect(tablist).toBeInTheDocument();
  const tabs = screen.getAllByRole("tab");
  expect(tabs).toHaveLength(2);

  const active = tabs.find((t) => activeName.test(t.textContent ?? ""))!;
  const inactive = tabs.find((t) => inactiveName.test(t.textContent ?? ""))!;

  expect(active.getAttribute("aria-selected")).toBe("true");
  expect(inactive.getAttribute("aria-selected")).toBe("false");
  expect(active.getAttribute("data-state")).toBe("active");
  expect(inactive.getAttribute("data-state")).toBe("inactive");
  expect(inactive.getAttribute("tabindex")).toBe("-1");

  for (const tab of tabs) {
    const panelId = tab.getAttribute("aria-controls");
    expect(panelId).toBeTruthy();
    const panel = document.getElementById(panelId!);
    expect(panel).not.toBeNull();
    expect(panel!.getAttribute("role")).toBe("tabpanel");
    expect(panel!.getAttribute("aria-labelledby")).toBe(tab.id);
  }
}

describe("booking-change tabs — ARIA stays intact across booking edge cases", () => {
  beforeEach(() => {
    cleanup();
    vi.resetModules();
  });

  it("reschedule_status is null and pending fields are null", async () => {
    await renderWith({
      booking: {
        ...baseBooking,
        reschedule_status: null,
        pending_reschedule_date: null,
        pending_reschedule_time: null,
      },
    });
    await waitFor(() => screen.getByRole("tab", { name: /시간 변경/ }));
    assertAriaIntact(/시간 변경/, /변경 내역/);
  });

  it("reschedule_status=pending with pending fields populated (history active)", async () => {
    await renderWith({
      tab: "history",
      booking: {
        ...baseBooking,
        reschedule_status: "pending",
        pending_reschedule_date: "2026-05-12",
        pending_reschedule_time: "15:00:00",
      },
    });
    await waitFor(() => screen.getByRole("tab", { name: /변경 내역/ }));
    assertAriaIntact(/변경 내역/, /시간 변경/);
  });

  it("reschedule_status=approved", async () => {
    await renderWith({
      tab: "history",
      booking: { ...baseBooking, reschedule_status: "approved" },
    });
    await waitFor(() => screen.getByRole("tab", { name: /변경 내역/ }));
    assertAriaIntact(/변경 내역/, /시간 변경/);
  });

  it("reschedule_status=rejected", async () => {
    await renderWith({
      booking: { ...baseBooking, reschedule_status: "rejected" },
    });
    await waitFor(() => screen.getByRole("tab", { name: /시간 변경/ }));
    assertAriaIntact(/시간 변경/, /변경 내역/);
  });

  it("status=pending_payment with no paid_at and null tarotists", async () => {
    await renderWith({
      booking: {
        ...baseBooking,
        status: "pending_payment",
        paid_at: null,
        tarotists: null,
      },
    });
    await waitFor(() => screen.getByRole("tab", { name: /시간 변경/ }));
    assertAriaIntact(/시간 변경/, /변경 내역/);
  });

  it("status=completed (cannot change) still renders intact tab ARIA", async () => {
    await renderWith({
      booking: { ...baseBooking, status: "completed" },
    });
    await waitFor(() => screen.getByRole("tab", { name: /시간 변경/ }));
    assertAriaIntact(/시간 변경/, /변경 내역/);
  });

  it("availability is empty — tab ARIA still intact", async () => {
    await renderWith({ availability: [] });
    await waitFor(() => screen.getByRole("tab", { name: /시간 변경/ }));
    assertAriaIntact(/시간 변경/, /변경 내역/);
  });
});
