import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * E2E: 결제 섹션(및 인접 예약 요약)에 표시되는 시간/문구가
 * 사용자의 로컬 타임존에 따라 달라지지 않는지 검증한다.
 *
 * 시뮬레이션 타임존(UTC / Asia/Seoul / America/New_York /
 * Europe/London / Pacific/Auckland)별로 각각 마운트한 뒤:
 *   - 예약 시간(booking_time) 텍스트가 항상 "13:00" 으로 동일하고
 *   - 결제 상태 배지 텍스트가 항상 "결제 완료" 이며
 *   - 결제 안내 문구(aria-live 영역) 의 텍스트가 동일하게 유지되는지
 * 를 단언한다.
 *
 * 이 invariants 는 booking_time / 배지 / 안내문구가 모두 문자열 기반
 * 으로 렌더되어야 한다는 설계 규약을 잠가둔다. 만약 누군가 Date 기반
 * 포매팅을 도입해 TZ 의존성이 생기면 이 테스트가 즉시 검출한다.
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

const userId = "66666666-6666-6666-6666-666666666666";
const bookingId = "tztztztz-tztz-tztz-tztz-tztztztztztz";
const tarotistId = "11111111-1111-1111-1111-111111111111";

type Booking = Record<string, unknown>;

function baseBooking(): Booking {
  return {
    id: bookingId,
    user_id: userId,
    tarotist_id: tarotistId,
    booking_date: "2099-06-15",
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

const PAYMENT_LABELS = ["결제 완료", "상담 완료", "입금 확인 중", "입금 대기", "취소됨"];

const paymentSection = () =>
  Array.from(document.querySelectorAll<HTMLElement>('section[aria-live="polite"]')).find((s) =>
    Array.from(s.querySelectorAll("span")).some((sp) =>
      PAYMENT_LABELS.some((label) => sp.textContent?.trim() === label),
    ),
  );

const paymentBadgeText = () => {
  const sec = paymentSection();
  if (!sec) return "";
  const spans = Array.from(sec.querySelectorAll<HTMLSpanElement>("span"));
  const badge = spans.find((s) => PAYMENT_LABELS.some((label) => s.textContent?.trim() === label));
  return badge?.textContent?.trim() ?? "";
};

// aria-live="polite" 결제 안내 문구(섹션 하단 박스) 의 텍스트를 추출한다.
const paymentGuidanceText = () => {
  const sec = paymentSection();
  if (!sec) return "";
  const guidance = sec.querySelector('[aria-live="polite"]') as HTMLElement | null;
  return (guidance?.textContent ?? "").replace(/\s+/g, " ").trim();
};

// 페이지 전체에서 booking_time(예약 시간) 텍스트 노드를 찾는다.
const bookingTimeText = () => {
  // booking_time 은 ".slice(0,5)" 결과 "13:00" 로 렌더된다.
  const all = Array.from(document.querySelectorAll("span"));
  const found = all.find((s) => s.textContent?.trim() === "13:00");
  return found?.textContent?.trim() ?? "";
};

const TIMEZONES: Array<{ name: string; offsetMin: number }> = [
  { name: "UTC", offsetMin: 0 },
  { name: "Asia/Seoul", offsetMin: -540 },
  { name: "America/New_York", offsetMin: 300 },
  { name: "Europe/London", offsetMin: 0 },
  { name: "Pacific/Auckland", offsetMin: -720 },
];

describe("/booking-change/$bookingId — E2E: 결제 섹션 시간/문구의 타임존 독립성", () => {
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
    it(`[${tz.name}] 예약 시간/배지/안내 문구가 동일하게 유지된다`, async () => {
      // 시뮬레이션: Date 의 getTimezoneOffset 을 해당 TZ 로 고정.
      Date.prototype.getTimezoneOffset = function () {
        return tz.offsetMin;
      };

      await mount(() => baseBooking());

      // (1) 예약 시간 "13:00" 은 어떤 TZ 에서도 동일해야 한다.
      expect(bookingTimeText()).toBe("13:00");

      // (2) 결제 상태 배지는 "결제 완료" 로 동일해야 한다.
      expect(paymentBadgeText()).toBe("결제 완료");

      // (3) 결제 안내 문구가 비어있지 않고, 표준 메시지 중 하나여야 한다.
      const guidance = paymentGuidanceText();
      expect(guidance.length).toBeGreaterThan(0);
      expect(guidance).toMatch(/결제|입금|상담|취소|승인/);
    });
  }

  it("모든 타임존에서 예약 시간/배지/안내 문구의 결과 집합이 단일 값으로 수렴한다", async () => {
    const bookingTimes = new Set<string>();
    const badges = new Set<string>();
    const guidances = new Set<string>();

    for (const tz of TIMEZONES) {
      Date.prototype.getTimezoneOffset = function () {
        return tz.offsetMin;
      };
      cleanup();
      await mount(() => baseBooking());
      bookingTimes.add(bookingTimeText());
      badges.add(paymentBadgeText());
      guidances.add(paymentGuidanceText());
    }

    expect(Array.from(bookingTimes)).toEqual(["13:00"]);
    expect(Array.from(badges)).toEqual(["결제 완료"]);
    expect(guidances.size).toBe(1);
  });
});
