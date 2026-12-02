import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup, act, fireEvent, screen, within } from "@testing-library/react";
import { makeAuthModule, makeRouterModule } from "@/test/route-harness";

/**
 * E2E: 확정(변경 승인 요청) AlertDialog 의 취소 경로
 *
 *  A) '닫기' 로 모달을 닫으면 bookings.update 가 호출되지 않고
 *     data-approval-state 가 그대로 'idle' 로 유지된다.
 *  B) 동의 체크박스를 켰다가 다시 끄면 '변경 진행' 버튼이 비활성화되고
 *     update 가 호출되지 않는다. 모달을 닫아도 상태는 'idle'.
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

const userId = "33333333-3333-3333-3333-333333333333";
const bookingId = "cdcdcdcd-cdcd-cdcd-cdcd-cdcdcdcdcdcd";
const tarotistId = "11111111-1111-1111-1111-111111111111";

type UpdateCall = { payload: Record<string, unknown> };

function baseIdle() {
  return {
    id: bookingId,
    user_id: userId,
    tarotist_id: tarotistId,
    booking_date: "2099-01-01",
    booking_time: "13:00:00",
    status: "confirmed" as const,
    paid_at: "2026-05-02T00:00:00Z",
    pending_reschedule_date: null,
    pending_reschedule_time: null,
    reschedule_status: null,
    tarotists: { name: "다온", title: "타로 마스터" },
  };
}

function makeClient(updates: UpdateCall[]) {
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
          data: table === "bookings" ? baseIdle() : null,
          error: null,
        }),
        single: async () => ({
          data: table === "bookings" ? baseIdle() : null,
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
    rpc: vi.fn(async (_name: string, _args?: unknown) => ({ data: [], error: null })),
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

async function mount(options: { slotsStatus?: number } = {}) {
  vi.resetModules();
  navigateSpy.mockReset();
  toastSuccess.mockReset();
  toastError.mockReset();
  const updates: UpdateCall[] = [];
  const client = makeClient(updates);

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (!url.includes("/api/public/available-slots")) {
        return new Response("not found", { status: 404 });
      }
      if (options.slotsStatus) {
        return new Response("availability unavailable", { status: options.slotsStatus });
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
  return { updates, client };
}

const stateEl = () => document.querySelector("[data-approval-state]") as HTMLElement;
const actionBtn = () => document.querySelector("[data-approval-action]") as HTMLButtonElement;
const dayButtons = () =>
  Array.from(document.querySelectorAll<HTMLButtonElement>(".grid.grid-cols-7 > button"));
const slotButtons = () =>
  Array.from(
    document.querySelectorAll<HTMLButtonElement>(".grid.grid-cols-3.sm\\:grid-cols-5 > button"),
  );
const dialog = () => document.querySelector('[role="alertdialog"]');
const dialogButtons = () =>
  Array.from(document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button'));
const closeButton = () => dialogButtons().find((b) => b.textContent?.includes("닫기"));
const proceedButton = () => dialogButtons().find((b) => b.textContent?.includes("변경 진행"));
const checkbox = () =>
  document.querySelector<HTMLButtonElement>('[role="alertdialog"] [role="checkbox"]');

async function pickSlotAndOpenDialog() {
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
  await waitFor(() => expect(dialog()).not.toBeNull());
}

describe("/booking-change/$bookingId — E2E: 확정 모달 취소/체크 해제 경로", () => {
  beforeEach(() => cleanup());
  afterEach(() => vi.unstubAllGlobals());

  it("A) '닫기' 클릭 시 update 미호출 + 변경 승인 상태 idle 유지", async () => {
    const { updates } = await mount();
    expect(stateEl().getAttribute("data-approval-state")).toBe("idle");

    await pickSlotAndOpenDialog();
    const close = closeButton();
    expect(close).toBeDefined();

    await act(async () => {
      close!.click();
    });
    await waitFor(() => expect(dialog()).toBeNull());

    expect(updates).toHaveLength(0);
    expect(navigateSpy).not.toHaveBeenCalled();
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(stateEl().getAttribute("data-approval-state")).toBe("idle");
  });

  it("B) 동의 체크 → 해제 시 '변경 진행' 비활성화 + 클릭해도 update 미호출, 상태 idle 유지", async () => {
    const { updates } = await mount();
    await pickSlotAndOpenDialog();

    // 초기에는 동의 전이라 비활성화
    expect(proceedButton()!.disabled).toBe(true);

    // 체크 → 활성화
    await act(async () => {
      checkbox()!.click();
    });
    expect(proceedButton()!.disabled).toBe(false);

    // 다시 해제 → 비활성화
    await act(async () => {
      checkbox()!.click();
    });
    expect(proceedButton()!.disabled).toBe(true);

    // 비활성 버튼 클릭은 effect 가 일어나지 않아야 함
    await act(async () => {
      proceedButton()!.click();
    });
    expect(updates).toHaveLength(0);

    // '닫기' 로 종료 후에도 idle 유지
    await act(async () => {
      closeButton()!.click();
    });
    await waitFor(() => expect(dialog()).toBeNull());
    expect(updates).toHaveLength(0);
    expect(navigateSpy).not.toHaveBeenCalled();
    expect(stateEl().getAttribute("data-approval-state")).toBe("idle");
  });

  it("C) 변경 FAQ는 예약 목적의 새 탭으로 열리고 원래 예약 선택과 닫기 경로를 유지한다", async () => {
    const { updates, client } = await mount();
    await pickSlotAndOpenDialog();
    const summary = document.querySelector("[data-summary-after]")!.textContent;
    const originalDialog = dialog()!;
    const link = within(originalDialog as HTMLElement).getByRole("link", {
      name: "변경/취소 정책 자세히 보기",
    });
    expect(link).toHaveAttribute("href", "/help?purpose=booking");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(link.getAttribute("href")).not.toContain(bookingId);
    // jsdom does not create a real browser tab. Inspect the actual anchor
    // contract and prevent only its browser default navigation in this test.
    link.addEventListener("click", (event) => event.preventDefault(), { once: true });
    fireEvent.click(link);
    expect(dialog()).toBe(originalDialog);
    expect(document.querySelector("[data-summary-after]")!.textContent).toBe(summary);
    expect(navigateSpy).not.toHaveBeenCalled();
    await act(async () => closeButton()!.click());
    await waitFor(() => expect(dialog()).toBeNull());
    expect(document.querySelector("[data-summary-after]")!.textContent).toBe(summary);
    expect(updates).toHaveLength(0);
    expect(client.rpc.mock.calls.some((call) => call[0] === "cancel_booking")).toBe(false);
  });

  it("D) 취소 확인의 FAQ 열람·닫기는 예약 취소나 선택 초기화를 실행하지 않는다", async () => {
    const { updates, client } = await mount();
    await pickSlotAndOpenDialog();
    await act(async () => closeButton()!.click());
    await waitFor(() => expect(dialog()).toBeNull());
    const summary = document.querySelector("[data-summary-after]")!.textContent;
    fireEvent.click(
      document.querySelector<HTMLButtonElement>('[data-action="open-cancel-booking"]')!,
    );
    const modal = await screen.findByRole("alertdialog");
    expect(within(modal).getByRole("heading", { name: "예약 취소 확인" })).toBeInTheDocument();
    const link = within(modal).getByRole("link", { name: "변경/취소 정책 자세히 보기" });
    expect(link).toHaveAttribute("href", "/help?purpose=booking");
    expect(link).toHaveAttribute("target", "_blank");
    link.addEventListener("click", (event) => event.preventDefault(), { once: true });
    fireEvent.click(link);
    fireEvent.click(within(modal).getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(document.querySelector("[data-summary-after]")!.textContent).toBe(summary);
    expect(updates).toHaveLength(0);
    expect(client.rpc.mock.calls.some((call) => call[0] === "cancel_booking")).toBe(false);
    expect(navigateSpy).not.toHaveBeenCalled();
  });

  it("E) 슬롯 오류 안내는 내부 예약 FAQ·전체 FAQ·실제 문의 화면과 기존 카카오 경로를 제공한다", async () => {
    const { updates } = await mount({ slotsStatus: 401 });
    await waitFor(() => expect(dayButtons().at(-1)).toBeEnabled());
    fireEvent.click(dayButtons().at(-1)!);
    const faq = await screen.findByRole("link", { name: "예약·결제 FAQ" });
    expect(faq).toHaveAttribute("href", "/help?purpose=booking");
    expect(screen.getByRole("link", { name: "전체 FAQ 보기" })).toHaveAttribute("href", "/help");
    expect(screen.getByRole("link", { name: "변경/취소 정책 자세히 보기" })).toHaveAttribute(
      "href",
      "/help?purpose=booking",
    );
    const contact = screen.getByRole("link", { name: "문의하기" });
    expect(contact).toHaveAttribute("href", "/support");
    expect(contact).toHaveAttribute("target", "_blank");
    expect(screen.getByRole("link", { name: "카카오톡 상담" })).toHaveAttribute(
      "href",
      "http://pf.kakao.com/_daontarot/chat",
    );
    expect(document.querySelector('a[href^="https://daon-tarot.com/faq"]')).toBeNull();
    expect(document.querySelector('a[href^="mailto:support@example.org"]')).toBeNull();
    expect(updates).toHaveLength(0);
    expect(navigateSpy).not.toHaveBeenCalled();
  });
});
