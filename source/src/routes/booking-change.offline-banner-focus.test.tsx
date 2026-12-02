import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, cleanup, act } from "@testing-library/react";
import { makeAuthModule, makeSupabaseClient } from "@/test/route-harness";

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
  Toaster: () => null,
}));

const userId = "55555555-5555-5555-5555-555555555555";
const bookingId = "66666666-6666-6666-6666-666666666666";
const bookingFixture = {
  id: bookingId,
  user_id: userId,
  tarotist_id: "11111111-1111-1111-1111-111111111111",
  booking_date: "2026-05-10",
  booking_time: "13:00:00",
  status: "confirmed",
  paid_at: "2026-05-01T00:00:00Z",
  pending_reschedule_date: null,
  pending_reschedule_time: null,
  reschedule_status: null,
  tarotists: { name: "다온", title: "타로 마스터" },
};

// 컴포넌트 내부 ANIM_MS와 동기화. 변경 시 함께 업데이트.
const ANIM_MS = 250;

function setOnline(value: boolean) {
  Object.defineProperty(navigator, "onLine", {
    configurable: true,
    get: () => value,
  });
  window.dispatchEvent(new Event(value ? "online" : "offline"));
}

async function loadComponent() {
  vi.doMock("@/lib/auth", () => makeAuthModule({ user: { id: userId, email: "u@example.com" } }));
  vi.doMock("@/integrations/supabase/client", () => ({
    supabase: makeSupabaseClient({
      bookings: { single: bookingFixture },
      tarotist_availability: { list: [] },
    }),
  }));
  vi.doMock("@tanstack/react-router", async () => {
    const actual =
      await vi.importActual<typeof import("@tanstack/react-router")>("@tanstack/react-router");
    const createFileRoute = ((path: string) => {
      const inner = (
        actual.createFileRoute as unknown as (p: string) => (opts: unknown) => unknown
      )(path);
      return (opts: unknown) => {
        const route = inner(opts) as Record<string, unknown>;
        route.useSearch = () => ({ tab: "change" });
        route.useParams = () => ({ bookingId });
        return route;
      };
    }) as unknown as typeof actual.createFileRoute;
    return {
      ...actual,
      createFileRoute,
      Link: ({ children, ...props }: Record<string, unknown>) => {
        const {
          activeProps: _a,
          activeOptions: _o,
          preload: _p,
          ...rest
        } = props as Record<string, unknown>;
        return <a {...(rest as Record<string, unknown>)}>{children as React.ReactNode}</a>;
      },
      useNavigate: () => () => {},
      useRouter: () => ({ invalidate: () => {} }),
      useSearch: () => ({ tab: "change" }),
      useParams: () => ({ bookingId }),
    };
  });

  const mod = await import("./booking-change.$bookingId");
  return mod.Route.options.component as React.ComponentType;
}

/**
 * E2E 접근성 시나리오:
 * 오프라인 배너의 enter/exit 애니메이션 동안 포커스 이동 타이밍과
 * 빠른 토글 시 포커스 복원 누락이 없는지 검증한다.
 */
