import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act, fireEvent } from "@testing-library/react";
import { useState } from "react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * "관리자 저장 버튼 클릭" 시점부터 /mypage 예약 카드가 새 정책 상태로
 * 반영될 때까지의 총 소요 시간을 측정하고 허용 기준(TOTAL_BUDGET_MS)
 * 이내인지 확인한다.
 *
 * 관리자 화면 전체를 부트스트랩하지 않고, admin.tsx 의 savePriorityPolicy
 * 와 동일한 흐름(app_settings upsert → 성공 시 정책 적용)을 수행하는
 * 작은 "관리자 저장" 드라이버를 렌더한다. mypage 컴포넌트와 동일한
 * supabase 클라이언트를 공유하므로, upsert 가 반영되면 이후 도착하는
 * 결제/취소 이벤트의 최종 승자가 새 정책 값으로 바뀐다.
 *
 * 측정 구간:
 *   저장 버튼 fireEvent.click → 카드가 새 정책 최종 상태로 렌더 완료.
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

const userId = "99999999-9999-9999-9999-999999999999";
const bookingId = "efefefef-efef-efef-efef-efefefefefef";

// 총 소요 시간 예산: 저장 클릭 → upsert → 이벤트 반영 → 카드 렌더.
const TOTAL_BUDGET_MS = 2000;

type Handler = (payload: unknown) => void;
type Policy = "cancel-wins" | "paid-wins";

let currentPolicy: Policy = "cancel-wins";

