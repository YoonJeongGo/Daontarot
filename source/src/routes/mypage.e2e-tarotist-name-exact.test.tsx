import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * E2E: 저장된 tarotists.name / tarotists.title 가 마이페이지 카드의
 * 상담사 표기 (`{name} ({title})`) 에 한 글자도 변형 없이 그대로 노출되는지 검증.
 *
 * 공백/특수문자/이모지 같은 엣지 케이스가 trimming, normalize, escape 등으로
 * 변형되지 않는다는 회귀 보장이다.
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

function makeBooking(id: string, name: string | null, title: string | null, date = "2099-04-01") {
  return {
    id,
    booking_date: date,
    booking_time: "10:00:00",
    status: "confirmed" as const,
    price: 50000,
    paid_at: "2026-05-01T00:00:00Z",
    pending_reschedule_date: null,
    pending_reschedule_time: null,
    reschedule_status: null,
    tarotists: name === null && title === null ? null : { name, title },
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
    return {
      ...mod,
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

function tarotistHeadings() {
  // 카드 내 상담사 표기는 .font-display.text-lg.font-semibold 클래스의 <p>
  return Array.from(
    document.querySelectorAll<HTMLParagraphElement>("p.font-display.text-lg.font-semibold"),
  );
}

describe("/mypage — 저장된 상담사 이름/타이틀이 카드에 글자 변형 없이 그대로 표기", () => {
  beforeEach(() => cleanup());
  afterEach(() => vi.resetModules());

  it("일반 한글: '{name} ({title})' 형식이 정확히 일치", async () => {
    const name = "다온";
    const title = "타로 마스터";
    await renderMyPage([makeBooking("11111111-1111-1111-1111-111111111111", name, title)]);
    const heads = tarotistHeadings();
    expect(heads.length).toBe(1);
    expect(heads[0].textContent).toBe(`${name} (${title})`);
  });

  it("공백·이모지·특수문자가 포함된 이름/타이틀도 트리밍·정규화 없이 그대로 표기", async () => {
    // 앞뒤 공백, 중간 다중 공백, 이모지, 따옴표, 괄호 등 — 모두 보존되어야 한다.
    const name = " 김 ✨다온 ";
    const title = 'Senior  Reader "Daon\'s" — (KR)';
    await renderMyPage([makeBooking("22222222-2222-2222-2222-222222222222", name, title)]);
    const heads = tarotistHeadings();
    expect(heads.length).toBe(1);
    // textContent 는 React 가 children 으로 넣은 문자열을 그대로 직렬화하므로
    // 좌우/내부 공백, 이모지, 특수문자가 1:1 로 일치해야 한다.
    expect(heads[0].textContent).toBe(`${name} (${title})`);
  });

  it("여러 건의 booking 이 있을 때 각 카드가 자기 booking 의 name/title 을 정확히 표시", async () => {
    const a = { id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", name: "다온", title: "타로 마스터" };
    const b = { id: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", name: "별이", title: "Tarot Reader" };
    await renderMyPage([
      makeBooking(a.id, a.name, a.title, "2099-04-02"),
      makeBooking(b.id, b.name, b.title, "2099-04-03"),
    ]);
    const heads = tarotistHeadings();
    expect(heads.length).toBe(2);
    const texts = heads.map((h) => h.textContent);
    expect(texts).toContain(`${a.name} (${a.title})`);
    expect(texts).toContain(`${b.name} (${b.title})`);
  });
});
