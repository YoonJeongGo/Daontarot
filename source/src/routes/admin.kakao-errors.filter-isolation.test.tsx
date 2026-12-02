import { describe, it, expect, vi } from "vitest";
import { render, waitFor, act, screen, fireEvent } from "@testing-library/react";
import {
  installRouteHarness,
  makeAuthModule,
  makeRouterModule,
  makeSupabaseClient,
  type HarnessAuth,
} from "@/test/route-harness";

// Initial module-level mocks (overridden per test via installRouteHarness).
vi.mock("@/lib/auth", () => makeAuthModule({ user: null }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: makeSupabaseClient(),
}));
vi.mock("@tanstack/react-router", () => makeRouterModule());

// Keep the real route, controls and account-scoped database queries. Shared
// navigation/notifications and the unopened calendar are outside this scope.
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/components/ui/calendar", () => ({ Calendar: () => null }));

/**
 * Builds a Supabase mock that simulates per-user RLS isolation for
 * `user_preferences`. The "database" is an in-memory map keyed by user_id;
 * every query is required to filter by `user_id` via `.eq()` and only that
 * user's row is returned — matching the production RLS policy
 * `auth.uid() = user_id`.
 */
function makeIsolatedSupabase(
  authedUserId: string,
  store: Map<string, { admin_kakao_error_filters: unknown }>,
) {
  const writes: Array<{
    table: string;
    op: "upsert" | "update" | "insert";
    payload: Record<string, unknown>;
  }> = [];

  const builder = (table: string) => {
    const filters: Record<string, unknown> = {};
    const b: Record<string, unknown> = {};
    const chain = () => b;
    b.select = chain;
    b.eq = (col: string, val: unknown) => {
      filters[col] = val;
      return b;
    };
    b.order = chain;
    b.limit = chain;
    b.ilike = chain;
    b.gte = chain;
    b.lte = chain;
    b.maybeSingle = async () => {
      if (table !== "user_preferences") return { data: null, error: null };
      const wantUser = filters["user_id"];
      // RLS guarantees only auth.uid() rows are visible.
      if (wantUser !== authedUserId) return { data: null, error: null };
      const row = store.get(authedUserId) ?? null;
      return { data: row, error: null };
    };
    b.single = b.maybeSingle;
    b.upsert = (payload: Record<string, unknown>) => {
      writes.push({ table, op: "upsert", payload });
      // Simulate the WITH CHECK (auth.uid() = user_id) policy.
      if (table === "user_preferences" && payload?.user_id === authedUserId) {
        store.set(authedUserId, {
          admin_kakao_error_filters: payload.admin_kakao_error_filters,
        });
      }
      return {
        ...b,
        then: (r: (value: { data: unknown; error: null }) => unknown) =>
          r({ data: null, error: null }),
      };
    };
    b.update = (payload: Record<string, unknown>) => {
      writes.push({ table, op: "update", payload });
      return {
        ...b,
        then: (r: (value: { data: unknown; error: null }) => unknown) =>
          r({ data: null, error: null }),
      };
    };
    b.insert = (payload: Record<string, unknown>) => {
      writes.push({ table, op: "insert", payload });
      return {
        ...b,
        then: (r: (value: { data: unknown; error: null }) => unknown) =>
          r({ data: null, error: null }),
      };
    };
    b.then = (r: (value: { data: unknown; error: null }) => unknown) =>
      r({ data: [], error: null });
    return b;
  };

  // user_roles must report admin for the isAdmin check; only for current user.
  const adminAwareBuilder = (table: string) => {
    if (table !== "user_roles") return builder(table);
    const filters: Record<string, unknown> = {};
    const b: Record<string, unknown> = {};
    const chain = () => b;
    b.select = chain;
    b.eq = (col: string, val: unknown) => {
      filters[col] = val;
      return b;
    };
    b.maybeSingle = async () => {
      if (filters["user_id"] === authedUserId && filters["role"] === "admin") {
        return { data: { role: "admin" }, error: null };
      }
      return { data: null, error: null };
    };
    return b;
  };

  return {
    client: {
      from: adminAwareBuilder,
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
    },
    writes,
  };
}

