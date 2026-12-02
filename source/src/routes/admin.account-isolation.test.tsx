import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  makeAuthModule,
  makeRouterModule,
  makeSupabaseClient,
  type HarnessAuth,
} from "@/test/route-harness";
const signals = vi.hoisted(() => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/components/webhook-failures-card", () => ({ WebhookFailuresCard: () => null }));
vi.mock("@/components/ops-booking-alerts", () => ({ OpsBookingAlerts: () => null }));
vi.mock("@/hooks/use-app-settings-audit-toast", () => ({ useAppSettingsAuditToast: () => {} }));
vi.mock("@/lib/toast-dedupe", () => ({ toast: signals.toast }));
type Result = { data: unknown; error: null };
function deferred() {
  let resolve!: (v: Result) => void;
  const promise = new Promise<Result>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
const row = {
  id: "booking-A",
  user_id: "customer-A",
  booking_date: "2099-01-05",
  booking_time: "10:00",
  price: 50000,
  status: "pending_payment",
  paid_at: "2026-10-26T00:00:00Z",
  depositor_name: "관리자A전용입금자",
  memo: "",
  tarotists: { name: "관리자A전용상담사", title: "합성" },
  reschedule_status: "pending",
  reschedule_requested_at: "2026-10-26T00:00:00Z",
};
async function setup(pending = false) {
  vi.resetModules();
  const auth: HarnessAuth = { user: { id: "admin-A" } };
  const a = deferred(),
    b = deferred();
  if (!pending) a.resolve({ data: [row], error: null });
  const base = makeSupabaseClient();
  const from = vi.fn((table: string) => {
    if (table !== "bookings") return base.from(table);
    const result = auth.user?.id === "admin-A" ? a : b;
    const q: Record<string, unknown> = {};
    for (const name of ["select", "eq", "filter", "order", "limit"]) q[name] = () => q;
    q.then = (resolve: (v: Result) => unknown, reject: (e: unknown) => unknown) =>
      result.promise.then(resolve, reject);
    return q;
  });
  vi.doMock("@/lib/auth", () => makeAuthModule(auth));
  vi.doMock("@tanstack/react-router", () => makeRouterModule());
  vi.doMock("@/integrations/supabase/client", () => ({ supabase: { ...base, from } }));
  vi.doMock("@/hooks/use-admin-access", () => ({
    useAdminAccess: () => ({
      loading: false,
      isAdmin: true,
      can: () => true,
      userId: auth.user?.id,
    }),
  }));
  const { AdminPage } = await import("./admin");
  const view = render(<AdminPage />);
  return {
    auth,
    a,
    b,
    from,
    view,
    AdminPage,
    switchAccount() {
      auth.user = { id: "admin-B" };
      view.rerender(<AdminPage />);
    },
  };
}
beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});
describe("admin booking UI is isolated across account changes", () => {
  it("removes loaded bookings immediately and loads the next account independently", async () => {
    const test = await setup();
    await screen.findAllByText(/관리자A전용상담사/);
    test.switchAccount();
    expect(screen.queryAllByText(/관리자A전용상담사/)).toHaveLength(0);
    await act(async () => {
      test.b.resolve({ data: [], error: null });
    });
    expect(screen.queryAllByText(/관리자A전용상담사/)).toHaveLength(0);
  });
  it("discards an old pending booking response before profile lookups or toast side effects", async () => {
    const test = await setup(true);
    await waitFor(() => expect(test.from).toHaveBeenCalledWith("bookings"));
    test.switchAccount();
    await act(async () => {
      test.b.resolve({ data: [], error: null });
    });
    test.from.mockClear();
    signals.toast.mockClear();
    await act(async () => {
      test.a.resolve({ data: [row], error: null });
    });
    expect(test.from).not.toHaveBeenCalledWith("profiles");
    expect(signals.toast).not.toHaveBeenCalled();
    expect(screen.queryAllByText(/관리자A전용상담사/)).toHaveLength(0);
  });
  it("preserves the same account filter draft and DOM on a token object refresh", async () => {
    const test = await setup();
    await screen.findAllByText(/관리자A전용상담사/);
    const tab = screen.getByRole("tab", { name: /입금 보고/ });
    fireEvent.pointerDown(tab, { button: 0 });
    fireEvent.mouseDown(tab, { button: 0 });
    fireEvent.click(tab);
    const input = await screen.findByPlaceholderText(/입금자명/);
    fireEvent.change(input, { target: { value: "작성중필터" } });
    test.auth.user = { id: "admin-A", email: "refreshed@example.invalid" };
    await act(async () => {
      test.view.rerender(<test.AdminPage />);
    });
    expect(screen.getByPlaceholderText(/입금자명/)).toBe(input);
    expect(input).toHaveValue("작성중필터");
  });
});
