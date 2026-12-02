import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * E2E: 다중 booking 이 동시에 노출되는 상황에서, 각 카드의
 * 상담사 이름/타이틀 링크가 정확히 자기 booking 의 id 만으로
 * /booking-change/{id}?tab=change 로 라우팅되는지를 검증.
 *
 * 검증 포인트:
 *  - 카드 수 = 링크 수
 *  - 각 카드의 href 는 정확히 해당 booking 의 id 를 사용
 *  - 다른 booking 의 id 가 한 카드의 href 안으로 새지 않음
 *  - 모든 href 가 서로 unique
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

const tarotistLinks = () =>
  Array.from(document.querySelectorAll<HTMLAnchorElement>('a[data-testid^="tarotist-link-"]'));

describe("/mypage — 다중 booking 상담사 링크 라우팅 격리", () => {
  beforeEach(() => cleanup());
  afterEach(() => vi.resetModules());

  it("3건: 각 카드 href = /booking-change/{본인 id}?tab=change", async () => {
    const ids = [
      "11111111-1111-1111-1111-111111111111",
      "22222222-2222-2222-2222-222222222222",
      "33333333-3333-3333-3333-333333333333",
    ];
    await renderMyPage(
      ids.map((id, i) =>
        makeBooking(id, {
          name: `상담사${i}`,
          title: `타이틀${i}`,
          date: `2099-04-0${i + 1}`,
        }),
      ),
    );
    const links = tarotistLinks();
    expect(links.length).toBe(ids.length);
    for (const id of ids) {
      const link = document.querySelector<HTMLAnchorElement>(`[data-testid="tarotist-link-${id}"]`);
      expect(link).not.toBeNull();
      expect(link!.getAttribute("href")).toBe(`/booking-change/${id}?tab=change`);
      // 다른 booking 의 id 가 새지 않았는지
      for (const other of ids) {
        if (other === id) continue;
        expect(link!.getAttribute("href")!.includes(other)).toBe(false);
      }
    }
  });

  it("5건: href 들이 모두 서로 unique 하고 각자 자기 id 만 포함", async () => {
    const ids = [
      "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
      "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
      "cccccccc-cccc-cccc-cccc-cccccccccccc",
      "dddddddd-dddd-dddd-dddd-dddddddddddd",
      "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee",
    ];
    await renderMyPage(ids.map((id, i) => makeBooking(id, { date: `2099-05-0${i + 1}` })));
    const hrefs = tarotistLinks().map((a) => a.getAttribute("href") ?? "");
    expect(hrefs.length).toBe(ids.length);
    // unique
    expect(new Set(hrefs).size).toBe(hrefs.length);
    // 각 href 는 정확히 하나의 (자기) id 를 포함
    for (const h of hrefs) {
      const found = ids.filter((id) => h.includes(id));
      expect(found.length).toBe(1);
      expect(h).toBe(`/booking-change/${found[0]}?tab=change`);
    }
  });
});
