import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  makeAuthModule,
  makeRouterModule,
  makeSupabaseClient,
  type HarnessAuth,
} from "@/test/route-harness";

const signals = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), navigate: vi.fn() }));
vi.mock("@tanstack/react-start", async () => ({
  ...(await vi.importActual<typeof import("@tanstack/react-start")>("@tanstack/react-start")),
  useServerFn: (fn: unknown) => fn,
}));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/lib/use-date-schedule-rules", () => ({
  useDateScheduleRules: () => ({ rules: [], loading: false, error: null }),
}));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), signals), Toaster: () => null }));
vi.mock("@/lib/toast-dedupe", () => ({ toast: Object.assign(vi.fn(), signals) }));

const A = "10000000-0000-4000-8000-000000000001";
const B = "10000000-0000-4000-8000-000000000002";
const bookingA = "30000000-0000-4000-8000-000000000001";
const bookingB = "30000000-0000-4000-8000-000000000002";
type Result = { data: unknown; error: null };
function deferred() {
  let resolve!: (value: Result) => void;
  const promise = new Promise<Result>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function booking(userId: string) {
  return {
    id: userId === A ? bookingA : bookingB,
    user_id: userId,
    tarotist_id: "20000000-0000-4000-8000-000000000001",
    booking_date: "2099-01-05",
    booking_time: "10:00:00",
    price: userId === A ? 41000 : 62000,
    party_size: 1,
    duration_min: 30,
    status: "pending_payment",
    payment_status: "unpaid",
    paid_at: null,
    reschedule_status: null,
    pending_reschedule_date: null,
    pending_reschedule_time: null,
    tarotists: { name: userId === A ? "계정A전용상담사" : "계정B전용상담사", title: "합성 테스트" },
  };
}
async function setup(kind: "reserve" | "change", pendingA = false) {
  vi.resetModules();
  const auth: HarnessAuth = { user: { id: A }, loading: false };
  const params = { bookingId: bookingA };
  const aBookings = deferred();
  const aProfile = deferred();
  const bBookings = deferred();
  const bProfile = deferred();
  if (!pendingA) {
    aBookings.resolve({ data: kind === "reserve" ? [booking(A)] : booking(A), error: null });
    aProfile.resolve({ data: { phone: "010-1111-1111" }, error: null });
  }
  const base = makeSupabaseClient();
  const client = {
    ...base,
    from: (table: string) => {
      if (table !== "bookings" && table !== "profiles") return base.from(table);
      const owner = auth.user!.id;
      const response =
        table === "profiles"
          ? owner === A
            ? aProfile
            : bProfile
          : owner === A
            ? aBookings
            : bBookings;
      const builder: Record<string, unknown> = {};
      for (const method of ["select", "eq", "filter", "order", "limit", "in", "gte", "lte", "is"])
        builder[method] = () => builder;
      builder.maybeSingle = () => response.promise;
      builder.then = (resolve: (result: Result) => unknown, reject: (error: unknown) => unknown) =>
        response.promise.then(resolve, reject);
      return builder;
    },
  };
  vi.doMock("@/lib/auth", () => makeAuthModule(auth));
  vi.doMock("@/integrations/supabase/client", () => ({ supabase: client }));
  vi.doMock("@tanstack/react-router", async () => ({
    ...(await makeRouterModule({ tab: "change" })),
    useParams: () => params,
    useNavigate: () => signals.navigate,
  }));
  const mod =
    kind === "reserve" ? await import("./reserve") : await import("./booking-change.$bookingId");
  const Component = mod.Route.options.component as React.ComponentType;
  let rendered!: ReturnType<typeof render>;
  await act(async () => {
    rendered = render(<Component />);
  });
  const switchAccount = () => {
    auth.user = { id: B };
    params.bookingId = bookingB;
    rendered.rerender(<Component />);
  };
  const finishB = async () => {
    await act(async () => {
      bBookings.resolve({ data: kind === "reserve" ? [booking(B)] : booking(B), error: null });
      bProfile.resolve({ data: { phone: "010-2222-2222" }, error: null });
    });
  };
  return { auth, rendered, Component, switchAccount, finishB, aBookings, aProfile };
}

beforeEach(() => {
  vi.clearAllMocks();
});
describe("booking screens discard obsolete account responses with mocked DB requests", () => {
  it("hides an already rendered reserve phone and booking immediately on account change", async () => {
    const state = await setup("reserve");
    await waitFor(() =>
      expect(screen.getByLabelText("예약자 연락처")).toHaveValue("010-1111-1111"),
    );
    expect(screen.getAllByText(/41,000/).length).toBeGreaterThan(0);
    state.switchAccount();
    expect(screen.getByLabelText("예약자 연락처")).toHaveValue("");
    expect(screen.queryAllByText(/41,000/)).toHaveLength(0);
    await state.finishB();
    await waitFor(() =>
      expect(screen.getByLabelText("예약자 연락처")).toHaveValue("010-2222-2222"),
    );
  });
  it("ignores delayed reserve bookings and profile data from the previous account", async () => {
    const state = await setup("reserve", true);
    await act(async () => {
      await Promise.resolve();
    });
    state.switchAccount();
    await state.finishB();
    await waitFor(() =>
      expect(screen.getByLabelText("예약자 연락처")).toHaveValue("010-2222-2222"),
    );
    await act(async () => {
      state.aBookings.resolve({ data: [booking(A)], error: null });
      state.aProfile.resolve({ data: { phone: "010-1111-1111" }, error: null });
    });
    expect(screen.queryAllByText(/41,000/)).toHaveLength(0);
    expect(screen.getByLabelText("예약자 연락처")).toHaveValue("010-2222-2222");
  });
  it("preserves the same account's contact draft and mounted input across a token refresh", async () => {
    const state = await setup("reserve");
    const input = screen.getByLabelText("예약자 연락처");
    await waitFor(() => expect(input).toHaveValue("010-1111-1111"));
    fireEvent.change(input, { target: { value: "010-3333-3333" } });
    state.auth.user = { id: A, email: "refreshed@example.invalid" };
    await act(async () => {
      state.rendered.rerender(<state.Component />);
    });
    expect(screen.getByLabelText("예약자 연락처")).toBe(input);
    expect(input).toHaveValue("010-3333-3333");
  });
  it("hides the previous account's loaded booking-change view before the new request finishes", async () => {
    const state = await setup("change");
    await screen.findAllByText(/계정A전용상담사/);
    state.switchAccount();
    expect(screen.queryAllByText(/계정A전용상담사/)).toHaveLength(0);
    await state.finishB();
    expect((await screen.findAllByText(/계정B전용상담사/)).length).toBeGreaterThan(0);
  });
  it("ignores a late booking-change result and cannot overwrite the new account's booking", async () => {
    const state = await setup("change", true);
    await act(async () => {
      await Promise.resolve();
    });
    state.switchAccount();
    await state.finishB();
    await screen.findAllByText(/계정B전용상담사/);
    await act(async () => {
      state.aBookings.resolve({ data: booking(A), error: null });
    });
    expect(screen.queryAllByText(/계정A전용상담사/)).toHaveLength(0);
    expect(screen.getAllByText(/계정B전용상담사/).length).toBeGreaterThan(0);
    expect(signals.navigate).not.toHaveBeenCalled();
  });
});