describe("/admin/kakao-errors filter isolation per admin", () => {
  it("hydrates filters only from the signed-in admin's preferences row", async () => {
    const store = new Map<string, { admin_kakao_error_filters: unknown }>([
      [
        "admin-A",
        {
          admin_kakao_error_filters: {
            statusFilter: "resolved",
            stageFilter: "token_exchange",
            codeFilter: "KOE001",
            sortBy: "code_asc",
          },
        },
      ],
      [
        "admin-B",
        {
          admin_kakao_error_filters: {
            statusFilter: "unresolved",
            stageFilter: "user_info",
            codeFilter: "OTHER",
            sortBy: "created_at_asc",
          },
        },
      ],
    ]);

    const { client, writes } = makeIsolatedSupabase("admin-A", store);

    installRouteHarness({
      reset: true,
      auth: { user: { id: "admin-A", email: "a@example.com" } },
      supabase: client as unknown as ReturnType<typeof makeSupabaseClient>,
    });

    const mod = await import("./admin.kakao-errors");
    // Component is not exported; render via the route's component option.
    const Component = mod.Route.options.component as React.FC;
    vi.useFakeTimers();
    const { container } = render(<Component />);

    // Wait until admin check + preferences load completes (loading spinner gone).
    await act(async () => {});
    expect(container.querySelector("h1")?.textContent).toContain("카카오 로그인 오류 로그");
    expect(screen.getByPlaceholderText("에러 코드 검색")).toHaveValue("KOE001");

    // The select dropdowns reflect admin-A's saved values, NOT admin-B's.
    const html = container.innerHTML;
    expect(html).toContain("조치완료"); // statusFilter=resolved label active

    // Saving must neither happen early nor pass vacuously with no owner write.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(399);
    });
    expect(writes.filter((w) => w.table === "user_preferences")).toEqual([]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });

    // Every write to user_preferences MUST scope to the current admin's id.
    const prefWrites = writes.filter((w) => w.table === "user_preferences");
    expect(prefWrites).toHaveLength(1);
    for (const w of prefWrites) {
      expect(w.payload.user_id).toBe("admin-A");
      expect(w.payload.admin_kakao_error_filters).toMatchObject({
        statusFilter: "resolved",
        stageFilter: "token_exchange",
        codeFilter: "KOE001",
      });
    }

    // admin-B's stored row was not mutated by admin-A's session.
    expect(
      (store.get("admin-B")!.admin_kakao_error_filters as { codeFilter: string }).codeFilter,
    ).toBe("OTHER");
  }, 10000);

  it("a different admin sees a different preferences row (RLS isolation)", async () => {
    const store = new Map<string, { admin_kakao_error_filters: unknown }>([
      [
        "admin-A",
        {
          admin_kakao_error_filters: {
            statusFilter: "resolved",
            stageFilter: "token_exchange",
            sortBy: "created_at_desc",
          },
        },
      ],
    ]);

    const { client } = makeIsolatedSupabase("admin-B", store);

    installRouteHarness({
      reset: true,
      auth: { user: { id: "admin-B", email: "b@example.com" } },
      supabase: client as unknown as ReturnType<typeof makeSupabaseClient>,
    });

    const mod = await import("./admin.kakao-errors");
    const Component = mod.Route.options.component as React.FC;
    vi.useFakeTimers();
    const { container } = render(<Component />);

    await act(async () => {});
    expect(container.querySelector("h1")?.textContent).toContain("카카오 로그인 오류 로그");
    expect(screen.getByPlaceholderText("에러 코드 검색")).toHaveValue("");

    // admin-B has no saved row → defaults apply (status=미확인).
    // The status trigger should NOT show 조치완료 since that's admin-A's value.
    const triggers = container.querySelectorAll('[role="combobox"]');
    const labels = Array.from(triggers).map((t) => t.textContent ?? "");
    expect(labels.some((l) => l.includes("미확인"))).toBe(true);
  }, 10000);
});

