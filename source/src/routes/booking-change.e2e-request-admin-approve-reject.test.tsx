import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act, screen, fireEvent } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * E2E: 사용자가 예약 변경 요청을 보내는 순간부터, 관리자 페이지에서
 * 승인 또는 반려를 클릭하고, 다시 사용자 화면에서 approval-state 가
 * approved / rejected 로 반영되는 흐름까지 한 번에 검증한다.
 *
 * 흐름:
 *  1) /booking-change/$bookingId (user): 새 슬롯 선택 → 확정 → 동의 → 변경 진행
 *     → bookings update payload.reschedule_status === "pending"
 *  2) /admin (admin): "변경 요청" 탭 → 승인/반려 버튼 클릭
 *     → bookings update payload.reschedule_status === "approved" | "rejected"
 *  3) /booking-change/$bookingId 재마운트: 서버 상태에 맞춰
 *     data-approval-state === "approved" | "rejected"
 */

const toastSuccess = vi.fn();
const toastError = vi.fn();
const toastPlain = vi.fn();
vi.mock("@/lib/toast-dedupe", () => ({
  toast: Object.assign((..._a: unknown[]) => toastPlain(..._a), {
    success: toastSuccess,
    error: toastError,
  }),
}));
vi.mock("sonner", () => ({
  toast: Object.assign((..._a: unknown[]) => toastPlain(..._a), {
    success: toastSuccess,
    error: toastError,
  }),
  Toaster: () => null,
}));

const userId = "33333333-3333-3333-3333-333333333333";
const adminId = "44444444-4444-4444-4444-444444444444";
const bookingId = "abababab-abab-abab-abab-abababababab";
const tarotistId = "11111111-1111-1111-1111-111111111111";

type Booking = Record<string, unknown>;
type UpdateCall = { table: string; payload: Record<string, unknown>; rpc?: string };

function baseIdle(): Booking {
  return {
    id: bookingId,
    user_id: userId,
    tarotist_id: tarotistId,
    booking_date: "2099-01-01",
    booking_time: "13:00:00",
    price: 50000,
    status: "confirmed",
    depositor_name: "홍길동",
    paid_at: "2026-05-02T00:00:00Z",
    memo: null,
    pending_reschedule_date: null,
    pending_reschedule_time: null,
    reschedule_requested_at: null,
    reschedule_status: null,
    tarotists: { name: "다온", title: "타로 마스터", user_id: tarotistId },
  };
}

function makeClient(getBooking: () => Booking, updates: UpdateCall[], role: "user" | "admin") {
  const availability = Array.from({ length: 7 }, (_, dow) => ({
    day_of_week: dow,
    start_time: "10:00:00",
    end_time: "12:00:00",
    slot_duration_min: 30,
  }));
  return {
    from(table: string) {
      let pendingUpdate: Record<string, unknown> | null = null;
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
        eq: chain,
        filter: (column: string, operator: string, value: string) => {
          expect(table).toBe("bookings");
          expect([column, operator, value]).toEqual(["payment_environment", "eq", "live"]);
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
        like: chain,
        ilike: chain,
        maybeSingle: async () => {
          if (table === "bookings") return { data: getBooking(), error: null };
          if (table === "user_roles")
            return {
              data: role === "admin" ? { role: "admin" } : null,
              error: null,
            };
          if (table === "payment_settings")
            return {
              data: {
                id: "ps-1",
                bank_name: "카카오뱅크",
                account_number: "0",
                account_holder: "다온",
                toss_link: null,
                instructions: null,
              },
              error: null,
            };
          return { data: null, error: null };
        },
        single: async () => ({
          data: table === "bookings" ? getBooking() : null,
          error: null,
        }),
        then: (resolve: (v: { data: unknown; error: unknown }) => unknown) => {
          if (pendingUpdate) {
            updates.push({ table, payload: pendingUpdate });
            pendingUpdate = null;
            return resolve({ data: null, error: null });
          }
          let data: unknown = [];
          if (table === "tarotist_availability") data = availability;
          else if (table === "bookings") data = [getBooking()];
          else if (table === "profiles") data = [{ user_id: userId, display_name: "홍길동" }];
          return resolve({ data, error: null });
        },
      });
      return builder;
    },
    rpc: async (name: string, args: { _booking_id: string; _approve: boolean }) => {
      if (name !== "decide_booking_reschedule") return { data: [], error: null };
      expect(role).toBe("admin");
      expect(args._booking_id).toBe(bookingId);
      const b = getBooking();
      const payload = {
        ...(args._approve
          ? { booking_date: b.pending_reschedule_date, booking_time: b.pending_reschedule_time }
          : {}),
        pending_reschedule_date: null,
        pending_reschedule_time: null,
        reschedule_status: args._approve ? "approved" : "rejected",
      };
      updates.push({ table: "bookings", payload, rpc: name });
      return { data: [{ ...b, ...payload }], error: null };
    },
    channel: () => {
      const ch: Record<string, unknown> = {};
      ch.on = () => ch;
      ch.subscribe = () => ch;
      return ch;
    },
    removeChannel: () => {},
    auth: {
      getUser: async () => ({
        data: { user: { id: role === "admin" ? adminId : userId } },
        error: null,
      }),
      getSession: async () => ({ data: { session: null }, error: null }),
      onAuthStateChange: () => ({
        data: { subscription: { unsubscribe: () => {} } },
      }),
      signOut: async () => ({ error: null }),
    },
  };
}

