import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * Local mock regression for the current payment-preservation requirement.
 * A time-only change keeps the existing total and paid_at, and a confirmed
 * booking still requires approval. A real quote difference must not trigger
 * an unapproved settlement policy or erase the earlier payment.
 */

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("@/lib/toast-dedupe", () => ({
  toast: Object.assign((..._a: unknown[]) => undefined, {
    success: toastSuccess,
    error: toastError,
  }),
}));
vi.mock("sonner", () => ({
  toast: { success: toastSuccess, error: toastError },
  Toaster: () => null,
}));

const userId = "33333333-3333-3333-3333-333333333333";
const bookingId = "77777777-7777-7777-7777-777777777777";
const tarotistId = "11111111-1111-1111-1111-111111111111";

function baseBooking() {
  return {
    id: bookingId,
    user_id: userId,
    tarotist_id: tarotistId,
    booking_date: "2099-01-01",
    booking_time: "13:00:00",
    status: "confirmed",
    paid_at: "2026-05-01T00:00:00Z",
    price: 50000,
    party_size: 1,
    duration_min: 30,
    pending_reschedule_date: null,
    pending_reschedule_time: null,
    reschedule_status: null,
    tarotists: { name: "다온", title: "타로 마스터" },
  };
}

type UpdateCall = { table: string; payload: Record<string, unknown>; id?: string };

function makeClient(booking: Record<string, unknown>, newPrice: number, updates: UpdateCall[]) {
  const availability = Array.from({ length: 7 }, (_, dow) => ({
    day_of_week: dow,
    start_time: "10:00:00",
    end_time: "12:00:00",
    slot_duration_min: 30,
  }));
  return {
    from(table: string) {
      let pendingUpdate: Record<string, unknown> | null = null;
      let selectedColumns = "";
      let pendingEqId: string | undefined;
      const builder: Record<string, unknown> = {};
      const chain = () => builder;
      Object.assign(builder, {
        select: (columns: string) => {
          selectedColumns = columns;
          return builder;
        },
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
        maybeSingle: async () => {
          if (table === "bookings")
            return {
              data: {
                ...booking,
                // Match projection: a test must fail if the route omits pricing inputs.
                party_size: selectedColumns.includes("party_size") ? booking.party_size : undefined,
                duration_min: selectedColumns.includes("duration_min")
                  ? booking.duration_min
                  : undefined,
              },
              error: null,
            };
          if (table === "tarotists") return { data: { price_30min: newPrice }, error: null };
          return { data: null, error: null };
        },
        single: async () => ({
          data: table === "bookings" ? booking : null,
          error: null,
        }),
        then: (resolve: (v: { data: unknown; error: null }) => unknown) => {
          if (pendingUpdate) {
            updates.push({ table, payload: pendingUpdate, id: pendingEqId });
            pendingUpdate = null;
          }
          const data = table === "tarotist_availability" ? availability : [];
          return resolve({ data, error: null });
        },
      });
      return builder;
    },
    rpc: async () => ({ data: [], error: null }),
    channel: () => {
      const ch: Record<string, unknown> = {};
      ch.on = () => ch;
      ch.subscribe = () => ch;
      return ch;
    },
    removeChannel: () => {},
    auth: {
      getUser: async () => ({ data: { user: null }, error: null }),
      onAuthStateChange: () => ({
        data: { subscription: { unsubscribe: () => {} } },
      }),
    },
  };
}

const navigateSpy = vi.fn();

async function setup(newPrice: number, overrides: Record<string, unknown> = {}) {
  vi.resetModules();
  navigateSpy.mockReset();
  toastSuccess.mockReset();
  toastError.mockReset();

  const updates: UpdateCall[] = [];
  const booking = { ...baseBooking(), ...overrides };
  const client = makeClient(booking, newPrice, updates);

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (!url.includes("/api/public/available-slots")) {
        return new Response("not found", { status: 404 });
      }
      const slots = [];
      for (let m = 600; m + 30 <= 720; m += 30) {
        const t = `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(
          2,
          "0",
        )}`;
        slots.push({ time: t, available: true, past: false, booked: false });
      }
      return new Response(JSON.stringify({ slots }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }),
  );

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
  return { updates, booking };
}

