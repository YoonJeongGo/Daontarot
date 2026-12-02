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

function makeRecordingSupabase(booking: Record<string, unknown>): {
  client: unknown;
  rec: Recorder;
} {
  const rec: Recorder = { updates: [] };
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
          return resolve({ data: [], error: null });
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
  return { client, rec };
}

const navigateSpy = vi.fn();

async function setup(booking: Record<string, unknown>) {
  vi.resetModules();
  navigateSpy.mockReset();
  toastSuccess.mockReset();
  toastError.mockReset();
  const { client, rec } = makeRecordingSupabase(booking);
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
  return { rec };
}

function actionButton() {
  return document.querySelector("[data-approval-action]") as HTMLButtonElement;
}

/**
 * Pick an available date/time on the calendar that differs from the current
 * booking. The page renders 7 day buttons; we click the second one (always
 * different from "today"-aligned current booking_date in fixture) and then
 * the first available time slot.
 */
async function pickNewSlot() {
  const dayButtons = Array.from(
    document.querySelectorAll<HTMLButtonElement>(".grid.grid-cols-7 > button"),
  );
  expect(dayButtons.length).toBeGreaterThan(0);
  await act(async () => {
    dayButtons[1].click();
  });
  // Without availability fixtures, no time slots will render. Inject
  // selectedTime by clicking a synthetic state-bearing button is not
  // possible — instead, satisfy the submit precondition by stubbing
  // availability via a custom approach: click the day, then dispatch
  // a click on a constructed time slot is not available.
  // Workaround: we provide availability rows below (see setupWithSlots).
}

async function setupWithSlots(booking: Record<string, unknown>) {
  vi.resetModules();
  navigateSpy.mockReset();
  toastSuccess.mockReset();
  toastError.mockReset();
  const rec: Recorder = { updates: [] };
  // Today's day-of-week + 6 more — give availability for ALL days so that
  // any selected day shows time slots.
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

  // Pick a day far from today (offset +6) and the first available slot.
  const dayButtons = Array.from(
    document.querySelectorAll<HTMLButtonElement>(".grid.grid-cols-7 > button"),
  );
  await waitFor(() => expect(dayButtons[6]).toBeEnabled());
  await act(async () => {
    dayButtons[6].click();
  });
  await waitFor(() => {
    const slots = document.querySelectorAll<HTMLButtonElement>(
      ".grid.grid-cols-3 > button, .grid.sm\\:grid-cols-5 > button, .grid.grid-cols-3.sm\\:grid-cols-5 > button",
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

describe("booking-change — approval action button click behavior", () => {
  beforeEach(() => {
    cleanup();
    stubBookingChangeSlots();
  });

  it("idle(결제완료, 첫 요청): pending_reschedule_* 필드와 reschedule_status='pending' 으로 업데이트하고 마이페이지로 이동", async () => {
    const { rec } = await setupWithSlots({
      ...baseBooking,
      reschedule_status: null,
    });
    const btn = actionButton();
    expect(btn.getAttribute("data-approval-action")).toBe("idle");
    await act(async () => {
      btn.click();
    });
    await confirmBookingChange();
    await waitFor(() => expect(rec.updates.length).toBe(1));
    const u = rec.updates[0];
    expect(u.table).toBe("bookings");
    expect(u.id).toBe(bookingId);
    expect(u.payload).toMatchObject({
      reschedule_status: "pending",
    });
    expect(u.payload.pending_reschedule_date).toBeTruthy();
    expect(u.payload.pending_reschedule_time).toBeTruthy();
    expect(u.payload).not.toHaveProperty("booking_date");
    expect(toastSuccess).toHaveBeenCalledWith(expect.stringMatching(/변경 요청이 접수/));
    expect(navigateSpy).toHaveBeenCalledWith({ to: "/mypage" });
  });

  it("pending(대기중) 갱신: 동일하게 reschedule_status='pending' 업데이트 + 마이페이지 이동", async () => {
    const { rec } = await setupWithSlots({
      ...baseBooking,
      reschedule_status: "pending",
      pending_reschedule_date: "2026-05-15",
      pending_reschedule_time: "11:00:00",
    });
    const btn = actionButton();
    expect(btn.getAttribute("data-approval-action")).toBe("pending");
    await act(async () => {
      btn.click();
    });
    await confirmBookingChange();
    await waitFor(() => expect(rec.updates.length).toBe(1));
    expect(rec.updates[0].payload).toMatchObject({
      reschedule_status: "pending",
    });
    expect(toastSuccess).toHaveBeenCalled();
    expect(navigateSpy).toHaveBeenCalledWith({ to: "/mypage" });
  });

  it("approved(승인됨)에서 새 변경 승인 요청: 다시 pending 으로 업데이트 + 이동", async () => {
    const { rec } = await setupWithSlots({
      ...baseBooking,
      reschedule_status: "approved",
    });
    const btn = actionButton();
    expect(btn.getAttribute("data-approval-action")).toBe("approved");
    await act(async () => {
      btn.click();
    });
    await confirmBookingChange();
    await waitFor(() => expect(rec.updates.length).toBe(1));
    expect(rec.updates[0].payload).toMatchObject({
      reschedule_status: "pending",
    });
    expect(navigateSpy).toHaveBeenCalledWith({ to: "/mypage" });
  });

  it("rejected(반려됨)에서 다시 요청: pending 으로 업데이트 + 이동", async () => {
    const { rec } = await setupWithSlots({
      ...baseBooking,
      reschedule_status: "rejected",
    });
    const btn = actionButton();
    expect(btn.getAttribute("data-approval-action")).toBe("rejected");
    await act(async () => {
      btn.click();
    });
    await confirmBookingChange();
    await waitFor(() => expect(rec.updates.length).toBe(1));
    expect(rec.updates[0].payload).toMatchObject({
      reschedule_status: "pending",
    });
    expect(navigateSpy).toHaveBeenCalledWith({ to: "/mypage" });
  });

  it("none(결제 전): booking_date/booking_time 즉시 반영, reschedule_status 변경 없음", async () => {
    const { rec } = await setupWithSlots({
      ...baseBooking,
      status: "pending_payment",
      paid_at: null,
      reschedule_status: null,
    });
    const btn = actionButton();
    expect(btn.getAttribute("data-approval-action")).toBe("none");
    await act(async () => {
      btn.click();
    });
    await confirmBookingChange();
    await waitFor(() => expect(rec.updates.length).toBe(1));
    const u = rec.updates[0];
    expect(u.payload).toHaveProperty("booking_date");
    expect(u.payload).toHaveProperty("booking_time");
    expect(u.payload).not.toHaveProperty("reschedule_status");
    expect(toastSuccess).toHaveBeenCalledWith(expect.stringMatching(/상담시간이 변경/));
    expect(navigateSpy).toHaveBeenCalledWith({ to: "/mypage" });
  });

  // Reference unused helper to keep linter happy without removing it from the file
  void pickNewSlot;
  void setup;
});
