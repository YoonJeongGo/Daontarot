import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * E2E: paid_at 이 채워진 (입금 확인 중) booking 카드에는
 * 상담사 이름/타이틀 클릭 라우팅 링크가 노출되지 않아야 한다.
 * - 미입금 booking 에는 정상적으로 링크가 노출
 * - 입금 확인 중 booking 에는 링크 대신 plain text 로만 표시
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

describe("/mypage — paid_at booking 의 상담사 링크 비노출", () => {
  beforeEach(() => cleanup());
  afterEach(() => vi.resetModules());

  it("paid_at 단일: 상담사 링크 없음, plain text 로 이름/타이틀 표시", async () => {
    const id = "11111111-1111-1111-1111-111111111111";
    await renderMyPage([makeBooking(id, { paid_at: "2026-05-01T00:00:00Z" })]);
    expect(document.querySelector(`[data-testid="tarotist-link-${id}"]`)).toBeNull();
    const text = document.querySelector(`[data-testid="tarotist-text-${id}"]`);
    expect(text).not.toBeNull();
    expect(text!.textContent).toContain("다온");
    expect(text!.textContent).toContain("타로 마스터");
    // 상담사 이름/타이틀 텍스트 자체는 anchor 안에 들어가 있으면 안 된다.
    expect(text!.closest("a")).toBeNull();
  });

  it("혼합: paid 카드는 링크 없음, 미입금 카드만 링크 존재", async () => {
    const paidId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
    const unpaidId = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
    await renderMyPage([
      makeBooking(paidId, {
        paid_at: "2026-05-01T00:00:00Z",
        date: "2099-04-02",
      }),
      makeBooking(unpaidId, { date: "2099-04-03" }),
    ]);
    // paid: 링크 없음
    expect(document.querySelector(`[data-testid="tarotist-link-${paidId}"]`)).toBeNull();
    expect(document.querySelector(`[data-testid="tarotist-text-${paidId}"]`)).not.toBeNull();
    // unpaid: 링크 존재 + 정확한 href
    const unpaidLink = document.querySelector<HTMLAnchorElement>(
      `[data-testid="tarotist-link-${unpaidId}"]`,
    );
    expect(unpaidLink).not.toBeNull();
    expect(unpaidLink!.getAttribute("href")).toBe(`/booking-change/${unpaidId}?tab=change`);
    // paid 카드의 이름/타이틀 텍스트는 anchor 로 감싸지지 않아야 한다.
    const paidText = document.querySelector(`[data-testid="tarotist-text-${paidId}"]`);
    expect(paidText).not.toBeNull();
    expect(paidText!.closest("a")).toBeNull();
  });
});
