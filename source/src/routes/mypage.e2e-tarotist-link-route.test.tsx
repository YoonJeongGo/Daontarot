import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * E2E: 마이페이지 카드의 상담사 이름/타이틀을 클릭하면
 * 해당 예약의 상세 화면(/booking-change/{bookingId}?tab=change)으로
 * 정확히 라우팅되는지 검증.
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

function makeBooking(id: string, opts: { name?: string; title?: string; date?: string } = {}) {
  return {
    id,
    booking_date: opts.date ?? "2099-04-01",
    booking_time: "10:00:00",
    status: "pending_payment" as const,
    price: 50000,
    paid_at: null,
    pending_reschedule_date: null,
    pending_reschedule_time: null,
    reschedule_status: null,
    tarotists: {
      name: opts.name ?? "다온",
      title: opts.title ?? "타로 마스터",
    },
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
    return { ...mod, Link, useNavigate: () => () => {}, useParams: () => ({}) };
  });
  const mod = await import("./mypage");
  const MyPage = mod.Route.options.component as React.ComponentType;
  render(<MyPage />);
  await waitFor(() => {
    expect(document.body.textContent ?? "").toContain("예정된 상담");
  });
}

const tarotistLink = (id: string) =>
  document.querySelector<HTMLAnchorElement>(`[data-testid="tarotist-link-${id}"]`);

describe("/mypage — 상담사 이름/타이틀 클릭 시 예약 상세로 라우팅", () => {
  beforeEach(() => cleanup());
  afterEach(() => vi.resetModules());

  it("단일 booking: href = /booking-change/{id}?tab=change", async () => {
    const id = "12345678-1234-1234-1234-1234567890ab";
    await renderMyPage([makeBooking(id)]);
    const link = tarotistLink(id);
    expect(link).not.toBeNull();
    expect(link!.getAttribute("href")).toBe(`/booking-change/${id}?tab=change`);
    // 링크 안에 상담사 이름/타이틀이 정확히 표시되어야 한다.
    expect(link!.textContent).toContain("다온");
    expect(link!.textContent).toContain("타로 마스터");
  });

  it("여러 booking: 각 링크가 자기 자신의 bookingId 만 포함", async () => {
    const a = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
    const b = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
    const c = "cccccccc-cccc-cccc-cccc-cccccccccccc";
    await renderMyPage([
      makeBooking(a, { name: "다온", date: "2099-04-02" }),
      makeBooking(b, { name: "별이", date: "2099-04-03" }),
      makeBooking(c, { name: "하늘", date: "2099-04-04" }),
    ]);
    expect(tarotistLink(a)!.getAttribute("href")).toBe(`/booking-change/${a}?tab=change`);
    expect(tarotistLink(b)!.getAttribute("href")).toBe(`/booking-change/${b}?tab=change`);
    expect(tarotistLink(c)!.getAttribute("href")).toBe(`/booking-change/${c}?tab=change`);
    // 다른 카드의 id 가 섞이지 않아야 한다.
    expect(tarotistLink(a)!.getAttribute("href")!.includes(b)).toBe(false);
    expect(tarotistLink(a)!.getAttribute("href")!.includes(c)).toBe(false);
  });
});
