import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { installRouteHarness } from "@/test/route-harness";

const tarotistFixture = {
  id: "t-1",
  slug: "daon",
  name: "다온",
  title: "타로 마스터",
  specialty: "연애",
  years: 10,
  rating: 4.9,
  reviews_count: 120,
  price_30min: 50000,
};

// 2026-06-03 = Wed. 7일 그리드: [Wed, Thu, Fri, Sat, Sun, Mon, Tue].
const FIXED_NOW = new Date("2026-06-03T09:00:00+09:00");

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
};
function defer<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/**
 * tarotist_availability 의 응답을 외부에서 제어 가능한 deferred 로
 * 만든 커스텀 supabase 클라이언트. 다른 테이블/RPC 는 빈 결과를 즉시
 * 반환한다.
 */
function makeDeferredSupabase(availability: Deferred<Array<Record<string, unknown>>>) {
  const builderFor = (table: string) => {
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
      gt: chain,
      gte: chain,
      lt: chain,
      lte: chain,
      like: chain,
      ilike: chain,
      is: chain,
      order: chain,
      limit: chain,
      range: chain,
      maybeSingle: async () => ({ data: null, error: null }),
      single: async () => ({ data: null, error: null }),
      then: (resolve: (v: { data: unknown; error: null }) => unknown) => {
        if (table === "tarotists") {
          return resolve({ data: [tarotistFixture], error: null });
        }
        if (table === "tarotist_availability") {
          return availability.promise.then((rows) => resolve({ data: rows, error: null }));
        }
        return resolve({ data: [], error: null });
      },
    });
    return builder;
  };
  return {
    from: (table: string) => builderFor(table),
    rpc: async () => ({ data: [], error: null }),
    channel: () => {
      const ch: Record<string, unknown> = {
        on: () => ch,
        subscribe: () => ch,
        unsubscribe: () => ({}),
      };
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

describe("/consult availability empty → refilled sync", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(FIXED_NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("clears an invalid date, selected time and filters when availability arrives", async () => {
    // 가용시간 응답을 외부에서 늦게 해소하도록 만든다 — 첫 렌더 시점에는
    // availability=[] (loading) 상태가 유지된다.
    const availability = defer<Array<Record<string, unknown>>>();
    installRouteHarness({
      reset: true,
      auth: { user: null },
      supabase: makeDeferredSupabase(availability),
    });
    const mod = await import("./consult");
    render(
      <mod.ConsultPage
        // Fri 2026-06-05 — 곧 들어올 가용시간(Wed/Thu) 기준으로는 휴무.
        initialSelectedDate="2026-06-05"
        initialSelectedTarotistId={tarotistFixture.id}
      />,
    );

    // 가용 데이터가 아직 빈 상태(loading) — 휴무 안내는 표시되지 않는다.
    // (availability.length === 0 일 때 selectedDateIsDayOff 가 false 로 평가)
    await screen.findByTestId("consult-date-grid");
    expect(screen.queryByTestId("consult-dayoff-notice")).not.toBeInTheDocument();

    // 이 시점에는 시간 입력이 활성 상태 — 사용자가 필터 값을 미리 입력.
    const timeFrom = (await screen.findByTestId("consult-time-from")) as HTMLInputElement;
    const timeTo = (await screen.findByTestId("consult-time-to")) as HTMLInputElement;
    expect(timeFrom.disabled).toBe(false);
    expect(timeTo.disabled).toBe(false);
    fireEvent.change(timeFrom, { target: { value: "11:00" } });
    fireEvent.change(timeTo, { target: { value: "17:00" } });
    expect(timeFrom.value).toBe("11:00");
    expect(timeTo.value).toBe("17:00");

    // 가용시간이 채워진다 — Wed(3) / Thu(4) 만. Fri 는 휴무로 판정되어야 한다.
    await act(async () => {
      availability.resolve([
        { day_of_week: 3, start_time: "10:00", end_time: "18:00", slot_duration_min: 30 },
        { day_of_week: 4, start_time: "10:00", end_time: "18:00", slot_duration_min: 30 },
      ]);
    });

    // Availability invalidates the selected date entirely. This prevents a
    // hidden stale date/time from reaching the booking confirmation action.
    await waitFor(() => {
      expect(screen.queryByTestId("consult-time-from")).not.toBeInTheDocument();
      expect(screen.queryByTestId("consult-time-to")).not.toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: /예약 접수하기/ })).not.toBeInTheDocument();
    expect(screen.queryByTestId("consult-no-availability-notice")).not.toBeInTheDocument();
    expect(screen.queryByTestId("slot-10:00")).not.toBeInTheDocument();
    const buttons = screen
      .getByTestId("consult-date-grid")
      .querySelectorAll<HTMLButtonElement>("button");
    expect(buttons[2]).toBeDisabled(); // Friday remains unavailable.
    fireEvent.click(buttons[1]); // Choose available Thursday.
    expect(await screen.findByTestId("slot-10:00")).toBeEnabled();
    expect(screen.getByTestId("consult-time-from")).toHaveValue("");
    expect(screen.getByTestId("consult-time-to")).toHaveValue("");
    expect(screen.getByTestId("consult-time-from")).toBeEnabled();
    expect(screen.getByTestId("consult-time-to")).toBeEnabled();
    expect(screen.queryByRole("button", { name: /예약 접수하기/ })).not.toBeInTheDocument();
  });
});
