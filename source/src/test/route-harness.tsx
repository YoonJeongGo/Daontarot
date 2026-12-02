import { vi } from "vitest";

/**
 * Minimal test harness for route components.
 *
 * Route files in this project depend on three external pieces of context
 * that don't exist in jsdom:
 *
 *   1. `useAuth` from `@/lib/auth` — provides the current user.
 *   2. The Supabase client from `@/integrations/supabase/client` — used for
 *      every database call.
 *   3. TanStack Router's `<Link>` and `useNavigate` — require a real router
 *      instance, which we don't want to spin up in unit tests.
 *
 * This module exposes small builders that produce stable mocks for all three
 * so each route test can declare its scenario in a few lines instead of
 * recreating the same boilerplate.
 *
 * Usage at the top of a test file (mocks must be installed before importing
 * the route module):
 *
 * ```ts
 * import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";
 *
 * installRouteHarness({
 *   user: { id: "u1", email: "user@example.com" },
 *   supabase: makeSupabaseClient({
 *     bookings: [{ id: "b1", ...} ],
 *   }),
 * });
 *
 * const mod = await import("./my-route");
 * render(<mod.MyPage />);
 * ```
 *
 * For switching scenarios mid-file, use `vi.resetModules()` + `vi.doMock`
 * with the same builders (see `installRouteHarness` source).
 */

// ----- Auth -----

export type HarnessUser = {
  id: string;
  email?: string;
  [key: string]: unknown;
} | null;

export type HarnessAuth = {
  user: HarnessUser;
  loading?: boolean;
};

export function makeAuthModule(auth: HarnessAuth = { user: null }) {
  return {
    useAuth: () => ({
      user: auth.user,
      session: auth.user ? { user: auth.user } : null,
      loading: auth.loading ?? false,
      signIn: async () => ({ error: null }),
      signUp: async () => ({ error: null }),
      signOut: async () => {},
    }),
    AuthProvider: ({ children }: { children: React.ReactNode }) => children,
  };
}

// ----- Supabase -----

/**
 * Per-table fixture for the Supabase mock. The fields are intentionally loose
 * because each route file selects different columns — tests just supply the
 * shape of the rows they expect to read back.
 */
export type TableFixture = {
  /** Rows returned for `await supabase.from(table).select(...)...`. */
  list?: unknown[];
  /** Row returned for `.maybeSingle()` / `.single()`. */
  single?: unknown | null;
};

export type SupabaseFixtures = Record<string, TableFixture>;

/**
 * Build a thenable query-builder mock that mimics the subset of the Supabase
 * JS client surface our routes actually use: `select / insert / update /
 * delete / eq / in / order / limit` chain into the same builder, and
 * `await`-ing the chain (or calling `.maybeSingle()` / `.single()`) returns
 * the fixture for the requested table.
 */