const navigateSpy = vi.fn();

async function mountBookingChange(getBooking: () => Booking, updates: UpdateCall[]) {
  vi.resetModules();
  const client = makeClient(getBooking, updates, "user");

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
  const utils = render(<Component />);
  await waitFor(() => expect(document.querySelector("[data-approval-state]")).not.toBeNull());
  return utils;
}

async function mountAdmin(getBooking: () => Booking, updates: UpdateCall[]) {
  vi.resetModules();
  const client = makeClient(getBooking, updates, "admin");
  vi.doMock("@/lib/auth", () =>
    makeAuthModule({ user: { id: adminId, email: "admin@example.com" } }),
  );
  vi.doMock("@/integrations/supabase/client", () => ({ supabase: client }));
  vi.doMock("@tanstack/react-router", async () => {
    const mod = await makeRouterModule();
    return { ...mod, useNavigate: () => navigateSpy };
  });
  const mod = await import("./admin");
  render(<mod.AdminPage />);
  // 변경 요청 탭이 로드될 때까지 대기 (bookings 로딩 이후 노출)
  const tab = await screen.findByRole("tab", { name: /변경 요청/ }, { timeout: 3000 });
  fireEvent.pointerDown(tab, { button: 0 });
  fireEvent.mouseDown(tab, { button: 0 });
  fireEvent.click(tab);
}

const stateEl = () => document.querySelector("[data-approval-state]") as HTMLElement;
const actionBtn = () => document.querySelector("[data-approval-action]") as HTMLButtonElement;
const dayButtons = () =>
  Array.from(document.querySelectorAll<HTMLButtonElement>(".grid.grid-cols-7 > button"));
const slotButtons = () =>
  Array.from(
    document.querySelectorAll<HTMLButtonElement>(".grid.grid-cols-3.sm\\:grid-cols-5 > button"),
  );
const proceedButton = () =>
  Array.from(document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')).find(
    (b) => b.textContent?.includes("변경 진행"),
  ) as HTMLButtonElement | undefined;

