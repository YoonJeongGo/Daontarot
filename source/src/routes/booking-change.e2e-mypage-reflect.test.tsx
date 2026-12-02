import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * E2E: 결제(저장) 성공 후 /mypage 로 이동했을 때, 방금 변경한 상담 내역이
 * 마이페이지의 "예정된 상담" 목록에 정확히 표시되는지 검증한다.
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
const bookingId = "66666666-6666-6666-6666-666666666666";
const tarotistId = "11111111-1111-1111-1111-111111111111";
const tarotistName = "다온";
const tarotistTitle = "타로 마스터";

type Update = { table: string; payload: Record<string, unknown>; id?: string };

function makeBookingChangeClient(
  booking: Record<string, unknown>,
  availability: Array<{
    day_of_week: number;
    start_time: string;
    end_time: string;
    slot_duration_min: number;
  }>,
  updates: Update[],
) {
  return {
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
            updates.push({ table, payload: pendingUpdate, id: pendingEqId });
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

function makeMypageClient(bookings: Array<Record<string, unknown>>) {
  return {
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
        maybeSingle: async () => ({ data: null, error: null }),
        single: async () => ({ data: null, error: null }),
        then: (resolve: (v: { data: unknown; error: null }) => unknown) => {
          const data = table === "bookings" ? bookings : [];
          return resolve({ data, error: null });
        },
      });
      return builder;
    },
    channel: () => {
      const ch: Record<string, unknown> = {};
      ch.on = () => ch;
      ch.subscribe = () => ch;
      return ch;
    },
    removeChannel: () => {},
    auth: {
      getUser: async () => ({ data: { user: null }, error: null }),
      getSession: async () => ({ data: { session: null }, error: null }),
      onAuthStateChange: () => ({
        data: { subscription: { unsubscribe: () => {} } },
      }),
      signOut: async () => ({ error: null }),
    },
  };
}

const navigateSpy = vi.fn();

const dayButtons = () =>
  Array.from(document.querySelectorAll<HTMLButtonElement>(".grid.grid-cols-7 > button"));
const slotButtons = () =>
  Array.from(
    document.querySelectorAll<HTMLButtonElement>(".grid.grid-cols-3.sm\\:grid-cols-5 > button"),
  );
const actionButton = () => document.querySelector("[data-approval-action]") as HTMLButtonElement;

function formatDateForUi(d: string) {
  const dt = new Date(d);
  const day = ["일", "월", "화", "수", "목", "금", "토"][dt.getDay()];
  return `${dt.getMonth() + 1}월 ${dt.getDate()}일 (${day})`;
}

