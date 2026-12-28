import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, screen, fireEvent } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * E2E: 마이페이지의 "입금 보고" CTA 가 저장된 booking 의 id 를 그대로 사용해
 *   - 정확한 경로(/payments/checkout)
 *   - 정확한 쿼리(?bookingId={id})
 * 를 생성하는지 검증한다. 여러 booking 이 동시에 노출되어도 각 카드가
 * 자기 booking 의 id 만을 링크에 포함해야 한다.
 *
 * 입금 보고는 자동 확정 정책이다. paid_at 이 채워진 과거 pending_payment
 * 데이터에도 입금을 다시 보고하도록 유도하는 CTA 가 노출되지 않는다.
 */

vi.mock("@/lib/toast-dedupe", () => ({
  toast: Object.assign((..._a: unknown[]) => undefined, {
    success: vi.fn(),
    error: vi.fn(),
  }),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
  Toaster: () => null,
}));

const userId = "33333333-3333-3333-3333-333333333333";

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

function makeBooking(id: string, opts: { paid_at?: string | null; date?: string } = {}) {
  return {
    id,
    booking_date: opts.date ?? "2099-04-01",
    booking_time: "10:00:00",
    status: "pending_payment" as const,
    price: 50000,
    paid_at: opts.paid_at ?? null,
    pending_reschedule_date: null,
    pending_reschedule_time: null,
    reschedule_status: null,
    tarotists: { name: "다온", title: "타로 마스터" },
  };
}