export function makeSupabaseClient(fixtures: SupabaseFixtures = {}) {
  const makeBuilder = (table: string) => {
    const fixture = fixtures[table] ?? {};
    const builder: Record<string, unknown> = {};
    const chain = () => builder;
    let filteredRows = fixture.list ?? [];
    Object.assign(builder, {
      select: chain,
      insert: chain,
      update: chain,
      delete: chain,
      upsert: chain,
      eq: chain,
      filter: (column: string, operator: string, value: unknown) => {
        if (operator !== "eq") throw new Error(`Unsupported fixture filter: ${operator}`);
        filteredRows = filteredRows.filter((raw) => {
          const row = raw as Record<string, unknown>;
          // The migration gives pre-existing bookings the live default.
          const current =
            row[column] ??
            (table === "bookings" && column === "payment_environment" ? "live" : undefined);
          return current === value;
        });
        return builder;
      },
      neq: chain,
      in: chain,
      gt: chain,
      gte: chain,
      lt: chain,
      lte: chain,
      like: chain,
      ilike: chain,
      is: chain,
      order: chain,
      limit: chain,
      range: chain,
      maybeSingle: async () => ({ data: fixture.single ?? null, error: null }),
      single: async () => ({ data: fixture.single ?? null, error: null }),
      // Make the builder thenable so `await supabase.from(...).select(...)`
      // resolves to `{ data, error }` like the real client.
      then: (resolve: (v: { data: unknown; error: null }) => unknown) =>
        resolve({ data: filteredRows, error: null }),
    });
    return builder;
  };

  return {
    from: (table: string) => makeBuilder(table),
    rpc: async (
      fn: string,
      params?: Record<string, unknown>,
    ): Promise<{ data: unknown[] | null; error: { message: string } | null }> => {
      if (fn === "get_tarotist_date_availability_range") {
        // Explicit synthetic exception fixture, with the same active/date scope
        // as the public RPC. Undefined fixture means this scenario has no rules;
        // dedicated rule tests supply closures/overrides/blocks and RPC errors.
        const rows = fixtures.tarotist_schedule_exceptions?.list ?? [];
        return {
          data: rows
            .filter((raw) => {
              const row = raw as Record<string, unknown>;
              return (
                row.is_active !== false &&
                (!row.tarotist_id || row.tarotist_id === params?._tarotist_id) &&
                String(row.schedule_date) >= String(params?._from) &&
                String(row.schedule_date) <= String(params?._to)
              );
            })
            .map((raw) => {
              const row = raw as Record<string, unknown>;
              return {
                schedule_date: row.schedule_date,
                kind: row.kind,
                start_time: row.start_time,
                end_time: row.end_time,
                slot_duration_min: row.slot_duration_min,
              };
            }),
          error: null,
        };
      }
      return { data: [], error: null };
    },
    channel: () => {
      const ch: Record<string, unknown> = {
        on: () => ch,
        subscribe: () => ch,
        unsubscribe: () => ({}),
      };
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

// ----- Router -----

export async function makeRouterModule(search: Record<string, unknown> = {}) {
  const actual =
    await vi.importActual<typeof import("@tanstack/react-router")>("@tanstack/react-router");
  // Wrap `createFileRoute` so that the returned Route's instance hooks
  // (`useSearch`, `useParams`) read from the harness fixtures instead of a
  // live router context. Routes still register normally.
  const createFileRoute = ((path: string) => {
    const inner = (actual.createFileRoute as unknown as (p: string) => (opts: unknown) => unknown)(
      path,
    );
    return (opts: unknown) => {
      const route = inner(opts) as Record<string, unknown>;
      route.useSearch = () => search;
      route.useParams = () => ({});
      return route;
    };
  }) as unknown as typeof actual.createFileRoute;
  return {
    ...actual,
    createFileRoute,
    Link: ({ children, ...props }: { children?: React.ReactNode } & Record<string, unknown>) => {
      // Strip router-only props that React would warn about on a plain <a>.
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
    useSearch: () => search,
    useParams: () => ({}),
  };
}

// ----- Combined installer -----

export type HarnessOptions = {
  auth?: HarnessAuth;
  supabase?: ReturnType<typeof makeSupabaseClient>;
  /** Optional search params returned by `Route.useSearch()` in the route
   *  module under test. Useful for routes like `/checkout?bookingId=...`. */
  search?: Record<string, unknown>;
  /** When true, calls `vi.resetModules()` before installing — required when
   *  reconfiguring mocks between tests in the same file. */
  reset?: boolean;
};

/**
 * Install all three mocks in one call. Must be invoked BEFORE the dynamic
 * `import("./<route>")` of the route module under test.
 *
 * Note: `vi.doMock` only affects modules imported AFTER it runs, so this
 * helper deliberately uses `doMock` (not `mock`) and pairs with dynamic
 * `await import(...)` inside each test.
 */
export function installRouteHarness(options: HarnessOptions = {}) {
  if (options.reset) vi.resetModules();

  const auth = options.auth ?? { user: null };
  const supabase = options.supabase ?? makeSupabaseClient();
  const search = options.search ?? {};

  // 실제 코드가 저장된 세션을 서버에 재검증(`auth.getUser()`)하므로,
  // 목 클라이언트도 하네스의 로그인 사용자를 그대로 돌려준다.
  const supabaseAuth = (supabase as { auth?: Record<string, unknown> }).auth;
  if (supabaseAuth) {
    supabaseAuth["getUser"] = async () => ({ data: { user: auth.user ?? null }, error: null });
  }

  vi.doMock("@/lib/auth", () => makeAuthModule(auth));
  vi.doMock("@/integrations/supabase/client", () => ({ supabase }));
  vi.doMock("@tanstack/react-router", () => makeRouterModule(search));
}
