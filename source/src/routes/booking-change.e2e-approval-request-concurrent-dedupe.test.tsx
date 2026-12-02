import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * E2E: 동시(병렬) 변경 승인 요청 dedupe.
 *
 * 사용자가 한 세션에서 변경 승인 요청을 발사한 in-flight 시점에, 다른 세션/탭에서
 * 동일한 (bookingId, date, time) 변경 승인 요청이 동시에 도착해도 서버측
 * 트리거(`bookings_dedupe_pending_reschedule`) 가 중복을 억제해
 * pending 변경 요청은 정확히 1건만 영속화되어야 한다.
 *
 *  - UI 로 한 번, 동일 페이로드를 클라이언트에서 한 번 더 동시에 발사.
 *  - 두 update 시도는 모두 발생(attempted=2), 영속 적용은 1건(applied=1).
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
const bookingId = "99999999-9999-9999-9999-999999999999";
const tarotistId = "11111111-1111-1111-1111-111111111111";

function makeBooking() {
  return {
    id: bookingId,
    user_id: userId,
    tarotist_id: tarotistId,
    booking_date: "2099-01-01",
    booking_time: "13:00:00",
    status: "confirmed" as const,
    paid_at: "2026-05-02T00:00:00Z",
    pending_reschedule_date: null,
    pending_reschedule_time: null,
    reschedule_status: null,
    tarotists: { name: "다온", title: "타로 마스터" },
  };
}

type Slot = { time: string; available: boolean; past: boolean; booked: boolean };

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/**
 * 서버측 BEFORE UPDATE 트리거(`bookings_dedupe_pending_reschedule`) 의 동작을
 * 클라이언트 mock 차원에서 재현한다. 동일 (date,time) pending 중복 update 는
 * 적용되지 않은 것으로 간주(applied 카운트 증가 없음).
 */