type Result = { data: unknown; error: null };
function deferredResult() {
  let resolve!: (value: Result) => void;
  const promise = new Promise<Result>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function accountSwitchHarness() {
  const auth: HarnessAuth = { user: { id: "admin-A" } };
  const search: Record<string, unknown> = {};
  const orders: Array<{ column: string; ascending: boolean }> = [];
  const roles = { "admin-A": deferredResult(), "admin-B": deferredResult() };
  const prefs = { "admin-A": deferredResult(), "admin-B": deferredResult() };
  const errors = { "admin-A": deferredResult(), "admin-B": deferredResult() };
  const reads = { roles: [] as string[], prefs: [] as string[], errors: [] as string[] };
  const writes: Array<{ user_id: string; admin_kakao_error_filters: { codeFilter: string } }> = [];
  const base = makeSupabaseClient();
  const client = {
    ...base,
    from(table: string) {
      if (!["user_roles", "user_preferences", "kakao_login_errors"].includes(table))
        return base.from(table);
      const owner = auth.user?.id as keyof typeof roles;
      const builder: Record<string, unknown> = {};
      for (const method of ["select", "eq", "order", "limit", "ilike", "gte", "lte"])
        builder[method] = () => builder;
      builder.order = (column: string, options: { ascending: boolean }) => {
        orders.push({ column, ascending: options.ascending });
        return builder;
      };
      builder.maybeSingle = () => {
        if (table === "user_roles") {
          reads.roles.push(owner);
          return roles[owner].promise;
        }
        reads.prefs.push(owner);
        return prefs[owner].promise;
      };
      builder.upsert = (payload: (typeof writes)[number]) => {
        writes.push(payload);
        return Promise.resolve({ data: null, error: null });
      };
      builder.then = (
        resolve: (result: Result) => unknown,
        reject: (error: unknown) => unknown,
      ) => {
        reads.errors.push(owner);
        return errors[owner].promise.then(resolve, reject);
      };
      return builder;
    },
  };
  installRouteHarness({
    reset: true,
    auth,
    supabase: client as unknown as ReturnType<typeof makeSupabaseClient>,
  });
  const navigate = vi.fn();
  vi.doMock("@tanstack/react-router", async () => ({
    ...(await makeRouterModule(search)),
    useNavigate: () => navigate,
  }));
  const mod = await import("./admin.kakao-errors");
  const Component = mod.Route.options.component as React.FC;
  const view = render(<Component />);
  const switchUser = (id: string | null) => {
    auth.user = id ? { id } : null;
    view.rerender(<Component />);
  };
  const resolve = async (pending: ReturnType<typeof deferredResult>, data: unknown) => {
    await act(async () => {
      pending.resolve({ data, error: null });
    });
  };
  const allow = (id: keyof typeof roles) => resolve(roles[id], { role: "admin" });
  const hydrate = (id: keyof typeof prefs, codeFilter: string) =>
    resolve(prefs[id], { admin_kakao_error_filters: { codeFilter } });
  const settleWrites = () =>
    act(async () => {
      await new Promise((done) => setTimeout(done, 450));
    });
  return {
    auth,
    search,
    orders,
    roles,
    prefs,
    errors,
    reads,
    writes,
    navigate,
    switchUser,
    resolve,
    allow,
    hydrate,
    settleWrites,
  };
}

describe("/admin/kakao-errors delayed account transitions", () => {
  it("orders created_at as a whole column in both date directions", async () => {
    const h = await accountSwitchHarness();
    await h.allow("admin-A");
    await h.hydrate("admin-A", "");
    await h.resolve(h.errors["admin-A"], []);
    expect(h.orders).toEqual([{ column: "created_at", ascending: false }]);
    h.search.sortBy = "created_at_asc";
    h.switchUser("admin-A");
    await waitFor(() => expect(h.orders.at(-1)).toEqual({ column: "created_at", ascending: true }));
    expect(h.reads.prefs).toEqual(["admin-A"]);
  });

  it("clears A filters immediately and never saves them to B before B hydration; same-account input survives refresh", async () => {
    const h = await accountSwitchHarness();
    await h.allow("admin-A");
    await h.hydrate("admin-A", "A_PRIVATE_FILTER");
    await h.resolve(h.errors["admin-A"], []);
    expect(screen.getByPlaceholderText("에러 코드 검색")).toHaveValue("A_PRIVATE_FILTER");
    fireEvent.change(screen.getByPlaceholderText("에러 코드 검색"), {
      target: { value: "A_UNSAVED" },
    });
    h.switchUser("admin-B");
    expect(screen.queryByDisplayValue("A_UNSAVED")).not.toBeInTheDocument();
    await h.settleWrites();
    expect(h.writes).toEqual([]);
    await h.allow("admin-B");
    await h.hydrate("admin-B", "B_FILTER");
    await h.resolve(h.errors["admin-B"], []);
    expect(screen.getByPlaceholderText("에러 코드 검색")).toHaveValue("B_FILTER");
    fireEvent.change(screen.getByPlaceholderText("에러 코드 검색"), {
      target: { value: "B_DRAFT" },
    });
    h.switchUser("admin-B"); // A new auth object for the same identity.
    expect(screen.getByPlaceholderText("에러 코드 검색")).toHaveValue("B_DRAFT");
    expect(h.reads.prefs.filter((id) => id === "admin-B")).toHaveLength(1);
    await h.settleWrites();
    expect(h.writes).toHaveLength(1);
    expect(h.writes[0]).toMatchObject({
      user_id: "admin-B",
      admin_kakao_error_filters: { codeFilter: "B_DRAFT" },
    });
  });

  it("does not let a late A preference overwrite B or trigger A's sort navigation", async () => {
    const h = await accountSwitchHarness();
    await h.allow("admin-A");
    await waitFor(() => expect(h.reads.prefs).toEqual(["admin-A"]));
    h.switchUser("admin-B");
    await h.allow("admin-B");
    await h.hydrate("admin-B", "B_FILTER");
    await h.resolve(h.errors["admin-B"], []);
    h.navigate.mockClear();
    await h.resolve(h.prefs["admin-A"], {
      admin_kakao_error_filters: { codeFilter: "A_PRIVATE_FILTER", sortBy: "code_asc" },
    });
    expect(screen.getByPlaceholderText("에러 코드 검색")).toHaveValue("B_FILTER");
    expect(h.navigate).not.toHaveBeenCalled();
    await h.settleWrites();
    expect(
      h.writes.every(
        (write) =>
          write.user_id === "admin-B" && write.admin_kakao_error_filters.codeFilter === "B_FILTER",
      ),
    ).toBe(true);
    expect(h.writes).toHaveLength(1);
  });

  it("does not grant B access when A's old role response arrives after B was denied", async () => {
    const h = await accountSwitchHarness();
    await waitFor(() => expect(h.reads.roles).toEqual(["admin-A"]));
    h.switchUser("admin-B");
    await h.resolve(h.roles["admin-B"], null);
    expect(await screen.findByText("관리자 권한이 필요합니다.")).toBeInTheDocument();
    await h.allow("admin-A");
    expect(screen.getByText("관리자 권한이 필요합니다.")).toBeInTheDocument();
    expect(h.reads.prefs).toEqual([]);
    expect(h.reads.errors).toEqual([]);
    expect(h.writes).toEqual([]);
  });

  it("discards A's delayed log rows after B has loaded and removes B rows at logout", async () => {
    const h = await accountSwitchHarness();
    await h.allow("admin-A");
    await h.hydrate("admin-A", "A_FILTER");
    await waitFor(() => expect(h.reads.errors).toContain("admin-A"));
    h.switchUser("admin-B");
    await h.allow("admin-B");
    await h.hydrate("admin-B", "B_FILTER");
    const row = (code: string) => ({
      id: code,
      code,
      stage: "authorize",
      created_at: "2026-10-26T00:00:00Z",
      status: "unresolved",
    });
    await h.resolve(h.errors["admin-B"], [row("B_LOG")]);
    expect(await screen.findByText("B_LOG")).toBeInTheDocument();
    await h.resolve(h.errors["admin-A"], [row("A_PRIVATE_LOG")]);
    expect(screen.queryByText("A_PRIVATE_LOG")).not.toBeInTheDocument();
    expect(screen.getByText("B_LOG")).toBeInTheDocument();
    h.switchUser(null);
    expect(screen.queryByText("B_LOG")).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue("B_FILTER")).not.toBeInTheDocument();
  });
});
