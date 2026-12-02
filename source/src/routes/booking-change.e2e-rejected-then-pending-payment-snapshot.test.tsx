import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * E2E: rejected → (재요청) → pending 폴링 전이 이후에도
 * 결제 정보 섹션의 DOM 스냅샷(태그 + 정규화된 텍스트)이 동일한 규칙으로
 * 유지되는지 검증한다.
 *
 * 동일 규칙의 정의:
 *  - 같은 결제 상태(paid_at 동일)이므로 결제 배지 라벨/구조가 동일해야 함
 *  - 결제 정보 섹션에 reschedule_status 관련 텍스트(반려/대기 등)가 섞이지 않음
 *  - 노드 트리 구조가 동일(정규화된 직렬화 결과가 일치)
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

const userId = "44444444-4444-4444-4444-444444444444";
const bookingId = "cdcdcdcd-cdcd-cdcd-cdcd-cdcdcdcdcdcd";
const tarotistId = "11111111-1111-1111-1111-111111111111";

type Booking = Record<string, unknown>;
type UpdateCall = { payload: Record<string, unknown> };

function baseRejected(): Booking {
  return {
    id: bookingId,
    user_id: userId,
    tarotist_id: tarotistId,
    booking_date: "2099-01-01",
    booking_time: "13:00:00",
    status: "confirmed",
    paid_at: "2026-05-02T00:00:00Z",
    pending_reschedule_date: null,
    pending_reschedule_time: null,
    reschedule_status: "rejected",
    tarotists: { name: "다온", title: "타로 마스터" },
  };
}

function makeClient(getBooking: () => Booking, updates: UpdateCall[]) {
  const availability = Array.from({ length: 7 }, (_, dow) => ({
    day_of_week: dow,
    start_time: "10:00:00",
    end_time: "12:00:00",
    slot_duration_min: 30,
  }));
  return {
    from(table: string) {
      let pendingUpdate: Record<string, unknown> | null = null;
      const builder: Record<string, unknown> = {};
      const chain = () => builder;
      Object.assign(builder, {
        select: chain,
        insert: chain,
        update: (payload: Record<string, unknown>) => {
          pendingUpdate = payload;
          return builder;
        },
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
        maybeSingle: async () => ({
          data: table === "bookings" ? getBooking() : null,
          error: null,
        }),
        single: async () => ({
          data: table === "bookings" ? getBooking() : null,
          error: null,
        }),
        then: (resolve: (v: { data: unknown; error: unknown }) => unknown) => {
          if (pendingUpdate && table === "bookings") {
            updates.push({ payload: pendingUpdate });
            return resolve({ data: null, error: null });
          }
          const data = table === "tarotist_availability" ? availability : [];
          return resolve({ data, error: null });
        },
      });
      return builder;
    },
    rpc: async () => ({ data: [], error: null }),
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

async function mount(getBooking: () => Booking, updates: UpdateCall[]) {
  vi.resetModules();
  const client = makeClient(getBooking, updates);

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (!url.includes("/api/public/available-slots")) {
        return new Response("not found", { status: 404 });
      }
      const slots = [];
      for (let m = 600; m + 30 <= 720; m += 30) {
        const t = `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(
          2,
          "0",
        )}`;
        slots.push({ time: t, available: true, past: false, booked: false });
      }
      return new Response(JSON.stringify({ slots }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }),
  );

  vi.doMock("@/lib/auth", () => makeAuthModule({ user: { id: userId, email: "u@example.com" } }));
  vi.doMock("@/integrations/supabase/client", () => ({ supabase: client }));
  vi.doMock("@tanstack/react-router", async () => {
    const mod = await makeRouterModule({ tab: "change" });
    return {
      ...mod,
      useNavigate: () => navigateSpy,
      useParams: () => ({ bookingId }),
    };
  });

  const mod = await import("./booking-change.$bookingId");
  const Component = mod.Route.options.component as React.ComponentType;
  render(<Component />);
  await waitFor(() => expect(document.querySelector("[data-approval-state]")).not.toBeNull());
}

const stateEl = () => document.querySelector("[data-approval-state]") as HTMLElement;
const actionBtn = () => document.querySelector("[data-approval-action]") as HTMLButtonElement;
const dayButtons = () =>
  Array.from(document.querySelectorAll<HTMLButtonElement>(".grid.grid-cols-7 > button"));
const slotButtons = () =>
  Array.from(
    document.querySelectorAll<HTMLButtonElement>(".grid.grid-cols-3.sm\\:grid-cols-5 > button"),
  );
const proceedButton = () =>
  Array.from(document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')).find(
    (b) => b.textContent?.includes("변경 진행"),
  ) as HTMLButtonElement | undefined;

const PAYMENT_LABELS = ["결제 완료", "상담 완료", "입금 확인 중", "입금 대기", "취소됨"];

const paymentSection = () =>
  Array.from(document.querySelectorAll<HTMLElement>('section[aria-live="polite"]')).find((s) =>
    Array.from(s.querySelectorAll("span")).some((sp) =>
      PAYMENT_LABELS.some((label) => sp.textContent?.trim() === label),
    ),
  );

/**
 * 결제 섹션의 DOM 을 태그명 + 정규화 텍스트로 직렬화한다.
 * 클래스/스타일/속성 등 휘발성 정보는 제거하여 "표시 규칙"만 비교한다.
 */
function snapshotPaymentSection(root: HTMLElement): string {
  const lines: string[] = [];
  const walk = (node: Node, depth: number) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const t = (node.textContent ?? "").replace(/\s+/g, " ").trim();
      if (t) lines.push(`${"  ".repeat(depth)}#text "${t}"`);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    lines.push(`${"  ".repeat(depth)}<${el.tagName.toLowerCase()}>`);
    el.childNodes.forEach((c) => walk(c, depth + 1));
  };
  walk(root, 0);
  return lines.join("\n");
}

