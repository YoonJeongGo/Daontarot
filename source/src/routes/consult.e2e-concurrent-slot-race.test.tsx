import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * E2E: 동일 슬롯을 동시에 예약하려는 경쟁 조건(race condition) 시뮬레이션.
 *
 * 서버측 활성 예약 시간 겹침 제약이 있는 상황을
 * 클라이언트 mock 차원에서 재현한다. 두 개의 서로 다른 세션이 정확히 같은
 * 슬롯에 대해 `bookings.insert()` 를 동시에 시도하면:
 *   - 정확히 하나만 성공하여 예약 레코드가 1건 영속화된다.
 *   - 나머지 하나는 Postgres exclusion_violation(코드 23P01)을 받아 실패한다.
 * 실제 PostgreSQL 동시성 검사가 아닌, UI의 두 결과를 검증하는 모의 검사다.
 *
 * 두 시나리오를 각각 검증:
 *   1) UI 세션이 먼저 도달(승리): 성공 토스트 + /checkout 이동.
 *   2) 경쟁 세션이 먼저 도달(패배): 실패 토스트 + /checkout 이동 없음.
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

const userId = "33333333-3333-4333-8333-333333333333";
const tarotist = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "daon",
  name: "다온",
  title: "타로 마스터",
  specialty: "연애",
  years: 10,
  rating: 4.9,
  reviews_count: 120,
  price_30min: 50000,
};

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

type ServerState = {
  bookings: Array<
    Record<string, unknown> & {
      id: string;
      tarotist_id: string;
      booking_date: string;
      booking_time: string;
    }
  >;
  attempted: number;
  nextId: number;
};

/**
 * 현재 서버의 겹침 제약 거부(23P01)를 모의한다. 실제 DB 동시성 증거는 아니다.
 * `insert().select(...).single()` 만 gated + shared state 로 처리하고,
 * 나머지 select 는 픽스처를 그대로 돌려준다.
 */
function makeClient(
  availability: Array<{
    day_of_week: number;
    start_time: string;
    end_time: string;
    slot_duration_min: number;
  }>,
  state: ServerState,
  gate: { promise: Promise<void> } | null,
) {
  const commit = (payload: Record<string, unknown>) => {
    state.attempted += 1;
    const conflict = state.bookings.find(
      (b) =>
        b.tarotist_id === payload.tarotist_id &&
        b.booking_date === payload.booking_date &&
        b.booking_time === payload.booking_time,
    );
    if (conflict) {
      return {
        data: null,
        error: {
          code: "23P01",
          message:
            'conflicting key value violates exclusion constraint "bookings_no_overlapping_active_interval"',
        },
      };
    }
    const id = typeof payload.id === "string" ? payload.id : crypto.randomUUID();
    state.nextId++;
    const stored = {
      id,
      user_id: payload.user_id,
      tarotist_id: payload.tarotist_id as string,
      booking_date: payload.booking_date as string,
      booking_time: payload.booking_time as string,
      duration_min: payload.duration_min,
      party_size: payload.party_size ?? 1,
      price: tarotist.price_30min * Number(payload.party_size ?? 1),
      memo: payload.memo ?? null,
      contact_phone: payload.contact_phone ?? null,
      status: "pending_payment",
      payment_status: "unpaid",
      payment_environment: "live",
    };
    state.bookings.push(stored);
    return { data: stored, error: null };
  };

  return {
    from(table: string) {
      let pendingInsert: Record<string, unknown> | null = null;
      const filters: Record<string, unknown> = {};
      const builder: Record<string, unknown> = {};
      const chain = () => builder;
      Object.assign(builder, {
        select: chain,
        insert: (payload: Record<string, unknown>) => {
          pendingInsert = payload;
          return builder;
        },
        update: chain,
        delete: chain,
        upsert: chain,
        eq: (key: string, value: unknown) => {
          filters[key] = value;
          return builder;
        },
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
        like: chain,
        ilike: chain,
        maybeSingle: async () => {
          if (table === "bookings")
            return {
              data:
                state.bookings.find((row) =>
                  Object.entries(filters).every(([key, value]) => row[key] === value),
                ) ?? null,
              error: null,
            };
          if (table === "app_settings") {
            return {
              data: {
                value: ["pending_payment", "confirmed"],
                updated_at: "2099-01-01T00:00:00Z",
              },
              error: null,
            };
          }
          return { data: null, error: null };
        },
        single: async () => {
          if (pendingInsert && table === "bookings") {
            const payload = pendingInsert;
            if (gate) await gate.promise;
            return commit(payload);
          }
          return { data: null, error: null };
        },
        then: (resolve: (v: { data: unknown; error: unknown }) => unknown) => {
          if (table === "tarotists") {
            return resolve({ data: [tarotist], error: null });
          }
          if (table === "tarotist_availability") {
            return resolve({ data: availability, error: null });
          }
          return resolve({ data: [], error: null });
        },
      });
      return builder;
    },
    rpc: async (fn: string) => {
      if (fn === "get_booked_slots") return { data: [], error: null };
      return { data: [], error: null };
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
      onAuthStateChange: () => ({
        data: { subscription: { unsubscribe: () => {} } },
      }),
    },
  };
}

