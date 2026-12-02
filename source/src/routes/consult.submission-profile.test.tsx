import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  makeAuthModule,
  makeRouterModule,
  makeSupabaseClient,
  type HarnessAuth,
} from "@/test/route-harness";

const signals = vi.hoisted(() => ({
  save: vi.fn(),
  insert: vi.fn(),
  navigate: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
  info: vi.fn(),
}));
vi.mock("@tanstack/react-start", async () => ({
  ...(await vi.importActual<typeof import("@tanstack/react-start")>("@tanstack/react-start")),
  useServerFn: (fn: unknown) => fn,
}));
vi.mock("@/lib/profile.functions", () => ({ saveDisplayNameFn: signals.save }));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/components/tarotist-reviews", () => ({ TarotistReviews: () => null }));
vi.mock("@/lib/toast-dedupe", () => ({ toast: Object.assign(vi.fn(), signals) }));
const counselor = {
  id: "20000000-0000-4000-8000-000000000001",
  slug: "synthetic",
  name: "합성 상담사",
  title: "합성",
  specialty: "합성",
  years: 1,
  price_30min: 41000,
};
const date = "2099-11-05";

async function setup(slotFailure: boolean | "postgrest-overload" = false) {
  vi.resetModules();
  const auth: HarnessAuth = { user: { id: "10000000-0000-4000-8000-000000000001" } };
  const base = makeSupabaseClient({
    tarotists: { list: [counselor] },
    tarotist_availability: {
      list: Array.from({ length: 7 }, (_, day_of_week) => ({
        day_of_week,
        start_time: "10:00",
        end_time: "12:00",
        slot_duration_min: 30,
      })),
    },
  });
  const client = {
    ...base,
    from: (table: string) => {
      const builder = base.from(table);
      if (table !== "bookings") return builder;
      let payload: Record<string, unknown> | undefined;
      builder.insert = (value: unknown) => {
        payload = value as Record<string, unknown>;
        signals.insert(value);
        return builder;
      };
      builder.single = async () => ({
        data: payload
          ? Object.fromEntries(
              [
                "id",
                "user_id",
                "tarotist_id",
                "booking_date",
                "booking_time",
                "duration_min",
                "party_size",
                "price",
                "memo",
                "contact_phone",
                "status",
              ]
                .map((key) => [key, payload![key]])
                .concat([
                  ["payment_status", "unpaid"],
                  ["payment_environment", "live"],
                ]),
            )
          : null,
        error: null,
      });
      return builder;
    },
    rpc: async (fn: string, args?: Record<string, unknown>) =>
      fn === "get_booked_slots" &&
      (slotFailure === true ||
        (slotFailure === "postgrest-overload" &&
          (!Object.hasOwn(args ?? {}, "_time_from") || !Object.hasOwn(args ?? {}, "_time_to"))))
        ? { data: null, error: { message: "unavailable" } }
        : base.rpc(fn, args),
  };
  vi.doMock("@/lib/auth", () => ({ useAuth: () => makeAuthModule(auth).useAuth() }));
  vi.doMock("@/integrations/supabase/client", () => ({ supabase: client }));
  vi.doMock("@tanstack/react-router", async () => ({
    ...(await makeRouterModule({})),
    useNavigate: () => signals.navigate,
  }));
  const { ConsultPage } = await import("./consult");
  const view = render(
    <ConsultPage initialSelectedTarotistId={counselor.id} initialSelectedDate={date} />,
  );
  return { auth, view, ConsultPage };
}
async function selectName(name: string) {
  fireEvent.click(await screen.findByTestId("slot-10:30"));
  fireEvent.change(screen.getByLabelText("이름 (선택)"), { target: { value: name } });
  const submit = screen.getByRole("button", { name: "예약 접수하기" });
  await waitFor(() => expect(submit).toBeEnabled());
  return submit;
}
beforeEach(() => {
  vi.clearAllMocks();
  signals.save.mockResolvedValue({ ok: true, displayName: "합성 이름" });
});

describe("consult profile and pending-booking contract", () => {
  it("loads slots without a time filter when PostgREST requires an explicit overload", async () => {
    await setup("postgrest-overload");
    const submit = await selectName("합성 오버로드 검사");
    expect(submit).toBeEnabled();
    expect(screen.queryByText(/예약된 시간을 확인하지 못했습니다/)).not.toBeInTheDocument();
  });
  it("saves the entered name to the authenticated profile before a pending booking and checkout", async () => {
    await setup();
    fireEvent.click(await selectName("  합성 이름  "));
    await waitFor(() =>
      expect(signals.navigate).toHaveBeenCalledWith({
        to: "/checkout",
        search: { bookingId: signals.insert.mock.calls[0]?.[0].id },
      }),
    );
    expect(signals.save).toHaveBeenCalledWith({ data: { displayName: "합성 이름" } });
    expect(signals.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: "10000000-0000-4000-8000-000000000001",
        party_size: 1,
        duration_min: 30,
        price: 41000,
        status: "pending_payment",
        payment_method: "bank_transfer",
      }),
    );
    expect(signals.save.mock.invocationCallOrder[0]).toBeLessThan(
      signals.insert.mock.invocationCallOrder[0],
    );
    expect(screen.queryByRole("button", { name: "예약 확정하기" })).not.toBeInTheDocument();
  });
  it("retains the name and does not create a booking when profile persistence fails", async () => {
    signals.save.mockRejectedValueOnce(new Error("프로필 저장에 실패했어요"));
    await setup();
    fireEvent.click(await selectName("저장 실패 입력"));
    await waitFor(() =>
      expect(signals.error).toHaveBeenCalledWith(
        "예약 정보를 저장하지 못했습니다. 입력 내용을 확인해 주세요.",
      ),
    );
    expect(signals.insert).not.toHaveBeenCalled();
    expect(signals.navigate).not.toHaveBeenCalledWith(expect.objectContaining({ to: "/checkout" }));
    expect(screen.getByLabelText("이름 (선택)")).toHaveValue("저장 실패 입력");
  });
  it("deduplicates clicks while saving and blocks the old account's continuation after switching", async () => {
    let resolve!: (value: unknown) => void;
    signals.save.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const { auth, view, ConsultPage } = await setup();
    const button = await selectName("이전 계정 이름");
    fireEvent.click(button);
    fireEvent.click(button);
    expect(signals.save).toHaveBeenCalledTimes(1);
    auth.user = { id: "10000000-0000-4000-8000-000000000002" };
    view.rerender(
      <ConsultPage initialSelectedTarotistId={counselor.id} initialSelectedDate={date} />,
    );
    await act(async () => {
      resolve({ ok: true });
    });
    expect(signals.insert).not.toHaveBeenCalled();
    expect(signals.navigate).not.toHaveBeenCalledWith(expect.objectContaining({ to: "/checkout" }));
    expect(screen.queryByDisplayValue("이전 계정 이름")).not.toBeInTheDocument();
  });
  it("does not offer slots or a submit path if occupancy lookup fails", async () => {
    await setup(true);
    expect(await screen.findByText(/예약된 시간을 확인하지 못했습니다/)).toBeInTheDocument();
    expect(screen.queryByTestId("slot-10:30")).not.toBeInTheDocument();
    expect(signals.insert).not.toHaveBeenCalled();
  });
});
