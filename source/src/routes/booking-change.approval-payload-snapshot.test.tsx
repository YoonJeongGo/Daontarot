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

const APPROVAL_REQUIRED_KEYS = [
  "pending_reschedule_date",
  "pending_reschedule_time",
  "reschedule_status",
] as const;
const APPROVAL_FORBIDDEN_KEYS = ["booking_date", "booking_time"] as const;

const IMMEDIATE_REQUIRED_KEYS = ["booking_date", "booking_time"] as const;
const IMMEDIATE_FORBIDDEN_KEYS = [
  "pending_reschedule_date",
  "pending_reschedule_time",
  "reschedule_status",
] as const;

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

function expectApprovalShape(payload: Record<string, unknown>) {
  for (const k of APPROVAL_REQUIRED_KEYS) {
    expect(payload, `missing key ${k}`).toHaveProperty(k);
  }
  for (const k of APPROVAL_FORBIDDEN_KEYS) {
    expect(payload, `forbidden key ${k}`).not.toHaveProperty(k);
  }
  expect(payload.reschedule_status).toBe("pending");
  expect(typeof payload.pending_reschedule_date).toBe("string");
  expect(typeof payload.pending_reschedule_time).toBe("string");
}

function expectImmediateShape(payload: Record<string, unknown>) {
  for (const k of IMMEDIATE_REQUIRED_KEYS) {
    expect(payload, `missing key ${k}`).toHaveProperty(k);
  }
  for (const k of IMMEDIATE_FORBIDDEN_KEYS) {
    expect(payload, `forbidden key ${k}`).not.toHaveProperty(k);
  }
  expect(typeof payload.booking_date).toBe("string");
  expect(typeof payload.booking_time).toBe("string");
}

describe("booking-change — update payload snapshot per approval state", () => {
  beforeEach(() => {
    cleanup();
    stubBookingChangeSlots();
  });

  it("idle: payload contains only pending_* + reschedule_status, NOT booking_date/time", async () => {
    const u = await clickAndCapture({ ...baseBooking, reschedule_status: null });
    expect(u.table).toBe("bookings");
    expect(u.id).toBe(bookingId);
    expectApprovalShape(u.payload);
  });

  it("pending: same approval-shaped payload (pending_* + status='pending')", async () => {
    const u = await clickAndCapture({
      ...baseBooking,
      reschedule_status: "pending",
      pending_reschedule_date: "2026-05-15",
      pending_reschedule_time: "11:00:00",
    });
    expectApprovalShape(u.payload);
  });

  it("approved: payload resets to approval shape; never writes booking_date/time directly", async () => {
    const u = await clickAndCapture({
      ...baseBooking,
      reschedule_status: "approved",
    });
    expectApprovalShape(u.payload);
  });

  it("rejected: payload uses approval shape (re-request)", async () => {
    const u = await clickAndCapture({
      ...baseBooking,
      reschedule_status: "rejected",
    });
    expectApprovalShape(u.payload);
  });

  it("none(미결제): payload writes booking_date/time directly, NOT pending_* nor reschedule_status", async () => {
    const u = await clickAndCapture({
      ...baseBooking,
      status: "pending_payment",
      paid_at: null,
      reschedule_status: null,
    });
    expect(u.table).toBe("bookings");
    expect(u.id).toBe(bookingId);
    expectImmediateShape(u.payload);
  });

  it("approval payloads share an identical key-set across idle/pending/approved/rejected", async () => {
    const states: Array<Record<string, unknown>> = [
      { ...baseBooking, reschedule_status: null },
      { ...baseBooking, reschedule_status: "pending" },
      { ...baseBooking, reschedule_status: "approved" },
      { ...baseBooking, reschedule_status: "rejected" },
    ];
    const keySets: string[][] = [];
    for (const b of states) {
      cleanup();
      const u = await clickAndCapture(b);
      keySets.push(Object.keys(u.payload).sort());
    }
    const [first, ...rest] = keySets;
    for (const k of rest) expect(k).toEqual(first);
    // Sanity: required approval keys are part of that shared set.
    for (const k of APPROVAL_REQUIRED_KEYS) expect(first).toContain(k);
    for (const k of APPROVAL_FORBIDDEN_KEYS) expect(first).not.toContain(k);
  });
});
