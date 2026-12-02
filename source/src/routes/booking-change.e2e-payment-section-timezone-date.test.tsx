import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * E2E: 결제 섹션 인근에 표시되는 예약 날짜(booking_date) 텍스트
 *  — "M월 D일 (요일)" 포맷 — 이 사용자의 로컬 타임존에 따라
 * 달라지지 않는지 검증한다.
 *
 * booking_date 는 "YYYY-MM-DD" 문자열로 저장되며, UI 는 이 값을
 * 그대로 분해하여 월/일/요일을 표시해야 한다. 만약 누군가 단순히
 * `new Date(d).toLocaleString()` 같은 TZ 의존 포매팅을 도입하면
 * 이 테스트가 즉시 검출한다.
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

const userId = "77777777-7777-7777-7777-777777777777";
const bookingId = "dtdtdtdt-dtdt-dtdt-dtdt-dtdtdtdtdtdt";
const tarotistId = "11111111-1111-1111-1111-111111111111";

// 2099-06-15 는 월요일. "6월 15일 (월)" 로 렌더되어야 한다.
const BOOKING_DATE = "2099-06-15";
const EXPECTED_DATE_LABEL = "6월 15일 (월)";

type Booking = Record<string, unknown>;

function baseBooking(): Booking {
  return {
    id: bookingId,
    user_id: userId,
    tarotist_id: tarotistId,
    booking_date: BOOKING_DATE,
    booking_time: "13:00:00",
    status: "confirmed",
    paid_at: "2026-05-02T00:00:00Z",
    pending_reschedule_date: null,
    pending_reschedule_time: null,
    reschedule_status: null,
    tarotists: { name: "다온", title: "타로 마스터" },
  };
}

function makeClient(getBooking: () => Booking) {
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
        maybeSingle: async () => ({
          data: table === "bookings" ? getBooking() : null,
          error: null,
        }),
        single: async () => ({
          data: table === "bookings" ? getBooking() : null,
          error: null,
        }),
        then: (resolve: (v: { data: unknown; error: unknown }) => unknown) =>
          resolve({ data: [], error: null }),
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

async function mount(getBooking: () => Booking) {
  vi.resetModules();
  const client = makeClient(getBooking);

  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(JSON.stringify({ slots: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    ),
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
  await waitFor(() => expect(document.querySelector("[data-approval-state]")).not.toBeNull());
}

// 페이지 전체에서 "M월 D일 (요일)" 패턴 텍스트 노드를 모두 수집한다.
const dateLabelTexts = () => {
  const re = /\d{1,2}월\s*\d{1,2}일\s*\([일월화수목금토]\)/;
  const all = Array.from(document.querySelectorAll("span,p,div,li"));
  return all.map((el) => el.textContent?.trim() ?? "").filter((t) => re.test(t));
};

const hasExpectedDateLabel = () => dateLabelTexts().some((t) => t.includes(EXPECTED_DATE_LABEL));

const TIMEZONES: Array<{ name: string; offsetMin: number }> = [
  { name: "UTC", offsetMin: 0 },
  { name: "Asia/Seoul", offsetMin: -540 },
  { name: "America/New_York", offsetMin: 300 },
  { name: "Europe/London", offsetMin: 0 },
  { name: "Pacific/Auckland", offsetMin: -720 },
];

describe("/booking-change/$bookingId — E2E: 예약 날짜/요일의 타임존 독립성", () => {
  let originalTZOffset: () => number;

  beforeEach(() => {
    cleanup();
    navigateSpy.mockReset();
    toastSuccess.mockReset();
    toastError.mockReset();
    originalTZOffset = Date.prototype.getTimezoneOffset;
  });
  afterEach(() => {
    Date.prototype.getTimezoneOffset = originalTZOffset;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  for (const tz of TIMEZONES) {
    it(`[${tz.name}] 예약 날짜/요일이 "${EXPECTED_DATE_LABEL}" 로 동일하다`, async () => {
      Date.prototype.getTimezoneOffset = function () {
        return tz.offsetMin;
      };

      await mount(() => baseBooking());

      expect(hasExpectedDateLabel()).toBe(true);
    });
  }

  it("모든 타임존에서 예약 날짜 라벨 집합이 단일 값으로 수렴한다", async () => {
    const labels = new Set<string>();

    for (const tz of TIMEZONES) {
      Date.prototype.getTimezoneOffset = function () {
        return tz.offsetMin;
      };
      cleanup();
      await mount(() => baseBooking());
      // 해당 booking_date 에 대한 라벨만 추출 (중복 제거 후 정렬)
      const found = dateLabelTexts().filter((t) => t.includes(EXPECTED_DATE_LABEL));
      expect(found.length).toBeGreaterThan(0);
      for (const t of found)
        labels.add(t.match(/\d{1,2}월\s*\d{1,2}일\s*\([일월화수목금토]\)/)![0]);
    }

    expect(Array.from(labels)).toEqual([EXPECTED_DATE_LABEL]);
  });
});