async function submitReschedule(booking: { current: Booking }) {
  const updates: UpdateCall[] = [];
  await mountBookingChange(() => booking.current, updates);
  expect(stateEl().getAttribute("data-approval-state")).toBe("idle");

  await waitFor(() => expect(dayButtons().at(-1)).toBeEnabled());
  const days = dayButtons();
  await act(async () => {
    days[days.length - 1].click();
  });
  await waitFor(() => expect(slotButtons().length).toBeGreaterThan(0));
  await act(async () => {
    slotButtons()[0].click();
  });
  await act(async () => {
    actionBtn().click();
  });
  await waitFor(() => expect(document.querySelector('[role="alertdialog"]')).not.toBeNull());
  const agree = document.querySelector<HTMLButtonElement>('[role="checkbox"]');
  await act(async () => {
    agree!.click();
  });
  await act(async () => {
    proceedButton()!.click();
  });

  await waitFor(() =>
    expect(
      updates.find((u) => u.table === "bookings" && u.payload.reschedule_status === "pending"),
    ).toBeDefined(),
  );
  // 서버가 pending 상태를 반영했다고 가정하고 store 를 갱신
  booking.current = {
    ...baseIdle(),
    pending_reschedule_date: "2099-01-02",
    pending_reschedule_time: "10:00:00",
    reschedule_requested_at: new Date().toISOString(),
    reschedule_status: "pending",
  };
  cleanup();
  return updates;
}

describe("/booking-change/$bookingId + /admin — E2E: 변경 요청 → 관리자 승인/반려", () => {
  beforeEach(() => {
    cleanup();
    localStorage.clear();
    navigateSpy.mockReset();
    toastSuccess.mockReset();
    toastError.mockReset();
    toastPlain.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("요청 → 관리자 '승인' → 사용자 화면 approval-state=approved", async () => {
    const store: { current: Booking } = { current: baseIdle() };
    const updates = await submitReschedule(store);

    // (2) 관리자 화면 진입 → '승인' 버튼 클릭
    await mountAdmin(() => store.current, updates);
    const approveBtn = await screen.findByRole("button", { name: /승인/ }, { timeout: 3000 });
    await act(async () => {
      approveBtn.click();
    });
    await waitFor(() => {
      const approved = updates.find(
        (u) => u.table === "bookings" && u.payload.reschedule_status === "approved",
      );
      expect(approved).toBeDefined();
      expect(approved!.rpc).toBe("decide_booking_reschedule");
      expect(approved!.payload.booking_date).toBe("2099-01-02");
      expect(approved!.payload.booking_time).toBe("10:00:00");
      expect(approved!.payload.pending_reschedule_date).toBeNull();
      expect(approved!.payload.pending_reschedule_time).toBeNull();
    });
    // 서버 반영
    store.current = {
      ...baseIdle(),
      booking_date: "2099-01-02",
      booking_time: "10:00:00",
      reschedule_status: "approved",
    };
    cleanup();

    // (3) 사용자 화면 재진입 → approved
    await mountBookingChange(() => store.current, updates);
    await waitFor(() => expect(stateEl().getAttribute("data-approval-state")).toBe("approved"));
  });

  it("요청 → 관리자 '반려' → 사용자 화면 approval-state=rejected", async () => {
    const store: { current: Booking } = { current: baseIdle() };
    const updates = await submitReschedule(store);

    // window.confirm 은 반려 시 확인 다이얼로그 → true 반환
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);

    await mountAdmin(() => store.current, updates);
    const rejectBtn = await screen.findByRole("button", { name: /반려/ }, { timeout: 3000 });
    await act(async () => {
      rejectBtn.click();
    });
    await waitFor(() => {
      const rejected = updates.find(
        (u) => u.table === "bookings" && u.payload.reschedule_status === "rejected",
      );
      expect(rejected).toBeDefined();
      expect(rejected!.rpc).toBe("decide_booking_reschedule");
      expect(rejected!.payload.pending_reschedule_date).toBeNull();
      expect(rejected!.payload.pending_reschedule_time).toBeNull();
      // 반려는 booking_date/time 을 변경하지 않는다
      expect(rejected!.payload.booking_date).toBeUndefined();
      expect(rejected!.payload.booking_time).toBeUndefined();
    });
    confirmSpy.mockRestore();

    // 서버 반영: 원래 시간 유지 + rejected
    store.current = { ...baseIdle(), reschedule_status: "rejected" };
    cleanup();

    await mountBookingChange(() => store.current, updates);
    await waitFor(() => expect(stateEl().getAttribute("data-approval-state")).toBe("rejected"));
  });
});