const navigateSpy = vi.fn();

async function setup(gate: { promise: Promise<void> } | null) {
  vi.resetModules();
  navigateSpy.mockReset();
  toastSuccess.mockReset();
  toastError.mockReset();

  const availability = Array.from({ length: 7 }, (_, dow) => ({
    day_of_week: dow,
    start_time: "10:00:00",
    end_time: "17:00:00",
    slot_duration_min: 30,
  }));
  const state: ServerState = { bookings: [], attempted: 0, nextId: 0 };
  const client = makeClient(availability, state, gate);

  vi.doMock("@/lib/auth", () => makeAuthModule({ user: { id: userId, email: "u@example.com" } }));
  vi.doMock("@/integrations/supabase/client", () => ({ supabase: client }));
  vi.doMock("@tanstack/react-router", async () => {
    const mod = await makeRouterModule({});
    return { ...mod, useNavigate: () => navigateSpy };
  });

  const mod = await import("./consult");
  render(<mod.ConsultPage />);
  return { state, client };
}

async function navigateToSubmit() {
  const card = await screen.findByRole("button", { name: /다온/ });
  fireEvent.click(card);
  const grid = await screen.findByTestId("consult-date-grid");
  const dateButtons = grid.querySelectorAll<HTMLButtonElement>("button");
  // 첫 번째 활성 날짜 버튼을 선택. 오늘은 이미 지난 시간이 많을 수 있어
  // 두 번째(=내일) 를 사용한다.
  fireEvent.click(dateButtons[1]);
  const slot = await screen.findByTestId("slot-13:00");
  fireEvent.click(slot);
  return screen.findByRole("button", { name: /예약 접수하기/ });
}

