import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * E2E: 마이페이지 "예정된 상담" 카드에 노출되는
 *   - 상담사명 / 타이틀
 *   - 날짜 (한글 포맷)
 *   - 시간 (HH:MM)
 *   - "입금 보고" CTA 의 텍스트 및 링크 (/payments/checkout?bookingId=…)
 * 이 저장된 booking 값과 정확히 일치하는지 검증한다.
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
const tarotistName = "다온";
const tarotistTitle = "타로 마스터";
const savedDate = "2099-03-15"; // 일요일
const savedTime = "14:30:00";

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

function formatDateForUi(d: string) {
  const dt = new Date(d);
  const day = ["일", "월", "화", "수", "목", "금", "토"][dt.getDay()];
  return `${dt.getMonth() + 1}월 ${dt.getDate()}일 (${day})`;
}

describe("/mypage — 저장된 booking 값이 카드 UI/링크에 그대로 반영", () => {
  beforeEach(() => {
    cleanup();
    toastSuccess.mockReset();
    toastError.mockReset();
  });
  afterEach(() => {
    vi.resetModules();
  });

  it("상담사·날짜·시간 텍스트와 입금 보고 링크가 저장값과 일치", async () => {
    const savedBooking = {
      id: bookingId,
      booking_date: savedDate,
      booking_time: savedTime,
      party_size: 3,
      duration_min: 30,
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
      supabase: makeMypageClient([
        savedBooking,
        {
          ...savedBooking,
          id: "66666666-6666-6666-6666-666666666667",
          booking_date: "2020-03-15",
          status: "completed",
          party_size: 2,
          duration_min: 90,
          price: 73000,
        },
      ]),
    }));
    vi.doMock("@tanstack/react-router", async () => {
      const mod = await makeRouterModule({});
      // 기본 Link 는 search 객체를 href 로 직렬화하지 않으므로,
      // 이 테스트에서는 search 객체를 쿼리스트링으로 포함하는 href 를 만든다.
      const Link = (props: Record<string, unknown> & { children?: React.ReactNode }) => {
        const {
          activeProps: _a,
          activeOptions: _o,
          preload: _p,
          to,
          search,
          params,
          children,
          ...rest
        } = props as Record<string, unknown> & { children?: React.ReactNode };
        let href = String(to ?? "#");
        if (params && typeof params === "object") {
          for (const [k, v] of Object.entries(params as Record<string, unknown>)) {
            href = href.replace(`$${k}`, String(v));
          }
        }
        if (search && typeof search === "object") {
          const qs = new URLSearchParams(
            Object.entries(search as Record<string, unknown>).map(
              ([k, v]) => [k, String(v)] as [string, string],
            ),
          ).toString();
          if (qs) href += `?${qs}`;
        }
        return (
          <a href={href} {...(rest as Record<string, unknown>)}>
            {children as React.ReactNode}
          </a>
        );
      };
      return {
        ...mod,
        Link,
        useNavigate: () => () => {},
        useParams: () => ({}),
      };
    });

    const mypageMod = await import("./mypage");
    const MyPage = mypageMod.Route.options.component as React.ComponentType;
    render(<MyPage />);

    // 카드가 그려질 때까지 대기
    await waitFor(() => {
      expect(document.body.textContent ?? "").toContain("예정된 상담 (1)");
    });

    // ── 텍스트 ─────────────────────────────────────────────
    const text = document.body.textContent ?? "";
    expect(text).toContain(`${tarotistName} (${tarotistTitle})`);
    expect(text).toContain(formatDateForUi(savedDate)); // "3월 15일 (일)"
    expect(text).toContain(savedTime.slice(0, 5)); // "14:30"
    expect(text).toContain("3명 · 30분");
    expect(text).toContain("예약 금액 50,000원");
    expect(text).toContain("2명 · 90분 · 예약 금액 73,000원");

    // ── 현재 입금 보고 경로에도 저장된 예약 ID를 그대로 전달 ─────
    const anchors = Array.from(document.querySelectorAll<HTMLAnchorElement>("a"));
    const cta = anchors.find((a) => a.textContent?.includes("입금 안내 · 보고"));
    expect(cta, "입금 보고 anchor not found").toBeTruthy();
    const href = cta!.getAttribute("href") ?? "";
    expect(href).toBe(`/payments/checkout?bookingId=${bookingId}`);

    // ── "시간 변경" 링크는 동일 booking id 로 booking-change 페이지를 가리켜야 함
    const changeLink = anchors.find((a) => a.textContent?.includes("시간 변경"));
    expect(changeLink, "시간 변경 anchor not found").toBeTruthy();
    const changeHref = changeLink!.getAttribute("href") ?? "";
    expect(changeHref).toContain(`/booking-change/${bookingId}`);
    expect(changeHref).toContain("tab=change");
  });
});
