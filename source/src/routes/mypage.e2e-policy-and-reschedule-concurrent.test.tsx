import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act, fireEvent } from "@testing-library/react";
import { useState } from "react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * 관리자에서 상담 우선순위 정책을 저장하는 순간과, 사용자의 상담시간
 * 변경(=bookings UPDATE 로 booking_date / booking_time 수정)이 사실상
 * 동시에 발생하는 상황을 재현한다.
 *
 * 두 이벤트가 어떤 순서로 interleave 되어도 최종적으로 /mypage 예약 카드는
 *  - 새 정책이 지시하는 최종 승자 상태(취소 우선 → 카드 사라짐 /
 *    결제 확정 우선 → 확정 카드 노출)
 *  - 그리고 변경된 새 예약 날짜/시간
 * 을 일관되게 표시해야 한다. 즉 "정책만 반영되고 시간은 옛 값" 이나
 * "시간은 새 값인데 상태는 옛 정책 승자" 처럼 뒤섞인 화면이 되면 실패다.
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

const userId = "cccccccc-cccc-cccc-cccc-cccccccccccc";
const bookingId = "dddddddd-dddd-dddd-dddd-dddddddddddd";

type Handler = (payload: unknown) => void;
type Policy = "cancel-wins" | "paid-wins";

let currentPolicy: Policy = "cancel-wins";

const originalDate = "2099-08-10";
const originalTime = "13:00:00";
const rescheduledDate = "2099-08-12";
const rescheduledTime = "15:30:00";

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
    booking_date: originalDate,
    booking_time: originalTime,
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
  paid_at: "2099-08-09T09:00:00Z",
};
const cancelPatch = {
  status: "cancelled",
  cancelled_at: "2099-08-09T09:00:05Z",
  refund_amount: 50000,
  refund_policy_applied: "full_refund",
};
const reschedulePatch = {
  booking_date: rescheduledDate,
  booking_time: rescheduledTime,
};

function formatDateForUi(d: string) {
  const dt = new Date(d);
  const day = ["일", "월", "화", "수", "목", "금", "토"][dt.getDay()];
  return `${dt.getMonth() + 1}월 ${dt.getDate()}일 (${day})`;
}

describe("/mypage — 정책 변경 + 상담시간 변경 동시 발생 일관성", () => {
  let handler: Handler | null = null;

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

  function AdminSaveDriver(props: {
    supabase: ReturnType<typeof makeClient>;
    nextPolicy: Policy;
    onAfterSave: () => void;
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
        props.onAfterSave();
      }
    };
    return (
      <button type="button" data-testid="admin-save-priority" onClick={onClick} disabled={saving}>
        저장
      </button>
    );
  }

  async function mountBoth(nextPolicy: Policy, interleave: "reschedule-first" | "winner-first") {
    const initial = baseBooking();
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

    function onAfterSave() {
      // 정책 저장 직후 서버가 흘려보내는 이벤트 스트림을 재현.
      // - 상담시간 변경(reschedule)
      // - 결제/취소 인터리브
      // - 새 정책 하에서의 최종 승자 커밋 (변경된 새 시간을 함께 유지)
      const winner = nextPolicy === "cancel-wins" ? cancelPatch : paidPatch;
      const finalRow = { ...initial, ...reschedulePatch, ...winner };

      const emit = (patch: Record<string, unknown>) =>
        handler!({
          eventType: "UPDATE",
          new: patch,
          old: { id: bookingId },
        });

      if (interleave === "reschedule-first") {
        emit({ ...initial, ...reschedulePatch });
        emit({ ...initial, ...reschedulePatch, ...paidPatch });
        emit({ ...initial, ...reschedulePatch, ...cancelPatch });
        emit(finalRow);
      } else {
        emit({ ...initial, ...paidPatch });
        emit({ ...initial, ...cancelPatch });
        emit({ ...initial, ...reschedulePatch });
        emit(finalRow);
      }
    }

    const utils = render(
      <>
        <AdminSaveDriver supabase={client} nextPolicy={nextPolicy} onAfterSave={onAfterSave} />
        <MyPage />
      </>,
    );

    // 초기 상태: 예정된 상담 1건 + 원래 날짜/시간
    await waitFor(() => {
      const t = document.body.textContent ?? "";
      expect(t).toContain("예정된 상담 (1)");
      expect(t).toContain(formatDateForUi(originalDate));
      expect(t).toContain(originalTime.slice(0, 5));
    });
    await waitFor(() => {
      expect(handler).toBeTruthy();
    });
    return utils;
  }

  async function runScenario(
    startPolicy: Policy,
    nextPolicy: Policy,
    interleave: "reschedule-first" | "winner-first",
  ) {
    currentPolicy = startPolicy;
    const utils = await mountBoth(nextPolicy, interleave);
    const btn = utils.getByTestId("admin-save-priority");

    await act(async () => {
      fireEvent.click(btn);
    });

    // 최종 카드 상태 검증
    await waitFor(() => {
      const t = document.body.textContent ?? "";
      if (nextPolicy === "cancel-wins") {
        // 취소 우선 → 예정된 상담에서 사라짐
        expect(t).toContain("예정된 상담 (0)");
      } else {
        // 결제 확정 우선 → 카드 유지 + 변경된 날짜/시간이 노출
        expect(t).toContain("예정된 상담 (1)");
        expect(t).toContain(formatDateForUi(rescheduledDate));
        expect(t).toContain(rescheduledTime.slice(0, 5));
        // 옛 날짜/시간은 화면에서 사라져야 한다
        expect(t).not.toContain(formatDateForUi(originalDate));
        expect(t).not.toContain(originalTime.slice(0, 5));
      }
    });

    expect(toastSuccess).toHaveBeenCalledWith("상담 우선순위 설정이 저장되었습니다");
  }

  it("cancel-wins → paid-wins, reschedule 이벤트가 먼저 도착해도 최종 카드가 새 시간/새 정책으로 수렴", async () => {
    await runScenario("cancel-wins", "paid-wins", "reschedule-first");
  });

  it("cancel-wins → paid-wins, winner 이벤트가 먼저 도착해도 최종 카드가 새 시간/새 정책으로 수렴", async () => {
    await runScenario("cancel-wins", "paid-wins", "winner-first");
  });

  it("paid-wins → cancel-wins, reschedule 과 동시에 발생해도 카드가 사라진다(취소 우선 수렴)", async () => {
    await runScenario("paid-wins", "cancel-wins", "reschedule-first");
  });

  it("paid-wins → cancel-wins, winner-first 순서에서도 카드가 사라진다(취소 우선 수렴)", async () => {
    await runScenario("paid-wins", "cancel-wins", "winner-first");
  });
});