describe("/consult — E2E: 동일 슬롯 동시 예약 경쟁 조건", () => {
  beforeEach(() => cleanup());
  afterEach(() => vi.unstubAllGlobals());

  it(
    "UI 세션이 먼저 도달하면 성공하고, 동시 도착한 경쟁 세션은 겹침 제약으로 실패한다",
    { timeout: 15000 },
    async () => {
      const gate = deferred<void>();
      const { state, client } = await setup(gate);

      const submit = await navigateToSubmit();
      fireEvent.click(submit);

      // UI 의 insert 가 gate 로 in-flight 대기 중.
      await waitFor(() => expect(state.attempted).toBe(0));

      // 동일 슬롯을 노리는 경쟁 세션의 직접 insert (다른 브라우저/탭 시뮬레이션).
      const competitorPayload = {
        user_id: "44444444-4444-4444-8444-444444444444",
        tarotist_id: tarotist.id,
        booking_date: state.bookings[0]?.booking_date ?? undefined, // will read from UI selection below
      };
      // UI가 선택한 (tarotist, date, time) 을 그대로 사용해야 하므로
      // client 를 통해 동일 payload 를 직접 발사한다.
      const competitor = (
        client as unknown as {
          from: (t: string) => {
            insert: (p: Record<string, unknown>) => {
              select: (s: string) => { single: () => Promise<unknown> };
            };
          };
        }
      )
        .from("bookings")
        .insert({
          ...competitorPayload,
          // UI 는 내일 13:00 을 선택했다. jsdom 의 today 기준 내일 날짜 계산.
          booking_date: (() => {
            const d = new Date();
            d.setDate(d.getDate() + 1);
            const y = d.getFullYear();
            const m = String(d.getMonth() + 1).padStart(2, "0");
            const day = String(d.getDate()).padStart(2, "0");
            return `${y}-${m}-${day}`;
          })(),
          booking_time: "13:00",
          duration_min: 30,
          price: tarotist.price_30min,
          status: "pending_payment",
          payment_method: "bank_transfer",
        })
        .select("id")
        .single();

      // 두 in-flight 요청을 동시에 해제 — JS 는 큐 순서대로 처리하므로
      // 먼저 등록된 UI 콜백이 먼저 커밋되고, 경쟁 세션은 겹침 위반을 본다.
      gate.resolve();
      const competitorResult = (await competitor) as {
        data: { id: string } | null;
        error: { code?: string } | null;
      };

      await waitFor(() => expect(toastSuccess).toHaveBeenCalled());

      // 최종 상태: attempt 2회 / 영속화 1건.
      expect(state.attempted).toBe(2);
      expect(state.bookings.length).toBe(1);

      // UI 세션 성공 확인.
      expect(toastError).not.toHaveBeenCalled();
      expect(navigateSpy.mock.calls.filter(([value]) => value.to === "/checkout")).toHaveLength(1);
      expect(navigateSpy).toHaveBeenCalledWith(expect.objectContaining({ to: "/checkout" }));

      // 경쟁 세션은 현재 PostgreSQL 겹침 제약의 모의 거부를 받았다.
      expect(competitorResult.data).toBeNull();
      expect(competitorResult.error?.code).toBe("23P01");
    },
  );

  it(
    "경쟁 세션이 먼저 슬롯을 확보하면 UI 세션은 실패 토스트를 띄우고 /checkout 으로 이동하지 않는다",
    { timeout: 15000 },
    async () => {
      // gate 없음 — 즉시 커밋되도록 한다.
      const { state, client } = await setup(null);

      // 사용자가 선택할 (내일 13:00) 슬롯을 경쟁 세션이 먼저 점유.
      const tomorrow = (() => {
        const d = new Date();
        d.setDate(d.getDate() + 1);
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, "0");
        const day = String(d.getDate()).padStart(2, "0");
        return `${y}-${m}-${day}`;
      })();
      const first = await (
        client as unknown as {
          from: (t: string) => {
            insert: (p: Record<string, unknown>) => {
              select: (s: string) => {
                single: () => Promise<{
                  data: { id: string } | null;
                  error: unknown;
                }>;
              };
            };
          };
        }
      )
        .from("bookings")
        .insert({
          user_id: "44444444-4444-4444-8444-444444444444",
          tarotist_id: tarotist.id,
          booking_date: tomorrow,
          booking_time: "13:00",
          duration_min: 30,
          price: tarotist.price_30min,
          status: "pending_payment",
          payment_method: "bank_transfer",
        })
        .select("id")
        .single();
      expect(first.error).toBeNull();
      expect(state.bookings.length).toBe(1);

      // UI 사용자가 뒤늦게 같은 슬롯을 제출.
      const submit = await navigateToSubmit();
      await act(async () => {
        fireEvent.click(submit);
      });

      await waitFor(() => expect(toastError).toHaveBeenCalled());
      expect(toastSuccess).not.toHaveBeenCalled();
      // /checkout 이동은 발생하지 않는다.
      expect(
        navigateSpy.mock.calls.some(
          ([arg]) =>
            typeof arg === "object" && arg !== null && (arg as { to?: string }).to === "/checkout",
        ),
      ).toBe(false);

      // 서버 상태: 시도는 2번(선점 1 + UI 1), 영속화는 여전히 1건.
      expect(state.attempted).toBe(2);
      expect(state.bookings.length).toBe(1);
    },
  );
});