describe("/booking-change/$bookingId — E2E: rejected→pending 결제 섹션 DOM 스냅샷 일관성", () => {
  beforeEach(() => {
    cleanup();
    navigateSpy.mockReset();
    toastSuccess.mockReset();
    toastError.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("rejected 와 pending 전이 후의 결제 섹션 스냅샷이 동일하다", async () => {
    let current: Booking = baseRejected();
    const updates: UpdateCall[] = [];
    await mount(() => current, updates);

    await waitFor(() => expect(stateEl().getAttribute("data-approval-state")).toBe("rejected"));

    const rejectedSec = paymentSection();
    expect(rejectedSec).toBeTruthy();
    const rejectedSnap = snapshotPaymentSection(rejectedSec!);
    expect(rejectedSnap).toContain('#text "결제 완료"');
    expect(rejectedSnap).not.toMatch(/반려/);

    // 새 시간 선택 → 재요청 → update(pending)
    await waitFor(() => expect(dayButtons().at(-1)).toBeEnabled());
    const days = dayButtons();
    await act(async () => {
      days[days.length - 1].click();
    });
    await waitFor(() => expect(slotButtons().length).toBeGreaterThan(0));
    await act(async () => {
      slotButtons()[0].click();
    });
    await act(async () => {
      actionBtn().click();
    });
    await waitFor(() => expect(document.querySelector('[role="alertdialog"]')).not.toBeNull());
    const agree = document.querySelector<HTMLButtonElement>('[role="checkbox"]');
    await act(async () => {
      agree!.click();
    });
    await act(async () => {
      proceedButton()!.click();
    });
    await waitFor(() => expect(updates.length).toBe(1));
    expect(updates[0].payload.reschedule_status).toBe("pending");

    // 서버 상태가 pending 으로 전이된 시점을 시뮬레이션 (재마운트)
    current = {
      ...baseRejected(),
      pending_reschedule_date: String(updates[0].payload.pending_reschedule_date),
      pending_reschedule_time: String(updates[0].payload.pending_reschedule_time),
      reschedule_status: "pending",
    };

    cleanup();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await mount(() => current, updates);
    await waitFor(() => expect(stateEl().getAttribute("data-approval-state")).toBe("pending"));

    const pendingSec = paymentSection();
    expect(pendingSec).toBeTruthy();
    const pendingSnap = snapshotPaymentSection(pendingSec!);

    // 결제 섹션 DOM 스냅샷은 rejected 상태와 동일해야 한다.
    expect(pendingSnap).toBe(rejectedSnap);

    // 폴링 사이클을 더 돌려도 동일성이 유지된다.
    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    const stableSec = paymentSection();
    expect(stableSec).toBeTruthy();
    expect(snapshotPaymentSection(stableSec!)).toBe(rejectedSnap);
  });
});
