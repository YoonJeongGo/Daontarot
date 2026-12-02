import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, fireEvent, act } from "@testing-library/react";
import {
  installRouteHarness,
  makeAuthModule,
  makeRouterModule,
  makeSupabaseClient,
} from "@/test/route-harness";

// Default module-level mocks — each test overrides via installRouteHarness().
vi.mock("@/lib/auth", () => makeAuthModule({ user: null }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: makeSupabaseClient(),
}));
vi.mock("@tanstack/react-router", () => makeRouterModule());

// These route tests exercise authorization, filters and URL pagination. Shared
// navigation/notifications and the unopened date picker have separate tests;
// importing them here adds unrelated async work to each fresh route harness.
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/components/ui/calendar", () => ({ Calendar: () => null }));

/**
 * Admin-aware Supabase mock: returns `{ role: "admin" }` for a
 * `user_roles.select(...).eq("user_id", u).eq("role","admin").maybeSingle()`
 * chain so the route's admin gate passes. Everything else resolves empty.
 */
function makeAdminSupabase(userId: string) {
  const builder = (table: string) => {
    const filters: Record<string, unknown> = {};
    const b: Record<string, unknown> = {};
    const chain = () => b;
    Object.assign(b, {
      select: chain,
      filter: chain,
      insert: chain,
      update: chain,
      delete: chain,
      upsert: chain,
      order: chain,
      limit: chain,
      ilike: chain,
      gte: chain,
      lte: chain,
      in: chain,
      is: chain,
      eq: (col: string, val: unknown) => {
        filters[col] = val;
        return b;
      },
      maybeSingle: async () => {
        if (
          table === "user_roles" &&
          filters["user_id"] === userId &&
          filters["role"] === "admin"
        ) {
          return { data: { role: "admin" }, error: null };
        }
        return { data: null, error: null };
      },
      single: async () => ({ data: null, error: null }),
      then: (r: (v: { data: unknown; error: null }) => unknown) => r({ data: [], error: null }),
    });
    return b;
  };
  return {
    from: builder,
    rpc: async () => ({ data: [], error: null }),
    channel: () => {
      const c: Record<string, unknown> = {
        on: () => c,
        subscribe: () => c,
        unsubscribe: () => ({}),
      };
      return c;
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

type NavigateCall = {
  to?: string;
  search?: unknown;
  replace?: boolean;
  [k: string]: unknown;
};

/**
 * Router harness that captures every `useNavigate()` call and exposes a
 * mutable search object shared with `Route.useSearch()`. Uses the shared
 * makeRouterModule as a base to keep Link/router semantics intact.
 */
async function makeNavigatingRouter(initialSearch: Record<string, unknown>) {
  const searchRef = { current: { ...initialSearch } };
  const calls: NavigateCall[] = [];
  const base = await makeRouterModule(searchRef.current);
  return {
    module: {
      ...base,
      useNavigate: () => (opts: NavigateCall) => {
        calls.push(opts);
      },
      useSearch: () => searchRef.current,
    },
    calls,
    searchRef,
  };
}

beforeEach(() => {
  vi.resetModules();
});

describe("admin routes — filter change resets pagination", () => {
  it("/admin/booking-cancel-events debounces filter changes and replaces URL with page=1", async () => {
    const { module: routerModule, calls } = await makeNavigatingRouter({
      sortColumn: "occurred_at",
      sortDirection: "desc",
      page: 2,
    });

    vi.doMock("@/lib/auth", () => makeAuthModule({ user: { id: "admin-1", email: "a@x.com" } }));
    vi.doMock("@/integrations/supabase/client", () => ({
      supabase: makeAdminSupabase("admin-1"),
    }));
    vi.doMock("@tanstack/react-router", () => routerModule);

    const mod = await import("./admin.booking-cancel-events");
    const Component = (
      mod.Route as unknown as {
        options: { component: React.FC };
      }
    ).options.component;
    vi.useFakeTimers();
    const { container } = render(<Component />);

    // Wait for the admin gate + initial load to render the page heading.
    await act(async () => {});
    expect(container.querySelector("h1")?.textContent).toContain("예약 취소 이벤트");

    // Snapshot navigate calls made during mount (initial load/setSort etc.),
    // then assert new debounce-driven calls appear AFTER filter change.
    const before = calls.length;

    // Change the bookingId filter — a plain <Input>. The debounce hook
    // watches [dateFrom, dateTo, bookingId, idemKey, eventType].
    const bookingIdInput = container.querySelector(
      'input[placeholder="booking_id 정확히 일치"]',
    ) as HTMLInputElement;
    expect(bookingIdInput).toBeTruthy();
    fireEvent.change(bookingIdInput, { target: { value: "abc" } });

    // Exact clock boundaries avoid relying on wall-clock scheduling under load.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(299);
    });
    expect(calls.length).toBe(before);

    // After the debounce window, exactly one page-reset navigate lands.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });

    const resetCalls = calls.slice(before);
    expect(resetCalls).toHaveLength(1);
    const call = resetCalls[resetCalls.length - 1];
    expect(call.replace).toBe(true);
    expect(call.to).toBe("/admin/booking-cancel-events");
    // search is a function that must set page: 1 preserving other params.
    const nextSearch = (call.search as (p: Record<string, unknown>) => Record<string, unknown>)({
      sortColumn: "occurred_at",
      sortDirection: "desc",
      page: 2,
    });
    expect(nextSearch.page).toBe(1);
    expect(nextSearch.sortColumn).toBe("occurred_at");
    expect(nextSearch.sortDirection).toBe("desc");
  }, 10000);

  it("/admin/kakao-errors debounces code filter changes and replaces URL removing page", async () => {
    const { module: routerModule, calls } = await makeNavigatingRouter({
      page: 3,
    });

    vi.doMock("@/lib/auth", () => makeAuthModule({ user: { id: "admin-2", email: "b@x.com" } }));
    vi.doMock("@/integrations/supabase/client", () => ({
      supabase: makeAdminSupabase("admin-2"),
    }));
    vi.doMock("@tanstack/react-router", () => routerModule);

    const mod = await import("./admin.kakao-errors");
    const Component = (
      mod.Route as unknown as {
        options: { component: React.FC };
      }
    ).options.component;
    vi.useFakeTimers();
    const { container } = render(<Component />);

    await act(async () => {});
    expect(container.querySelector("h1")?.textContent).toContain("카카오 로그인 오류 로그");
    expect(container.textContent).toContain("총 0건의 오류 기록");

    const before = calls.length;

    // Change the code filter <Input>.
    const codeInput = container.querySelector(
      'input[placeholder="에러 코드 검색"]',
    ) as HTMLInputElement;
    expect(codeInput).toBeTruthy();
    fireEvent.change(codeInput, { target: { value: "KOE001" } });

    // Prior to debounce, no new navigate call yet.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(299);
    });
    expect(calls.length).toBe(before);

    // After the debounce window, page-reset navigate fires.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });

    const resetCalls = calls.slice(before);
    expect(resetCalls).toHaveLength(1);
    const call = resetCalls[resetCalls.length - 1];
    expect(call.replace).toBe(true);
    expect(call.to).toBe("/admin/kakao-errors");
    // For kakao-errors, setPage(1) deletes the `page` key entirely.
    const nextSearch = (call.search as (p: Record<string, unknown>) => Record<string, unknown>)({
      page: 3,
      sortBy: "created_at_desc",
    });
    expect(nextSearch.page).toBeUndefined();
    expect(nextSearch.sortBy).toBe("created_at_desc");
  }, 10000);

  it("does not reset when the current page is already 1 (guard clause)", async () => {
    const { module: routerModule, calls } = await makeNavigatingRouter({
      sortColumn: "occurred_at",
      sortDirection: "desc",
      page: 1,
    });

    vi.doMock("@/lib/auth", () => makeAuthModule({ user: { id: "admin-3", email: "c@x.com" } }));
    vi.doMock("@/integrations/supabase/client", () => ({
      supabase: makeAdminSupabase("admin-3"),
    }));
    vi.doMock("@tanstack/react-router", () => routerModule);

    const mod = await import("./admin.booking-cancel-events");
    const Component = (
      mod.Route as unknown as {
        options: { component: React.FC };
      }
    ).options.component;
    vi.useFakeTimers();
    const { container } = render(<Component />);

    await act(async () => {});
    expect(container.querySelector("h1")?.textContent).toContain("예약 취소 이벤트");

    const before = calls.length;
    const bookingIdInput = container.querySelector(
      'input[placeholder="booking_id 정확히 일치"]',
    ) as HTMLInputElement;
    fireEvent.change(bookingIdInput, { target: { value: "abc" } });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    // No page-reset navigate should fire — page was already 1.
    const newCalls = calls.slice(before);
    for (const c of newCalls) {
      if (typeof c.search === "function") {
        const next = (c.search as (p: Record<string, unknown>) => Record<string, unknown>)({
          page: 1,
        });
        // If it's a page reset, next.page would be 1 AND the call would be
        // redundant. The guard should have prevented the call entirely.
        expect(next).not.toEqual({ page: 1 });
      }
    }
  }, 10000);
});
