import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/components/ops-booking-alerts", () => ({ OpsBookingAlerts: () => null }));
vi.mock("@/components/webhook-failures-card", () => ({ WebhookFailuresCard: () => null }));
vi.mock("@/components/cash-review", () => ({
  CashReview: ({ onChange }: { onChange: () => void }) => (
    <button onClick={onChange}>입금 처리 완료</button>
  ),
  LateTransfer: () => null,
}));

const settings = {
  id: "payment-1",
  bank_name: "합성은행",
  account_number: "000-001",
  account_holder: "다온",
  instructions: null,
  toss_link: null,
};

it("refreshes bookings after a cash change without reloading or losing the account draft", async () => {
  const auth = { user: { id: "admin-a" } };
  const supabase = makeSupabaseClient({
    user_roles: { single: { role: "admin" } },
    payment_settings: { single: settings },
    bookings: { list: [] },
  });
  const from = vi.spyOn(supabase, "from");
  installRouteHarness({ reset: true, auth, supabase });
  const { AdminPage } = await import("./admin");
  const view = render(<AdminPage />);
  const openSettings = async () =>
    fireEvent.mouseDown(await screen.findByRole("tab", { name: "계좌 설정" }), { button: 0 });
  await openSettings();
  fireEvent.change(await screen.findByLabelText("계좌번호"), { target: { value: "000-002" } });
  fireEvent.mouseDown(screen.getByRole("tab", { name: /전체 예약/ }), { button: 0 });
  from.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "입금 처리 완료" }));
  await waitFor(() => expect(from).toHaveBeenCalledWith("bookings"));
  await openSettings();
  expect(screen.getByLabelText("계좌번호")).toHaveValue("000-002");
  expect(from).not.toHaveBeenCalledWith("payment_settings");

  auth.user = { id: "admin-b" };
  view.rerender(<AdminPage />);
  await openSettings();
  expect(await screen.findByLabelText("계좌번호")).toHaveValue("000-001");
});

it("saves only the submitted account fields and keeps edits typed during the request", async () => {
  const base = makeSupabaseClient({ payment_settings: { single: settings } });
  let finishSave!: () => void;
  const pending = new Promise<{ error: null }>((resolve) => {
    finishSave = () => resolve({ error: null });
  });
  const eq = vi.fn(() => pending);
  const update = vi.fn(() => ({ eq }));
  const from = vi.fn((table: string) => Object.assign(base.from(table), { update }));
  installRouteHarness({ reset: true, supabase: { ...base, from } });
  const { useAdminPaymentSettings } = await import("@/hooks/use-admin-payment-settings");
  const view = renderHook((enabled) => useAdminPaymentSettings(enabled), { initialProps: false });
  expect(from).not.toHaveBeenCalled();
  view.rerender(true);
  await waitFor(() => expect(view.result.current.settings).toEqual(settings));
  act(() => view.result.current.setSettings({ ...settings, account_number: "000-002" }));
  let saving!: Promise<void>;
  act(() => {
    saving = view.result.current.saveSettings();
  });
  expect(eq).toHaveBeenCalledWith("id", settings.id);
  expect(update).toHaveBeenCalledExactlyOnceWith({
    bank_name: settings.bank_name,
    account_number: "000-002",
    account_holder: settings.account_holder,
    instructions: null,
    toss_link: null,
  });
  act(() => view.result.current.setSettings({ ...settings, account_number: "000-003" }));
  await act(async () => {
    finishSave();
    await saving;
  });
  expect(view.result.current.settings?.account_number).toBe("000-003");
  expect(view.result.current.savingSettings).toBe(false);
});