describe("/mypage — E2E: 결제/저장 성공 후 마이페이지에 새 상담 내역이 정확히 표시", () => {
  beforeEach(() => {
    cleanup();
    navigateSpy.mockReset();
    toastSuccess.mockReset();
    toastError.mockReset();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("pending_payment 변경 저장 → /mypage 이동 → 새 날짜/시간이 예정된 상담에 표시", async () => {
    // ── Phase 1: booking-change 에서 새 시간으로 저장 ─────────────────
    const updates: Update[] = [];
    const initialBooking = {
      id: bookingId,
      user_id: userId,
      tarotist_id: tarotistId,
      booking_date: "2099-01-01",
      booking_time: "13:00:00",
      status: "pending_payment" as const,
      paid_at: null as string | null,
      pending_reschedule_date: null as string | null,
      pending_reschedule_time: null as string | null,
      reschedule_status: null as string | null,
      tarotists: { name: tarotistName, title: tarotistTitle },
    };
    const window_ = { start: "10:00:00", end: "12:00:00", durationMin: 30 };
    const availability = Array.from({ length: 7 }, (_, dow) => ({
      day_of_week: dow,
      start_time: window_.start,
      end_time: window_.end,
      slot_duration_min: window_.durationMin,
    }));

    vi.resetModules();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (!url.includes("/api/public/available-slots")) {
        return new Response("not found", { status: 404 });
      }
      const slots: Array<{
        time: string;
        available: boolean;
        past: boolean;
        booked: boolean;
      }> = [];
      const [sh, sm] = window_.start.split(":").map(Number);
      const [eh, em] = window_.end.split(":").map(Number);
      for (
        let cur = sh * 60 + sm;
        cur + window_.durationMin <= eh * 60 + em;
        cur += window_.durationMin
      ) {
        const t = `${String(Math.floor(cur / 60)).padStart(2, "0")}:${String(cur % 60).padStart(
          2,
          "0",
        )}`;
        slots.push({ time: t, available: true, past: false, booked: false });
      }
      return new Response(JSON.stringify({ slots }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    vi.doMock("@/lib/auth", () => makeAuthModule({ user: { id: userId, email: "u@example.com" } }));
    vi.doMock("@/integrations/supabase/client", () => ({
      supabase: makeBookingChangeClient(initialBooking, availability, updates),
    }));
    vi.doMock("@tanstack/react-router", async () => {
      const mod = await makeRouterModule({ tab: "change" });
      return {
        ...mod,
        useNavigate: () => navigateSpy,
        useParams: () => ({ bookingId }),
      };
    });

    const changeMod = await import("./booking-change.$bookingId");
    const ChangeComponent = changeMod.Route.options.component as React.ComponentType;
    render(<ChangeComponent />);
    await waitFor(() => expect(document.querySelector("[data-approval-action]")).not.toBeNull());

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
      actionButton().click();
    });
    const agree = await waitFor(() => {
      const cb = document.querySelector<HTMLButtonElement>('[role="checkbox"]');
      if (!cb) throw new Error("agree checkbox not found");
      return cb;
    });
    await act(async () => {
      agree.click();
    });
    const proceed = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
      b.textContent?.includes("변경 진행"),
    );
    expect(proceed).toBeTruthy();
    await act(async () => {
      proceed!.click();
    });

    await waitFor(() => expect(updates.length).toBe(1));
    const u = updates[0];
    expect(u.table).toBe("bookings");
    expect(u.id).toBe(bookingId);
    const newDate = u.payload.booking_date as string;
    const newTime = u.payload.booking_time as string;
    expect(newDate).toBeTruthy();
    expect(newTime).toMatch(/^10:00/);
    expect(navigateSpy).toHaveBeenCalledWith({ to: "/mypage" });

    cleanup();

    // ── Phase 2: /mypage 마운트 — 갱신된 booking 한 건이 표시 ─────────
    const updatedBooking = {
      id: bookingId,
      booking_date: newDate,
      booking_time: newTime,
      status: "pending_payment" as const,
      price: 50000,
      paid_at: null,
      pending_reschedule_date: null,
      pending_reschedule_time: null,
      reschedule_status: null,
      tarotists: { name: tarotistName, title: tarotistTitle },
    };

    vi.resetModules();
    vi.doMock("@/lib/auth", () => makeAuthModule({ user: { id: userId, email: "u@example.com" } }));
    vi.doMock("@/integrations/supabase/client", () => ({
      supabase: makeMypageClient([updatedBooking]),
    }));
    vi.doMock("@tanstack/react-router", async () => {
      const mod = await makeRouterModule({});
      return {
        ...mod,
        useNavigate: () => navigateSpy,
        useParams: () => ({}),
      };
    });

    const mypageMod = await import("./mypage");
    const MyPage = mypageMod.Route.options.component as React.ComponentType;
    render(<MyPage />);

    await waitFor(() => {
      const text = document.body.textContent ?? "";
      expect(text).toContain("예정된 상담 (1)");
    });

    const text = document.body.textContent ?? "";
    expect(text).toContain(tarotistName);
    expect(text).toContain(tarotistTitle);
    expect(text).toContain(formatDateForUi(newDate));
    expect(text).toContain(newTime.slice(0, 5));
    expect(text).toContain("입금 대기");
    expect(text).toContain("입금 보고");
  });
});
