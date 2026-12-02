import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { stubBookingChangeSlots, confirmBookingChange } from "@/test/booking-change-harness";
import { makeAuthModule, makeRouterModule, makeSupabaseClient } from "@/test/route-harness";

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("@/lib/toast-dedupe", () => ({
  toast: { success: toastSuccess, error: toastError },
}));
vi.mock("sonner", () => ({
  toast: { success: toastSuccess, error: toastError },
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

type Recorder = {
  updates: Array<{ table: string; payload: Record<string, unknown>; id?: string }>;
};

const navigateSpy = vi.fn();

async function setupWithSlots(booking: Record<string, unknown>) {
  vi.resetModules();
  navigateSpy.mockReset();
  toastSuccess.mockReset();
  toastError.mockReset();
  const rec: Recorder = { updates: [] };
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
      let pendingUpdate: Record<string, unknown> | null = null;
      let pendingEqId: string | undefined;
      const builder: Record<string, unknown> = {};
      const chain = () => builder;
      Object.assign(builder, {
        select: chain,
        insert: chain,
        update: (payload: Record<string, unknown>) => {
          pendingUpdate = payload;
          return builder;
        },
        delete: chain,
        upsert: chain,
        eq: (col: string, val: string) => {
          if (col === "id") pendingEqId = val;
          return builder;
        },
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
        then: (resolve: (v: { data: unknown; error: null }) => unknown) => {
          if (pendingUpdate) {
            rec.updates.push({
              table,
              payload: pendingUpdate,
              id: pendingEqId,
            });
          }
          const data = table === "tarotist_availability" ? availability : [];
          return resolve({ data, error: null });
        },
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
      useNavigate: () => navigateSpy,
      useParams: () => ({ bookingId }),
    };
  });
  const mod = await import("./booking-change.$bookingId");
  const Component = mod.Route.options.component as React.ComponentType;
  render(<Component />);
  await waitFor(() => expect(document.querySelector("[data-approval-action]")).not.toBeNull());
  const dayButtons = Array.from(
    document.querySelectorAll<HTMLButtonElement>(".grid.grid-cols-7 > button"),
  );
  await waitFor(() => expect(dayButtons[6]).toBeEnabled());
  await act(async () => {
    dayButtons[6].click();
  });
  await waitFor(() => {
    const slots = document.querySelectorAll<HTMLButtonElement>(
      ".grid.grid-cols-3.sm\\:grid-cols-5 > button",
    );
    expect(slots.length).toBeGreaterThan(0);
  });
  const slots = Array.from(
    document.querySelectorAll<HTMLButtonElement>(".grid.grid-cols-3.sm\\:grid-cols-5 > button"),
  );
  await act(async () => {
    slots[0].click();
  });
  return { rec };
}

function actionButton() {
  return document.querySelector("[data-approval-action]") as HTMLButtonElement;
}

async function clickAndCapture(booking: Record<string, unknown>) {
  const { rec } = await setupWithSlots(booking);
  const btn = actionButton();
  await act(async () => {
    btn.click();
  });
  await confirmBookingChange();
  await waitFor(() => expect(rec.updates.length).toBe(1));
  return rec.updates[0];
}

function expectFreshApprovalPayload(payload: Record<string, unknown>) {
  // Even when the existing booking has null pending_* fields, the outgoing
  // payload must still contain non-null string values derived from the
  // user's freshly selected slot — never propagate null/undefined.
  expect(payload.reschedule_status).toBe("pending");
  expect(payload.pending_reschedule_date).not.toBeNull();
  expect(payload.pending_reschedule_time).not.toBeNull();
  expect(typeof payload.pending_reschedule_date).toBe("string");
  expect(typeof payload.pending_reschedule_time).toBe("string");
  expect((payload.pending_reschedule_date as string).length).toBeGreaterThan(0);
  expect((payload.pending_reschedule_time as string).length).toBeGreaterThan(0);
  // Must include a fresh ISO timestamp for the request
  expect(typeof payload.reschedule_requested_at).toBe("string");
  // Must NOT touch primary booking_date/booking_time
  expect(payload).not.toHaveProperty("booking_date");
  expect(payload).not.toHaveProperty("booking_time");
}

describe("booking-change — payload when existing pending_reschedule_* is missing/null", () => {
  beforeEach(() => {
    cleanup();
    stubBookingChangeSlots();
  });

  it("idle + null pending_*: still writes a complete approval payload", async () => {
    const u = await clickAndCapture({
      ...baseBooking,
      pending_reschedule_date: null,
      pending_reschedule_time: null,
      reschedule_status: null,
    });
    expect(u.table).toBe("bookings");
    expect(u.id).toBe(bookingId);
    expectFreshApprovalPayload(u.payload);
  });

  it("pending status + null pending_* (inconsistent server state): writes fresh values, not nulls", async () => {
    const u = await clickAndCapture({
      ...baseBooking,
      pending_reschedule_date: null,
      pending_reschedule_time: null,
      reschedule_status: "pending",
    });
    expectFreshApprovalPayload(u.payload);
  });

  it("approved + null pending_*: re-request payload still contains string values", async () => {
    const u = await clickAndCapture({
      ...baseBooking,
      pending_reschedule_date: null,
      pending_reschedule_time: null,
      reschedule_status: "approved",
    });
    expectFreshApprovalPayload(u.payload);
  });

  it("rejected + null pending_*: re-request payload still contains string values", async () => {
    const u = await clickAndCapture({
      ...baseBooking,
      pending_reschedule_date: null,
      pending_reschedule_time: null,
      reschedule_status: "rejected",
    });
    expectFreshApprovalPayload(u.payload);
  });

  it("pending with only date present (time null): outgoing payload still uses fresh non-null time", async () => {
    const u = await clickAndCapture({
      ...baseBooking,
      pending_reschedule_date: "2026-05-15",
      pending_reschedule_time: null,
      reschedule_status: "pending",
    });
    expectFreshApprovalPayload(u.payload);
  });

  it("pending with only time present (date null): outgoing payload still uses fresh non-null date", async () => {
    const u = await clickAndCapture({
      ...baseBooking,
      pending_reschedule_date: null,
      pending_reschedule_time: "11:00:00",
      reschedule_status: "pending",
    });
    expectFreshApprovalPayload(u.payload);
  });
});
