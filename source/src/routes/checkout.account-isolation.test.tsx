import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  makeAuthModule,
  makeRouterModule,
  makeSupabaseClient,
  type HarnessAuth,
} from "@/test/route-harness";

const signals = vi.hoisted(() => ({
  error: vi.fn(),
  success: vi.fn(),
  navigate: vi.fn(),
  save: vi.fn(),
  report: vi.fn(),
  consultSearch: vi.fn(),
}));
vi.mock("@tanstack/react-start", async () => ({
  ...(await vi.importActual<typeof import("@tanstack/react-start")>("@tanstack/react-start")),
  useServerFn: (fn: unknown) => fn,
}));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/lib/use-date-schedule-rules", () => ({
  useDateScheduleRules: () => ({ rules: [], loading: false, error: null }),
}));
vi.mock("@/lib/toast-dedupe", () => ({ toast: Object.assign(vi.fn(), signals) }));
vi.mock("@/lib/profile.functions", () => ({ saveProfileFn: signals.save }));
vi.mock("@/lib/report-payment.functions", () => ({ reportPaymentFn: signals.report }));

const A = "10000000-0000-4000-8000-000000000001";
const B = "10000000-0000-4000-8000-000000000002";
const bookingId = "30000000-0000-4000-8000-000000000001";
type Result = { data: unknown; error: null };
function deferred() {
  let resolve!: (value: Result) => void;
  const promise = new Promise<Result>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function booking(owner: string) {
  return {
    id: bookingId,
    booking_date: "2099-01-05",
    booking_time: "10:00:00",
    price: owner === A ? 41000 : 62000,
    duration_min: 30,
    party_size: owner === A ? 3 : 2,
    status: "pending_payment",
    depositor_name: owner === A ? "합성가" : "합성나",
    memo: owner === A ? "A비공개메모" : "B비공개메모",
    paid_at: null,
    tarotist_id: "20000000-0000-4000-8000-000000000001",
    tarotists: { name: owner === A ? "계정A전용상담사" : "계정B전용상담사", title: "합성" },
  };
}
async function setup(pendingA = false, cancelled = false) {
  vi.resetModules();
  const auth: HarnessAuth = { user: { id: A }, loading: false };
  const aBookings = deferred(),
    bBookings = deferred(),
    aProfile = deferred(),
    bProfile = deferred();
  const callbacks: Array<(payload: { new: unknown }) => void> = [];
  if (!pendingA) {
    aBookings.resolve({
      data: { ...booking(A), ...(cancelled ? { status: "cancelled" } : {}) },
      error: null,
    });
    aProfile.resolve({ data: { display_name: "합성가", phone: "010-1111-1111" }, error: null });
  }
  const base = makeSupabaseClient({
    payment_settings: {
      single: {
        bank_name: "테스트은행",
        account_number: "SYNTHETIC",
        account_holder: "합성",
        toss_link: null,
        instructions: null,
      },
    },
  });
  const client = {
    ...base,
    channel: () => {
      const channel = {
        on: (_event: string, _filter: unknown, callback: (payload: { new: unknown }) => void) => {
          callbacks.push(callback);
          return channel;
        },
        subscribe: () => channel,
      };
      return channel;
    },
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
      return builder;
    },
  };
  vi.doMock("@/lib/auth", () => makeAuthModule(auth));
  vi.doMock("@/integrations/supabase/client", () => ({ supabase: client }));
  vi.doMock("@tanstack/react-router", async () => {
    const router = await makeRouterModule({ bookingId });
    return {
      ...router,
      Link: (props: Parameters<typeof router.Link>[0]) => {
        if (props.to === "/consult") signals.consultSearch(props.search);
        const params = new URLSearchParams(
          Object.entries((props.search ?? {}) as Record<string, unknown>)
            .filter(([, value]) => value !== undefined)
            .map(([key, value]) => [key, String(value)]),
        );
        return router.Link({
          ...props,
          href: String(props.to ?? "#") + (params.size ? `?${params}` : ""),
        });
      },
      useNavigate: () => signals.navigate,
    };
  });
  const { CheckoutPage: Component } = await import("./checkout");
  let rendered!: ReturnType<typeof render>;
  await act(async () => {
    rendered = render(<Component />);
  });
  const switchAccount = () => {
    auth.user = { id: B };
    rendered.rerender(<Component />);
  };
  const finishB = async (hasBooking = true) => {
    await act(async () => {
      bBookings.resolve({ data: hasBooking ? booking(B) : null, error: null });
      bProfile.resolve({ data: { display_name: "합성나", phone: "010-2222-2222" }, error: null });
    });
  };
  return { auth, rendered, Component, switchAccount, finishB, aBookings, aProfile, callbacks };
}
beforeEach(() => {
  vi.clearAllMocks();
  signals.save.mockResolvedValue({ ok: true });
  signals.report.mockResolvedValue({
    status: "confirmed",
    paidAt: "2099-01-01T00:00:00Z",
    depositorName: "합성가",
  });
});
describe("checkout account isolation with synthetic requests", () => {
  it("shows saved multi-person terms and the recorded price without creating a payment", async () => {
    await setup();
    expect(await screen.findByText("3명")).toBeVisible();
    expect(screen.getByText("30분")).toBeVisible();
    expect(screen.getByText("41,000원")).toBeVisible();
    expect(signals.report).not.toHaveBeenCalled();
    expect(signals.save).not.toHaveBeenCalled();
  });
  it("preserves stored party size with the counselor and date/time in a cancelled booking return", async () => {
    await setup(false, true);
    await screen.findByRole("link", { name: "새로 예약하기" });
    expect(signals.consultSearch).toHaveBeenLastCalledWith({
      tarotistId: booking(A).tarotist_id,
      date: "2099-01-05",
      time: "10:00",
      partySize: 3,
    });
    expect(signals.report).not.toHaveBeenCalled();
  });
  it("immediately removes the previous booking and phone, including when the next account cannot read that booking", async () => {
    const state = await setup();
    await waitFor(() => expect(screen.getByLabelText("연락처")).toHaveValue("010-1111-1111"));
    state.switchAccount();
    expect(screen.queryAllByText(/계정A전용상담사/)).toHaveLength(0);
    expect(screen.queryByDisplayValue("010-1111-1111")).not.toBeInTheDocument();
    await state.finishB(false);
    expect(await screen.findByText("예약 정보를 찾을 수 없습니다")).toBeInTheDocument();
    expect(screen.queryByDisplayValue("A비공개메모")).not.toBeInTheDocument();
  });
  it("ignores late booking/profile responses from the previous account", async () => {
    const state = await setup(true);
    state.switchAccount();
    await state.finishB();
    await screen.findAllByText(/계정B전용상담사/);
    await act(async () => {
      state.aBookings.resolve({ data: booking(A), error: null });
      state.aProfile.resolve({
        data: { display_name: "합성가", phone: "010-1111-1111" },
        error: null,
      });
    });
    expect(screen.queryAllByText(/계정A전용상담사/)).toHaveLength(0);
    expect(screen.getByLabelText("연락처")).toHaveValue("010-2222-2222");
  });
  it("preserves draft values and the same mounted input when the same account refreshes its token", async () => {
    const state = await setup();
    const phone = await screen.findByLabelText("연락처");
    fireEvent.change(phone, { target: { value: "010-3333-3333" } });
    state.auth.user = { id: A, email: "refreshed@example.invalid" };
    await act(async () => {
      state.rendered.rerender(<state.Component />);
    });
    expect(screen.getByLabelText("연락처")).toBe(phone);
    expect(phone).toHaveValue("010-3333-3333");
  });
  it("ignores a callback from the previous account's removed realtime channel", async () => {
    const state = await setup();
    await screen.findAllByText(/계정A전용상담사/);
    const oldCallback = state.callbacks[0];
    state.switchAccount();
    await state.finishB();
    await screen.findAllByText(/계정B전용상담사/);
    signals.success.mockClear();
    await act(async () => {
      oldCallback({ new: { ...booking(A), status: "confirmed", paid_at: "2099-01-01T00:00:00Z" } });
    });
    expect(screen.queryAllByText(/계정A전용상담사/)).toHaveLength(0);
    expect(signals.success).not.toHaveBeenCalled();
  });
  it("does not continue an old account's payment report after its pending profile save resolves", async () => {
    const state = await setup();
    const pendingSave = deferred();
    signals.save.mockReturnValueOnce(pendingSave.promise);
    fireEvent.click(await screen.findByRole("button", { name: "입금 완료 보고" }));
    await waitFor(() => expect(signals.save).toHaveBeenCalledTimes(1));
    state.switchAccount();
    await state.finishB();
    await act(async () => {
      pendingSave.resolve({ data: { ok: true }, error: null });
    });
    expect(signals.report).not.toHaveBeenCalled();
    expect(signals.navigate).not.toHaveBeenCalled();
  });
});
