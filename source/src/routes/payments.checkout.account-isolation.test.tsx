import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  makeAuthModule,
  makeRouterModule,
  makeSupabaseClient,
  type HarnessAuth,
} from "@/test/route-harness";
const signals = vi.hoisted(() => ({ report: vi.fn(), success: vi.fn(), error: vi.fn() }));
vi.mock("@tanstack/react-start", async () => ({
  ...(await vi.importActual<typeof import("@tanstack/react-start")>("@tanstack/react-start")),
  useServerFn: (fn: unknown) => fn,
}));
vi.mock("@/lib/report-payment.functions", () => ({ reportPaymentFn: signals.report }));
vi.mock("@/lib/toast-dedupe", () => ({ toast: signals }));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
type Result = { data: unknown; error: null };
function deferred() {
  let resolve!: (value: Result) => void;
  const promise = new Promise<Result>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const booking = (name: string) => ({
  id: "30000000-0000-4000-8000-000000000001",
  price: 41000,
  booking_date: "2099-10-28",
  booking_time: "10:00",
  party_size: 3,
  duration_min: 30,
  payment_status: "unpaid",
  status: "pending_payment",
  depositor_name: name,
  paid_at: null,
});
async function setup(pendingA = false) {
  vi.resetModules();
  const auth: HarnessAuth = { user: { id: "a" } };
  const a = deferred(),
    b = deferred();
  if (!pendingA) a.resolve({ data: booking("A합성비공개"), error: null });
  const calls: Array<[string, unknown]> = [];
  const base = makeSupabaseClient({
    payment_settings: { single: null },
    profiles: { single: null },
  });
  const client = {
    ...base,
    from: (table: string) => {
      const query = base.from(table),
        owner = auth.user?.id;
      if (table === "bookings") {
        query.eq = (column: string, value: unknown) => {
          calls.push([column, value]);
          return query;
        };
        query.filter = (column: string, op: string, value: unknown) => {
          calls.push([`${column}:${op}`, value]);
          return query;
        };
        query.maybeSingle = () => (owner === "a" ? a.promise : b.promise);
      }
      return query;
    },
  };
  vi.doMock("@/lib/auth", () => ({ useAuth: () => makeAuthModule(auth).useAuth() }));
  vi.doMock("@/integrations/supabase/client", () => ({ supabase: client }));
  vi.doMock("@tanstack/react-router", () => makeRouterModule({ bookingId: booking("").id }));
  const { PaymentCheckoutPage } = await import("./payments.checkout");
  const view = render(<PaymentCheckoutPage />);
  return { auth, a, b, view, PaymentCheckoutPage, calls };
}
beforeEach(() => vi.clearAllMocks());
describe("legacy payment checkout account boundary", () => {
  it("shows the saved party size, duration and price without filing a payment report", async () => {
    await setup();
    expect(
      await screen.findByText("타로 상담 2099-10-28 10:00 (3명 · 30분) · 41,000원"),
    ).toBeVisible();
    expect(signals.report).not.toHaveBeenCalled();
  });
  it("scopes reads to the actor/live environment and ignores old account responses", async () => {
    const { auth, a, b, view, PaymentCheckoutPage, calls } = await setup(true);
    auth.user = { id: "b" };
    view.rerender(<PaymentCheckoutPage />);
    await act(async () => {
      b.resolve({ data: booking("B합성"), error: null });
    });
    expect(await screen.findByLabelText("입금자명")).toHaveValue("B합성");
    await act(async () => {
      a.resolve({ data: booking("A합성비공개"), error: null });
    });
    expect(screen.queryByDisplayValue("A합성비공개")).not.toBeInTheDocument();
    expect(calls).toContainEqual(["user_id", "a"]);
    expect(calls).toContainEqual(["user_id", "b"]);
    expect(calls).toContainEqual(["payment_environment:eq", "live"]);
  });
  it("clears private drafts and suppresses a previous account's late report notification", async () => {
    let resolve!: (value: unknown) => void;
    signals.report.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const { auth, b, view, PaymentCheckoutPage } = await setup();
    expect(await screen.findByLabelText("입금자명")).toHaveValue("A합성비공개");
    fireEvent.click(screen.getByTestId("deposit-report-button"));
    await waitFor(() => expect(signals.report).toHaveBeenCalledTimes(1));
    auth.user = { id: "b" };
    view.rerender(<PaymentCheckoutPage />);
    await act(async () => {
      b.resolve({ data: booking("B합성"), error: null });
      resolve({ alreadyReported: false });
    });
    expect(screen.queryByDisplayValue("A합성비공개")).not.toBeInTheDocument();
    expect(signals.success).not.toHaveBeenCalled();
    expect(screen.getByLabelText("입금자명")).toHaveValue("B합성");
  });
});