describe("offline banner — focus timing & restoration accessibility", () => {
  beforeEach(() => {
    cleanup();
    vi.resetModules();
    setOnline(true);
  });

  afterEach(() => {
    vi.useRealTimers();
    setOnline(true);
  });

  /**
   * 첫 렌더(예약 fetch · effect 정리)는 real timers로 안정화한 뒤,
   * 그 시점부터 fake timers로 전환해 ANIM_MS 타이밍을 정밀하게 검증한다.
   */
  async function renderAndStabilize() {
    const Component = await loadComponent();
    render(<Component />);
    // 탭이 보일 때까지 = booking 로드 + 메인 UI 렌더 완료.
    await waitFor(() => {
      expect(screen.getByRole("tab", { name: /시간 변경/ })).toBeInTheDocument();
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // 포커스 트리거로 사용할 안정적인 요소: '시간 변경' 탭 버튼.
    const trigger = screen.getByRole("tab", {
      name: /시간 변경/,
    }) as HTMLButtonElement;
    trigger.focus();
    return { trigger };
  }

  it("배너가 열리면 ANIM_MS 후에 닫기 버튼으로 포커스가 이동하고, 닫히면 원래 포커스로 복원된다", async () => {
    const { trigger } = await renderAndStabilize();
    expect(document.activeElement).toBe(trigger);

    // 오프라인으로 전환 → 배너가 마운트되어야 한다.
    await act(async () => {
      setOnline(false);
    });
    const closeBtn = await screen.findByRole("button", {
      name: /오프라인 알림 닫기/,
    });
    expect(closeBtn).toBeInTheDocument();

    // ANIM_MS 경과 후: 닫기 버튼으로 포커스 이동.
    await act(async () => {
      vi.advanceTimersByTime(ANIM_MS + 10);
    });
    await waitFor(() => expect(document.activeElement).toBe(closeBtn));

    // 닫기 클릭(수동 dismiss) → exit 애니메이션 시작.
    await act(async () => {
      closeBtn.click();
    });

    // 복원 타이머(ANIM_MS) 경과 후 원래 포커스로 복원.
    await act(async () => {
      vi.advanceTimersByTime(ANIM_MS + 10);
    });
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("ESC로 배너를 닫아도 원래 포커스로 복원된다", async () => {
    const { trigger } = await renderAndStabilize();

    await act(async () => {
      setOnline(false);
    });
    const closeBtn = await screen.findByRole("button", {
      name: /오프라인 알림 닫기/,
    });

    // enter 애니메이션 완료까지 시간 진행 → 닫기 버튼 포커스.
    await act(async () => {
      vi.advanceTimersByTime(ANIM_MS + 10);
    });
    await waitFor(() => expect(document.activeElement).toBe(closeBtn));

    // ESC 키 → dismiss.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });

    // 복원 타이머 경과.
    await act(async () => {
      vi.advanceTimersByTime(ANIM_MS + 10);
    });
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("열림 직후 곧바로 온라인 복구되어도(빠른 토글) 포커스가 원래 위치로 정확히 복원된다", async () => {
    const { trigger } = await renderAndStabilize();

    // 오프라인 → 즉시 온라인 (enter 타이머 내부에서 토글)
    await act(async () => {
      setOnline(false);
    });
    await act(async () => {
      vi.advanceTimersByTime(ANIM_MS / 2);
    });
    // 아직 enter 포커스 이동 전에 온라인 복구.
    await act(async () => {
      setOnline(true);
    });

    // 모든 타이머 진행.
    await act(async () => {
      vi.advanceTimersByTime(ANIM_MS * 3);
    });

    // 배너는 사라졌고 포커스는 trigger로 보존되어 있어야 한다.
    expect(screen.queryByRole("button", { name: /오프라인 알림 닫기/ })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("offline → online → offline 연속 토글 시에도 포커스 복원 대상이 닫기 버튼으로 오염되지 않는다", async () => {
    const { trigger } = await renderAndStabilize();

    // 1차 오프라인 → enter 완료 → 닫기 버튼 포커스.
    await act(async () => {
      setOnline(false);
    });
    await act(async () => {
      vi.advanceTimersByTime(ANIM_MS + 10);
    });
    const firstCloseBtn = await screen.findByRole("button", {
      name: /오프라인 알림 닫기/,
    });
    await waitFor(() => expect(document.activeElement).toBe(firstCloseBtn));

    // 온라인 복구 → exit 시작. 복원 타이머가 끝나기 전에 다시 오프라인.
    await act(async () => {
      setOnline(true);
    });
    await act(async () => {
      vi.advanceTimersByTime(ANIM_MS / 2);
    });
    await act(async () => {
      setOnline(false);
    });

    // enter 타이머 진행.
    await act(async () => {
      vi.advanceTimersByTime(ANIM_MS + 10);
    });
    const closeBtnAgain = await screen.findByRole("button", {
      name: /오프라인 알림 닫기/,
    });
    await waitFor(() => expect(document.activeElement).toBe(closeBtnAgain));

    // 최종 온라인 복구 → 끝까지 진행.
    await act(async () => {
      setOnline(true);
    });
    await act(async () => {
      vi.advanceTimersByTime(ANIM_MS * 3);
    });

    // 배너 사라지고, 복원 타깃은 닫기 버튼이 아닌 원래 trigger.
    expect(screen.queryByRole("button", { name: /오프라인 알림 닫기/ })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});
