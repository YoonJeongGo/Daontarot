import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, cleanup, act } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { makeAuthModule, makeSupabaseClient } from "@/test/route-harness";

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
  Toaster: () => null,
}));

const userId = "33333333-3333-3333-3333-333333333333";
const bookingId = "44444444-4444-4444-4444-444444444444";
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

/**
 * Mutable search store that simulates the browser URL changing on
 * back/forward navigation. The router mock subscribes to it via
 * useSyncExternalStore so components re-render when we "navigate".
 */
function makeSearchStore(initial: Record<string, unknown>) {
  let current = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set: (next: Record<string, unknown>) => {
      current = next;
      listeners.forEach((l) => l());
    },
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}

function activeTabName() {
  const tabs = screen.getAllByRole("tab");
  return tabs.find((t) => t.getAttribute("data-state") === "active")?.textContent?.trim() ?? null;
}

describe("booking-change tab follows browser back/forward", () => {
  beforeEach(() => {
    cleanup();
    vi.resetModules();
  });

  it("updates active tab when search.tab changes via history navigation", async () => {
    const store = makeSearchStore({ tab: "change" });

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
          route.useSearch = function useHarnessSearch() {
            return useSyncExternalStore(store.subscribe, store.get, store.get);
          };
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
        useSearch: () => useSyncExternalStore(store.subscribe, store.get, store.get),
        useParams: () => ({ bookingId }),
      };
    });

    const mod = await import("./booking-change.$bookingId");
    const Component = mod.Route.options.component as React.ComponentType;
    render(<Component />);

    await waitFor(() => {
      expect(screen.getByRole("tab", { name: /시간 변경/ })).toBeInTheDocument();
    });
    expect(activeTabName()).toMatch(/시간 변경/);

    // Simulate "forward" to ?tab=history
    await act(async () => {
      store.set({ tab: "history" });
    });
    await waitFor(() => expect(activeTabName()).toMatch(/변경 내역/));

    // Simulate "back" to ?tab=change
    await act(async () => {
      store.set({ tab: "change" });
    });
    await waitFor(() => expect(activeTabName()).toMatch(/시간 변경/));

    // Simulate "forward" again to a bogus value — should fall back to change.
    await act(async () => {
      store.set({ tab: "bogus" });
    });
    await waitFor(() => expect(activeTabName()).toMatch(/시간 변경/));

    // Extra cases: casing/whitespace variants must NOT activate history.
    const fallbackCases: unknown[] = [
      "History",
      "HISTORY",
      " history",
      "history ",
      " history ",
      "\thistory",
      "hi story",
      "",
      undefined,
      null,
      0,
      false,
      ["history"],
      { tab: "history" },
    ];
    for (const value of fallbackCases) {
      await act(async () => {
        store.set({ tab: value });
      });
      await waitFor(() =>
        expect(activeTabName(), `tab=${JSON.stringify(value)}`).toMatch(/시간 변경/),
      );
      const tabs = screen.getAllByRole("tab");
      const change = tabs.find((t) => /시간 변경/.test(t.textContent ?? ""))!;
      const history = tabs.find((t) => /변경 내역/.test(t.textContent ?? ""))!;
      expect(change.getAttribute("data-state")).toBe("active");
      expect(history.getAttribute("data-state")).toBe("inactive");
    }

    // And the only value that should activate history is the exact lowercase string.
    await act(async () => {
      store.set({ tab: "history" });
    });
    await waitFor(() => {
      const tabs = screen.getAllByRole("tab");
      const history = tabs.find((t) => /변경 내역/.test(t.textContent ?? ""))!;
      expect(history.getAttribute("data-state")).toBe("active");
    });
  });
});