function makeClient(
  booking: Record<string, unknown>,
  availability: Array<{
    day_of_week: number;
    start_time: string;
    end_time: string;
    slot_duration_min: number;
  }>,
  gate: { promise: Promise<void> },
  counter: {
    attempted: number;
    applied: number;
    payloads: Record<string, unknown>[];
  },
  serverState: {
    pending_reschedule_date: string | null;
    pending_reschedule_time: string | null;
    reschedule_status: string | null;
  },
) {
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
        then: (resolve: (v: { data: unknown; error: unknown }) => unknown) => {
          if (pendingUpdate && table === "bookings") {
            const payload = pendingUpdate;
            counter.attempted += 1;
            counter.payloads.push(payload);
            return gate.promise.then(() => {
              const newDate = (payload.pending_reschedule_date ?? null) as string | null;
              const newTime = (payload.pending_reschedule_time ?? null) as string | null;
              const newStatus = (payload.reschedule_status ?? null) as string | null;
              const isDuplicate =
                serverState.reschedule_status === "pending" &&
                newStatus === "pending" &&
                serverState.pending_reschedule_date === newDate &&
                serverState.pending_reschedule_time === newTime;
              if (!isDuplicate) {
                serverState.pending_reschedule_date = newDate;
                serverState.pending_reschedule_time = newTime;
                serverState.reschedule_status = newStatus;
                counter.applied += 1;
              }
              return resolve({ data: null, error: null });
            });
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

async function setup() {
  vi.resetModules();
  navigateSpy.mockReset();
  toastSuccess.mockReset();
  toastError.mockReset();

  const window_ = { start: "10:00:00", end: "12:00:00", durationMin: 30 };
  const availability = Array.from({ length: 7 }, (_, dow) => ({
    day_of_week: dow,
    start_time: window_.start,
    end_time: window_.end,
    slot_duration_min: window_.durationMin,
  }));
  const gate = deferred<void>();
  const counter = {
    attempted: 0,
    applied: 0,
    payloads: [] as Record<string, unknown>[],
  };
  const serverState = {
    pending_reschedule_date: null as string | null,
    pending_reschedule_time: null as string | null,
    reschedule_status: null as string | null,
  };
  const client = makeClient(makeBooking(), availability, gate, counter, serverState);

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (!url.includes("/api/public/available-slots")) {
        return new Response("not found", { status: 404 });
      }
      const slots: Slot[] = [];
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
  return { gate, counter, client };
}

const dayButtons = () =>
  Array.from(document.querySelectorAll<HTMLButtonElement>(".grid.grid-cols-7 > button"));
const slotButtons = () =>
  Array.from(
    document.querySelectorAll<HTMLButtonElement>(".grid.grid-cols-3.sm\\:grid-cols-5 > button"),
  );
const actionButton = () => document.querySelector("[data-approval-action]") as HTMLButtonElement;
const proceedButton = () =>
  Array.from(document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')).find(
    (b) => b.textContent?.includes("변경 진행"),
  ) as HTMLButtonElement | undefined;

describe("/booking-change/$bookingId — E2E: 동시(병렬) 변경 승인 요청 dedupe", () => {
  beforeEach(() => cleanup());
  afterEach(() => vi.unstubAllGlobals());

  it("UI 변경 승인 요청 in-flight 중 동일 페이로드가 동시 도착해도 영속 pending 변경은 1건이다", async () => {
    const { gate, counter, client } = await setup();

    // 1) UI 흐름: 변경 승인 요청 발사 (gate 로 in-flight 보류).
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
    await waitFor(() => expect(document.querySelector('[role="alertdialog"]')).not.toBeNull());
    const agree = document.querySelector<HTMLButtonElement>('[role="checkbox"]');
    await act(async () => {
      agree!.click();
    });
    const proceed = proceedButton()!;
    expect(proceed.disabled).toBe(false);
    proceed.click();

    // 첫 번째 update 가 supabase 에 도달했는지(전송됨, 아직 보류) 확인.
    await waitFor(() => expect(counter.attempted).toBe(1));
    expect(counter.applied).toBe(0);

    // 2) 동시 도착하는 "다른 세션" 의 동일 페이로드 update 를 직접 발사.
    //    (실제 운영에서 다른 탭/세션이 같은 시점에 변경 승인 요청을 보낸 상황)
    const samePayload = { ...counter.payloads[0] };
    const second = (
      client as unknown as {
        from: (t: string) => {
          update: (p: Record<string, unknown>) => {
            eq: (...a: unknown[]) => {
              then: (r: (v: unknown) => unknown) => Promise<unknown>;
            };
          };
        };
      }
    )
      .from("bookings")
      .update(samePayload)
      .eq("id", bookingId);
    const secondPromise =
      (second as unknown as Promise<unknown>).then?.((v: unknown) => v) ?? Promise.resolve();

    await waitFor(() => expect(counter.attempted).toBe(2));

    // 3) 두 in-flight 요청을 동시에 풀어 dedupe 가 적용되는지 본다.
    gate.resolve();
    await act(async () => {
      await secondPromise;
      await new Promise((r) => setTimeout(r, 0));
    });

    // 두 시도 모두 서버에 도달했지만, 영속화된 pending 변경은 1건뿐.
    expect(counter.attempted).toBe(2);
    expect(counter.applied).toBe(1);
    expect(counter.payloads[0].reschedule_status).toBe("pending");
    expect(counter.payloads[1].reschedule_status).toBe("pending");
    expect(counter.payloads[0].pending_reschedule_date).toBe(
      counter.payloads[1].pending_reschedule_date,
    );
    expect(counter.payloads[0].pending_reschedule_time).toBe(
      counter.payloads[1].pending_reschedule_time,
    );
    // UI 세션은 정상 성공 흐름(에러 토스트 금지, /mypage 이동 1회).
    expect(toastError).not.toHaveBeenCalled();
    expect(toastSuccess).toHaveBeenCalledTimes(1);
    expect(navigateSpy).toHaveBeenCalledTimes(1);
    expect(navigateSpy).toHaveBeenCalledWith({ to: "/mypage" });
  });
});
