import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { stubBookingChangeSlots } from "@/test/booking-change-harness";
import { makeAuthModule, makeRouterModule, makeSupabaseClient } from "@/test/route-harness";

vi.mock("@/lib/toast-dedupe", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));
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
  pending_reschedule_date: null as string | null,
  pending_reschedule_time: null as string | null,
  reschedule_status: null as string | null,
  tarotists: { name: "다온", title: "타로 마스터" },
};

async function setup(booking: Record<string, unknown>) {
  vi.resetModules();
  const availability = Array.from({ length: 7 }, (_, dow) => ({
    day_of_week: dow,
    start_time: "10:00:00",
    end_time: "12:00:00",
    slot_duration_min: 30,
  }));
  const client = {
    // Include notification channel subscription/removal used by SiteHeader.
    ...makeSupabaseClient(),
    from(table: string) {
      const builder: Record<string, unknown> = {};
      const chain = () => builder;
      Object.assign(builder, {
        select: chain,
        insert: chain,
        update: chain,
        delete: chain,
        upsert: chain,
        eq: chain,
        neq: chain,
        in: chain,
        is: chain,
        order: chain,
        limit: chain,
        range: chain,
        gte: chain,
        lte: chain,
        gt: chain,
        lt: chain,
        maybeSingle: async () => ({
          data: table === "bookings" ? booking : null,
          error: null,
        }),
        single: async () => ({
          data: table === "bookings" ? booking : null,
          error: null,
        }),
        then: (resolve: (v: { data: unknown; error: null }) => unknown) =>
          resolve({
            data: table === "tarotist_availability" ? availability : [],
            error: null,
          }),
      });
      return builder;
    },
    rpc: async () => ({ data: [], error: null }),
    auth: {
      getUser: async () => ({ data: { user: null }, error: null }),
      onAuthStateChange: () => ({
        data: { subscription: { unsubscribe: () => {} } },
      }),
    },
  };
  vi.doMock("@/lib/auth", () => makeAuthModule({ user: { id: userId, email: "u@example.com" } }));
  vi.doMock("@/integrations/supabase/client", () => ({ supabase: client }));
  vi.doMock("@tanstack/react-router", async () => {
    const mod = await makeRouterModule({ tab: "change" });
    return {
      ...mod,
      useNavigate: () => vi.fn(),
      useParams: () => ({ bookingId }),
    };
  });
  const mod = await import("./booking-change.$bookingId");
  const Component = mod.Route.options.component as React.ComponentType;
  render(<Component />);
  await waitFor(() => expect(document.querySelector("[data-approval-action]")).not.toBeNull());
}

const btn = () => document.querySelector("[data-approval-action]") as HTMLButtonElement;

describe("booking-change — action button disabled until both date and time selected", () => {
  beforeEach(() => {
    cleanup();
    stubBookingChangeSlots();
  });

  it("initially disabled (no date, no time)", async () => {
    await setup(baseBooking);
    expect(btn().disabled).toBe(true);
  });

  it("disabled when a date is selected but every time is booked", async () => {
    stubBookingChangeSlots(true);
    await setup(baseBooking);
    const days = Array.from(
      document.querySelectorAll<HTMLButtonElement>(".grid.grid-cols-7 > button"),
    );
    await waitFor(() => expect(days[6]).toBeEnabled());
    await act(async () => {
      days[6].click();
    });
    await waitFor(() => {
      const slots = document.querySelectorAll(".grid.grid-cols-3.sm\\:grid-cols-5 > button");
      expect(slots.length).toBe(0);
      expect(document.body).toHaveTextContent("이 날짜에 예약 가능한 시간이 없습니다.");
    });
    expect(document.querySelector('[aria-pressed="true"]')).toBeNull();
    expect(btn().disabled).toBe(true);
  });

  it("enabled after the first available time is selected and after a manual time change", async () => {
    await setup(baseBooking);
    const days = Array.from(
      document.querySelectorAll<HTMLButtonElement>(".grid.grid-cols-7 > button"),
    );
    await waitFor(() => expect(days[6]).toBeEnabled());
    await act(async () => {
      days[6].click();
    });
    await waitFor(() =>
      expect(
        document.querySelectorAll(".grid.grid-cols-3.sm\\:grid-cols-5 > button").length,
      ).toBeGreaterThan(0),
    );
    expect(btn().disabled).toBe(false);
    const slots = Array.from(
      document.querySelectorAll<HTMLButtonElement>(".grid.grid-cols-3.sm\\:grid-cols-5 > button"),
    );
    expect(slots[0]).toHaveAttribute("aria-pressed", "true");
    await act(async () => {
      slots[1].click();
    });
    expect(slots[0]).toHaveAttribute("aria-pressed", "false");
    expect(slots[1]).toHaveAttribute("aria-pressed", "true");
    expect(slots[1]).toHaveAttribute("data-manual", "true");
    expect(btn().disabled).toBe(false);
  });

  it("disabled rule holds across all approval states (pending/approved/rejected)", async () => {
    for (const status of ["pending", "approved", "rejected"] as const) {
      cleanup();
      await setup({ ...baseBooking, reschedule_status: status });
      expect(btn().disabled, `state=${status}`).toBe(true);
    }
  });
});
