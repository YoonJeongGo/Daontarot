import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * 상담시간 변경 플로우의 end-to-end 회귀:
 *
 *  A) 결제 완료(confirmed) 예약을 새 시간으로 바꿔 저장하면
 *     bookings UPDATE 페이로드가 pending 상태로 전송되고 /mypage 로 이동한다.
 *  B) reschedule_status='pending' + pending_* 필드가 채워진 booking 으로
 *     페이지를 마운트하면 UI 가 pending 상태(안내/CTA/대기 배너/내역)로
 *     올바르게 반영된다.
 *
 * (A) 의 페이로드와 (B) 가 받는 booking 이 동일 모양이므로, 둘을 합치면
 *  "사용자가 변경 요청을 보낸 직후 페이지가 보여줘야 하는 상태"를 종단간으로
 *  검증한 것과 같다.
 */

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("@/lib/toast-dedupe", () => ({
  toast: Object.assign((..._args: unknown[]) => undefined, {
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

const baseBooking = {
  id: bookingId,
  user_id: userId,
  tarotist_id: tarotistId,
  booking_date: "2099-01-01",
  booking_time: "13:00:00",
  status: "confirmed" as const,
  paid_at: "2026-05-01T00:00:00Z",
  pending_reschedule_date: null as string | null,
  pending_reschedule_time: null as string | null,
  reschedule_status: null as string | null,
  tarotists: { name: "다온", title: "타로 마스터" },
};

type Update = { table: string; payload: Record<string, unknown>; id?: string };

function makeClient(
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

const navigateSpy = vi.fn();

async function mountPage(
  booking: Record<string, unknown>,
  updates: Update[],
  search: Record<string, unknown> = { tab: "change" },
) {
  vi.resetModules();
  const window_ = { start: "10:00:00", end: "12:00:00", durationMin: 30 };
  const availability = Array.from({ length: 7 }, (_, dow) => ({
    day_of_week: dow,
    start_time: window_.start,
    end_time: window_.end,
    slot_duration_min: window_.durationMin,
  }));
  const client = makeClient(booking, availability, updates);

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
  vi.doMock("@/integrations/supabase/client", () => ({ supabase: client }));
  vi.doMock("@tanstack/react-router", async () => {
    const mod = await makeRouterModule(search);
    return {
      ...mod,
      useNavigate: () => navigateSpy,
      useParams: () => ({ bookingId }),
    };
  });

  const mod = await import("./booking-change.$bookingId");
  const Component = mod.Route.options.component as React.ComponentType;
  render(<Component />);
  await waitFor(() => {
    const ready =
      document.querySelector("[data-approval-state]") ||
      document.body.textContent?.includes("변경 대기 중") ||
      document.body.textContent?.includes("변경 내역") ||
      document.body.textContent?.includes("변경 반영됨");
    expect(ready).toBeTruthy();
  });
}

function dayButtons() {
  return Array.from(document.querySelectorAll<HTMLButtonElement>(".grid.grid-cols-7 > button"));
}
function slotButtons() {
  return Array.from(
    document.querySelectorAll<HTMLButtonElement>(".grid.grid-cols-3.sm\\:grid-cols-5 > button"),
  );
}
function actionButton() {
  return document.querySelector("[data-approval-action]") as HTMLButtonElement;
}

async function pickFirstAvailableDay() {
  await waitFor(() => expect(dayButtons().at(-1)).toBeEnabled());
  const days = dayButtons();
  const target = days[days.length - 1];
  await act(async () => {
    target.click();
  });
  await waitFor(() => expect(slotButtons().length).toBeGreaterThan(0));
}

describe("/booking-change/$bookingId — e2e: 변경 요청 후 pending 상태 UI 반영", () => {
  beforeEach(() => {
    cleanup();
    navigateSpy.mockReset();
    toastSuccess.mockReset();
    toastError.mockReset();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // (A) 새 시간으로 변경 → bookings UPDATE 가 pending 페이로드로 발송된다.
  it("결제 완료 예약의 새 시간 저장 시 bookings 가 pending 상태로 update 되고 /mypage 로 이동", async () => {
    const updates: Update[] = [];
    await mountPage({ ...baseBooking }, updates);

    expect(
      document.querySelector("[data-approval-state]")?.getAttribute("data-approval-state"),
    ).toBe("idle");

    await pickFirstAvailableDay();
    await act(async () => {
      slotButtons()[0].click();
    });
    expect(actionButton().disabled).toBe(false);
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
    expect(u.payload).toMatchObject({ reschedule_status: "pending" });
    expect(u.payload.pending_reschedule_date).toBeTruthy();
    expect(u.payload.pending_reschedule_time).toMatch(/^10:00/);
    expect(navigateSpy).toHaveBeenCalledWith({ to: "/mypage" });
  });

  // (B) 위 (A) 의 update 페이로드가 그대로 서버에 반영된 booking 을 받아
  //     변경 내역 탭으로 진입했을 때 pending 카드가 표시되는지 확인한다.
  it("pending 상태 booking 으로 변경 내역 탭에 진입하면 대기 중 카드가 노출된다", async () => {
    const requestedDate = "2099-01-02";
    const requestedTime = "10:00:00";
    const pendingBooking = {
      ...baseBooking,
      pending_reschedule_date: requestedDate,
      pending_reschedule_time: requestedTime,
      reschedule_status: "pending" as const,
    };
    await mountPage(pendingBooking, [], { tab: "history" });
    const text = document.body.textContent ?? "";
    expect(text).toMatch(/변경 대기 중/);
    expect(text).toContain(requestedTime.slice(0, 5));
    expect(text).toMatch(/관리자 확인 후 새 시간으로 반영/);
  });
});