async function renderMyPage(bookings: Array<Record<string, unknown>>) {
  vi.resetModules();
  vi.doMock("@/lib/auth", () => makeAuthModule({ user: { id: userId, email: "u@example.com" } }));
  vi.doMock("@/integrations/supabase/client", () => ({
    supabase: makeMypageClient(bookings),
  }));
  vi.doMock("@tanstack/react-router", async () => {
    const mod = await makeRouterModule({});
    // search 객체를 querystring 으로 직렬화해 href 에 반영하는 Link 모킹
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
  const mod = await import("./mypage");
  const MyPage = mod.Route.options.component as React.ComponentType;
  render(<MyPage />);
  await waitFor(() => {
    expect(document.body.textContent ?? "").toContain("예정된 상담");
  });
}

const checkoutCtas = () =>
  Array.from(document.querySelectorAll<HTMLAnchorElement>("a")).filter((a) =>
    a.textContent?.includes("입금 안내 · 보고"),
  );

describe("/mypage — 입금 보고 CTA 링크가 저장된 bookingId 기준으로 정확히 생성", () => {
  beforeEach(() => cleanup());
  afterEach(() => vi.resetModules());

  it("keeps the missed-room review reachable after refund approval without opening unpaid or simulated cancellations", async () => {
    const row = {
      ...makeBooking("paid", { date: "2025-12-25", paid_at: "2025-12-25T00:00:00Z" }),
      is_instant: true,
      payment_environment: "live",
      status: "cancelled",
    };
    await renderMyPage([
      row,
      { ...row, id: "late", status: "confirmed" },
      { ...row, id: "simulated", payment_environment: "simulation" },
      { ...row, id: "unpaid", paid_at: null },
      { ...row, id: "scheduled", is_instant: false },
    ]);
    expect(
      screen
        .getAllByRole("link", { name: "입장·환불 확인" })
        .map((link) => link.getAttribute("href")),
    ).toEqual(["/consult-room/paid", "/consult-room/late"]);
    expect(checkoutCtas()).toHaveLength(0);
  });

  it("shows a single deposit action, the linked inquiry and the correct instant cancellation path", async () => {
    const id = "11111111-1111-4111-8111-111111111111",
      teacher = "20000000-0000-4000-8000-000000000001";
    await renderMyPage([{ ...makeBooking(id), is_instant: true, tarotist_id: teacher }]);
    expect(checkoutCtas()).toHaveLength(1);
    expect(screen.getByRole("link", { name: "미입금 취소" })).toHaveAttribute("href", "/instant");
    expect(screen.getByRole("link", { name: "이 예약 문의" })).toHaveAttribute(
      "href",
      "/messages?counselorId=" + teacher + "&bookingId=" + id,
    );
    expect(screen.queryByText("시간 변경")).toBeNull();
    expect(screen.queryByText(/24시간/)).toBeNull();
    expect(screen.queryByText("취소 불가")).toBeNull();
  });
  it("presents upcoming bookings in time order and keeps record and management actions together", async () => {
    const id = "11111111-1111-4111-8111-111111111111";
    await renderMyPage([
      makeBooking("later", { date: "2099-06-10" }),
      {
        ...makeBooking(id, { date: "2099-06-09", paid_at: "2099-06-03T00:00:00Z" }),
        status: "confirmed",
      },
    ]);
    const first = screen.getAllByText("예약 관리")[0].closest("details")!;
    expect(first).toHaveTextContent("상담 기록");
    expect(first).not.toHaveAttribute("open");
    expect(document.querySelector('a[href="/consult-room/' + id + '"]')).toBeVisible();
    fireEvent.click(first.querySelector("summary")!);
    expect(first).toHaveAttribute("open");
    expect(screen.getByRole("link", { name: "상담 기록" })).toHaveAttribute(
      "href",
      "/consultation/" + id,
    );
  });

  it("단일 booking: href = /payments/checkout?bookingId={저장된 id}", async () => {
    const id = "12345678-1234-1234-1234-1234567890ab";
    await renderMyPage([makeBooking(id)]);
    const ctas = checkoutCtas();
    expect(ctas.length).toBe(1);
    expect(ctas[0].getAttribute("href")).toBe(`/payments/checkout?bookingId=${id}`);
  });

  it("여러 booking: 각 카드의 CTA href 가 자기 자신의 id 만을 포함", async () => {
    const a = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
    const b = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
    const c = "cccccccc-cccc-cccc-cccc-cccccccccccc";
    await renderMyPage([
      makeBooking(a, { date: "2099-04-02" }),
      makeBooking(b, { date: "2099-04-03" }),
      makeBooking(c, { date: "2099-04-04" }),
    ]);
    const hrefs = checkoutCtas().map((a) => a.getAttribute("href"));
    expect(hrefs.length).toBe(3);
    expect(hrefs).toContain(`/payments/checkout?bookingId=${a}`);
    expect(hrefs).toContain(`/payments/checkout?bookingId=${b}`);
    expect(hrefs).toContain(`/payments/checkout?bookingId=${c}`);
    // id 가 다른 카드로 새지 않았는지 — 각 href 는 정확히 하나의 id 만 포함
    for (const h of hrefs) {
      const matches = (h ?? "").match(/bookingId=/g) ?? [];
      expect(matches.length).toBe(1);
    }
  });

  it("paid_at 이 있는 과거 booking 은 결제 완료로 표시하고 CTA 는 노출하지 않음", async () => {
    const paidId = "dddddddd-dddd-dddd-dddd-dddddddddddd";
    const unpaidId = "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee";
    await renderMyPage([
      makeBooking(paidId, { paid_at: "2026-05-01T00:00:00Z" }),
      makeBooking(unpaidId),
    ]);
    const hrefs = checkoutCtas().map((a) => a.getAttribute("href"));
    // 미입금 1건만 CTA 노출
    expect(hrefs).toEqual([`/payments/checkout?bookingId=${unpaidId}`]);
    // paid_at 이 있는 booking 의 id 는 어떤 CTA href 에도 들어가면 안 된다.
    expect(hrefs.some((h) => h?.includes(paidId))).toBe(false);
    expect(document.body.textContent).toContain("결제 완료");
    expect(document.body.textContent).not.toContain("입금 확인 중");
  });
});
