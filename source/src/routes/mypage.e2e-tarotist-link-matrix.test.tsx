import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * E2E matrix: paid_at 상태(없음 / 입금 확인 중 / 완료)에 따른
 * 상담사 링크 vs plain text 전환을 한 번에 검증.
 *
 *  paid_at = null              → <Link> (tarotist-link-*)
 *  paid_at != null, pending    → <p>    (tarotist-text-*) (입금 확인 중)
 *  paid_at != null, confirmed  → <p>    (tarotist-text-*) (완료)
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

type Status = "pending_payment" | "confirmed";
function makeBooking(
  id: string,
  opts: { paid_at?: string | null; status?: Status; date?: string } = {},
) {
  return {
    id,
    booking_date: opts.date ?? "2099-04-01",
    booking_time: "10:00:00",
    status: opts.status ?? "pending_payment",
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

const linkOf = (id: string) =>
  document.querySelector<HTMLAnchorElement>(`[data-testid="tarotist-link-${id}"]`);
const textOf = (id: string) =>
  document.querySelector<HTMLElement>(`[data-testid="tarotist-text-${id}"]`);

describe("/mypage — paid_at 매트릭스: 링크 vs plain text", () => {
  beforeEach(() => cleanup());
  afterEach(() => vi.resetModules());

  it("paid_at = null (미입금) → 링크 노출", async () => {
    const id = "11111111-1111-1111-1111-111111111111";
    await renderMyPage([makeBooking(id, { paid_at: null, status: "pending_payment" })]);
    const link = linkOf(id);
    expect(link).not.toBeNull();
    expect(link!.getAttribute("href")).toBe(`/booking-change/${id}?tab=change`);
    expect(textOf(id)).toBeNull();
  });

  it("paid_at != null & pending_payment (입금 확인 중) → 링크 없음, 텍스트만", async () => {
    const id = "22222222-2222-2222-2222-222222222222";
    await renderMyPage([
      makeBooking(id, {
        paid_at: "2026-05-01T00:00:00Z",
        status: "pending_payment",
      }),
    ]);
    expect(linkOf(id)).toBeNull();
    const t = textOf(id);
    expect(t).not.toBeNull();
    expect(t!.closest("a")).toBeNull();
    expect(t!.textContent).toContain("다온");
    expect(t!.textContent).toContain("타로 마스터");
  });

  it("paid_at != null & confirmed (완료) → 링크 없음, 텍스트만", async () => {
    const id = "33333333-3333-3333-3333-333333333333";
    await renderMyPage([
      makeBooking(id, {
        paid_at: "2026-05-02T00:00:00Z",
        status: "confirmed",
      }),
    ]);
    expect(linkOf(id)).toBeNull();
    const t = textOf(id);
    expect(t).not.toBeNull();
    expect(t!.closest("a")).toBeNull();
  });

  it("3가지 상태 동시 노출 매트릭스 검증", async () => {
    const unpaidId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
    const pendingId = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
    const confirmedId = "cccccccc-cccc-cccc-cccc-cccccccccccc";
    await renderMyPage([
      makeBooking(unpaidId, {
        paid_at: null,
        status: "pending_payment",
        date: "2099-04-02",
      }),
      makeBooking(pendingId, {
        paid_at: "2026-05-01T00:00:00Z",
        status: "pending_payment",
        date: "2099-04-03",
      }),
      makeBooking(confirmedId, {
        paid_at: "2026-05-02T00:00:00Z",
        status: "confirmed",
        date: "2099-04-04",
      }),
    ]);

    expect(linkOf(unpaidId)).not.toBeNull();
    expect(linkOf(unpaidId)!.getAttribute("href")).toBe(`/booking-change/${unpaidId}?tab=change`);
    expect(textOf(unpaidId)).toBeNull();

    expect(linkOf(pendingId)).toBeNull();
    expect(textOf(pendingId)).not.toBeNull();
    expect(textOf(pendingId)!.closest("a")).toBeNull();

    expect(linkOf(confirmedId)).toBeNull();
    expect(textOf(confirmedId)).not.toBeNull();
    expect(textOf(confirmedId)!.closest("a")).toBeNull();

    const allLinks = document.querySelectorAll('a[data-testid^="tarotist-link-"]');
    expect(allLinks.length).toBe(1);
    expect(allLinks[0].getAttribute("data-testid")).toBe(`tarotist-link-${unpaidId}`);
  });
});