const dayButtons = () =>
  Array.from(document.querySelectorAll<HTMLButtonElement>(".grid.grid-cols-7 > button"));
const slotButtons = () =>
  Array.from(
    document.querySelectorAll<HTMLButtonElement>(".grid.grid-cols-3.sm\\:grid-cols-5 > button"),
  );
const actionButton = () => document.querySelector("[data-approval-action]") as HTMLButtonElement;

async function proceedThroughModal() {
  await act(async () => {
    actionButton().click();
  });
  await waitFor(() => expect(document.querySelector('[role="alertdialog"]')).not.toBeNull());
  const agree = document.querySelector<HTMLButtonElement>('[role="checkbox"]');
  await act(async () => {
    agree!.click();
  });
  const proceed = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
    b.textContent?.includes("변경 진행"),
  );
  await act(async () => {
    proceed!.click();
  });
}

async function pickFutureSlot() {
  await waitFor(() => expect(dayButtons().at(-1)).toBeEnabled());
  await act(async () => {
    dayButtons().at(-1)!.click();
  });
  await waitFor(() => expect(slotButtons().length).toBeGreaterThan(0));
  await act(async () => {
    slotButtons()[0].click();
  });
}

describe("/booking-change/$bookingId — payment history and approval are preserved", () => {
  beforeEach(() => cleanup());
  afterEach(() => vi.unstubAllGlobals());

  it.each([60000, 40000])(
    "a changed quote (%i) blocks automatic settlement and keeps the original payment",
    async (newPrice) => {
      const { updates, booking } = await setup(newPrice);
      const before = { ...booking };
      await pickFutureSlot();
      await proceedThroughModal();

      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith(expect.stringMatching(/요금.*달라/)),
      );
      expect(updates).toEqual([]);
      expect(booking).toEqual(before);
      expect(booking.price).toBe(50000);
      expect(booking.paid_at).toBe("2026-05-01T00:00:00Z");
      expect(booking.status).toBe("confirmed");
      expect(navigateSpy).not.toHaveBeenCalled();
      expect(toastSuccess).not.toHaveBeenCalled();
      expect(actionButton()).toBeEnabled();
    },
  );

  it.each([
    {
      label: "single 30-minute booking",
      unitPrice: 50000,
      partySize: 1,
      duration: 30,
      total: 50000,
    },
    {
      label: "two people at 30,000 per person",
      unitPrice: 30000,
      partySize: 2,
      duration: 30,
      total: 60000,
    },
    {
      label: "two people for 60 minutes",
      unitPrice: 30000,
      partySize: 2,
      duration: 60,
      total: 120000,
    },
  ])(
    "$label: equal total submits only an approval request",
    async ({ unitPrice, partySize, duration, total }) => {
      const { updates, booking } = await setup(unitPrice, {
        price: total,
        party_size: partySize,
        duration_min: duration,
      });
      await pickFutureSlot();
      await proceedThroughModal();

      await waitFor(() => expect(updates.length).toBe(1));
      const u = updates[0];
      expect(u.table).toBe("bookings");
      expect(u.id).toBe(bookingId);
      expect(u.payload).toEqual({
        pending_reschedule_date: expect.any(String),
        pending_reschedule_time: expect.any(String),
        reschedule_requested_at: expect.any(String),
        reschedule_status: "pending",
      });
      expect(booking.price).toBe(total);
      expect(booking.paid_at).toBe("2026-05-01T00:00:00Z");
      expect(booking.status).toBe("confirmed");
      expect(navigateSpy).toHaveBeenCalledExactlyOnceWith({ to: "/mypage" });
      expect(toastError).not.toHaveBeenCalled();
    },
  );
});