function makeClient(opts: {
  initialBookings: Array<Record<string, unknown>>;
  captureBookingsHandler: (h: Handler) => void;
}) {
  return {
    from(table: string) {
      const builder: Record<string, unknown> = {};
      const chain = () => builder;
      Object.assign(builder, {
        select: chain,
        insert: chain,
        update: chain,
        delete: chain,
        upsert: (row: { key?: string; value?: unknown }) => {
          // admin savePriorityPolicy 동작 시뮬레이션: 저장 성공 시
          // 서버 상태(currentPolicy)를 즉시 갱신한다.
          if (
            table === "app_settings" &&
            row?.key === "consultation_priority_policy" &&
            (row.value === "cancel-wins" || row.value === "paid-wins")
          ) {
            currentPolicy = row.value as Policy;
          }
          return Promise.resolve({ data: null, error: null });
        },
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
        maybeSingle: async () => {
          if (table === "app_settings") {
            return { data: { value: currentPolicy }, error: null };
          }
          return { data: null, error: null };
        },
        single: async () => ({ data: null, error: null }),
        then: (resolve: (v: { data: unknown; error: null }) => unknown) => {
          const data = table === "bookings" ? opts.initialBookings : [];
          return resolve({ data, error: null });
        },
      });
      return builder;
    },
    channel: () => {
      const ch: Record<string, unknown> = {};
      ch.on = (_evt: string, cfg: unknown, handler: Handler) => {
        const table = (cfg as { table?: string } | undefined)?.table;
        if (table === "bookings") opts.captureBookingsHandler(handler);
        return ch;
      };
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

function mockRouter() {
  vi.doMock("@tanstack/react-router", async () => {
    const mod = await makeRouterModule({});
    const Link = (props: Record<string, unknown> & { children?: React.ReactNode }) => {
      const {
        activeProps: _a,
        activeOptions: _o,
        preload: _p,
        to,
        search: _s,
        params: _pp,
        children,
        ...rest
      } = props as Record<string, unknown> & { children?: React.ReactNode };
      return (
        <a href={String(to ?? "#")} {...(rest as Record<string, unknown>)}>
          {children as React.ReactNode}
        </a>
      );
    };
    return { ...mod, Link, useNavigate: () => () => {}, useParams: () => ({}) };
  });
}

function baseBooking() {
  return {
    id: bookingId,
    booking_date: "2099-12-24",
    booking_time: "10:00:00",
    status: "pending_payment",
    price: 50000,
    paid_at: null,
    pending_reschedule_date: null,
    pending_reschedule_time: null,
    reschedule_status: null,
    refund_amount: null,
    refund_policy_applied: null,
    cancelled_at: null,
    tarotists: { name: "다온", title: "타로 마스터" },
  } as Record<string, unknown>;
}

const paidPatch = {
  status: "confirmed",
  paid_at: "2099-12-23T09:00:00Z",
};
const cancelPatch = {
  status: "cancelled",
  cancelled_at: "2099-12-23T09:00:05Z",
  refund_amount: 50000,
  refund_policy_applied: "full_refund",
};

describe("/mypage — 관리자 '저장' 클릭 → 카드 반영 총 소요 시간", () => {
  let handler: Handler | null = null;
  const initial = baseBooking();

  beforeEach(() => {
    cleanup();
    toastSuccess.mockReset();
    toastError.mockReset();
    handler = null;
    currentPolicy = "cancel-wins";
  });
  afterEach(() => {
    vi.resetModules();
  });

  /**
   * admin.tsx 의 savePriorityPolicy 와 동일한 흐름을 재현하는
   * 최소 관리자 저장 드라이버. 저장 성공 시 mypage 로 결제/취소
   * 인터리브 이벤트 + 새 정책 승자 이벤트를 순서대로 주입한다.
   */
  function AdminSaveDriver(props: {
    supabase: ReturnType<typeof makeClient>;
    nextPolicy: Policy;
    dispatchEventsAfterSave: () => void;
  }) {
    const [saving, setSaving] = useState(false);
    const onClick = async () => {
      setSaving(true);
      const { error } = await (
        props.supabase as unknown as {
          from: (t: string) => {
            upsert: (row: Record<string, unknown>, opts?: unknown) => Promise<{ error: unknown }>;
          };
        }
      )
        .from("app_settings")
        .upsert(
          { key: "consultation_priority_policy", value: props.nextPolicy },
          { onConflict: "key" },
        );
      setSaving(false);
      if (!error) {
        toastSuccess("상담 우선순위 설정이 저장되었습니다");
        // 서버가 새 정책으로 결제/취소 커밋 순서를 재정렬해 이벤트를
        // 흘려보내는 상황을 즉시 재현한다.
        props.dispatchEventsAfterSave();
      }
    };
    return (
      <button type="button" data-testid="admin-save-priority" onClick={onClick} disabled={saving}>
        저장
      </button>
    );
  }

  async function mountBoth(nextPolicy: Policy) {
    vi.resetModules();
    vi.doMock("@/lib/auth", () => makeAuthModule({ user: { id: userId, email: "u@example.com" } }));
    const client = makeClient({
      initialBookings: [initial],
      captureBookingsHandler: (h) => {
        handler = h;
      },
    });
    vi.doMock("@/integrations/supabase/client", () => ({ supabase: client }));
    mockRouter();

    const mypageMod = await import("./mypage");
    const MyPage = mypageMod.Route.options.component as React.ComponentType;

    function dispatchEventsAfterSave() {
      const interleaved = [paidPatch, cancelPatch, paidPatch];
      const winner = nextPolicy === "cancel-wins" ? cancelPatch : paidPatch;
      for (const p of [...interleaved, winner]) {
        handler!({
          eventType: "UPDATE",
          new: { ...initial, ...p },
          old: { id: bookingId },
        });
      }
    }

    const utils = render(
      <>
        <AdminSaveDriver
          supabase={client}
          nextPolicy={nextPolicy}
          dispatchEventsAfterSave={dispatchEventsAfterSave}
        />
        <MyPage />
      </>,
    );

    await waitFor(() => {
      expect(document.body.textContent ?? "").toContain("예정된 상담 (1)");
    });
    await waitFor(() => {
      expect(handler).toBeTruthy();
    });
    return utils;
  }

  async function measureSaveToConvergence(nextPolicy: Policy): Promise<number> {
    const utils = await mountBoth(nextPolicy);
    const btn = utils.getByTestId("admin-save-priority");
    const expectedCount = nextPolicy === "cancel-wins" ? "예정된 상담 (0)" : "예정된 상담 (1)";
    const forbiddenCount = nextPolicy === "cancel-wins" ? "예정된 상담 (1)" : "예정된 상담 (0)";

    const t0 = performance.now();
    await act(async () => {
      fireEvent.click(btn);
    });
    await waitFor(() => {
      const t = document.body.textContent ?? "";
      expect(t).toContain(expectedCount);
      expect(t).not.toContain(forbiddenCount);
    });
    return performance.now() - t0;
  }

  it("cancel-wins → paid-wins: 저장 클릭 후 카드 반영이 예산 이내", async () => {
    currentPolicy = "cancel-wins";
    const total = await measureSaveToConvergence("paid-wins");

    console.log(
      `[admin-save→mypage] paid-wins total=${total.toFixed(1)}ms, budget=${TOTAL_BUDGET_MS}ms`,
    );
    expect(total).toBeGreaterThanOrEqual(0);
    expect(total).toBeLessThan(TOTAL_BUDGET_MS);
    expect(toastSuccess).toHaveBeenCalledWith("상담 우선순위 설정이 저장되었습니다");
  });

  it("paid-wins → cancel-wins: 저장 클릭 후 카드 반영이 예산 이내", async () => {
    currentPolicy = "paid-wins";
    const total = await measureSaveToConvergence("cancel-wins");

    console.log(
      `[admin-save→mypage] cancel-wins total=${total.toFixed(1)}ms, budget=${TOTAL_BUDGET_MS}ms`,
    );
    expect(total).toBeGreaterThanOrEqual(0);
    expect(total).toBeLessThan(TOTAL_BUDGET_MS);
    expect(toastSuccess).toHaveBeenCalledWith("상담 우선순위 설정이 저장되었습니다");
  });
});
