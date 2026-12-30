import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  makeAuthModule,
  makeRouterModule,
  makeSupabaseClient,
  type HarnessAuth,
} from "@/test/route-harness";

const signals = vi.hoisted(() => ({
  save: vi.fn(),
  insert: vi.fn(),
  read: vi.fn(),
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

const actor = "10000000-0000-4000-8000-000000000001";
const counselors = [41000, 62000].map((price, index) => ({
  id: `20000000-0000-4000-8000-00000000000${index + 1}`,
  slug: `synthetic-${index}`,
  name: `합성 상담사 ${index + 1}`,
  title: "합성",
  specialty: "합성",
  years: 1,
  price_30min: price,
}));
const date = "2099-11-05";
const projectedFields =
  "id,user_id,tarotist_id,booking_date,booking_time,duration_min,party_size,price,status,memo,contact_phone".split(
    ",",
  );
function stored(payload: Record<string, unknown>, price = payload.price) {
  return {
    ...Object.fromEntries(projectedFields.map((key) => [key, payload[key]])),
    ...(payload.booking_option_id ? { booking_option_id: payload.booking_option_id } : {}),
    price,
    payment_status: "unpaid",
    payment_environment: "live",
  };
}
async function setup(
  search: Record<string, unknown> = {},
  booked: string[] = [],
  offers?: unknown[],
) {
  vi.resetModules();
  const auth: HarnessAuth = { user: { id: actor } };
  const routeSearch = { tarotistId: counselors[0].id, date, ...search };
  signals.navigate.mockImplementation(
    (options: { to: string; search?: Record<string, unknown> }) => {
      if (options.to === "/consult") {
        for (const key of Object.keys(routeSearch))
          delete (routeSearch as Record<string, unknown>)[key];
        Object.assign(routeSearch, options.search);
      }
    },
  );
  const base = makeSupabaseClient({
    tarotists: {
      list: counselors.map((row, i) => ({ ...row, booking_offer: offers?.[i] ?? null })),
    },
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
    rpc: (name: string, args?: Record<string, unknown>) =>
      name === "get_booked_slots"
        ? Promise.resolve({ data: booked.map((booking_time) => ({ booking_time })), error: null })
        : base.rpc(name, args),
    from: (table: string) => {
      const builder = base.from(table);
      if (table !== "bookings") return builder;
      let payload: Record<string, unknown> | null = null;
      const filters: Record<string, unknown> = {};
      builder.insert = (value: Record<string, unknown>) => {
        payload = value;
        return builder;
      };
      builder.eq = (key: string, value: unknown) => {
        filters[key] = value;
        return builder;
      };
      builder.single = () => signals.insert(payload);
      builder.maybeSingle = () => signals.read(filters);
      return builder;
    },
  };
  vi.doMock("@/lib/auth", () => ({ useAuth: () => makeAuthModule(auth).useAuth() }));
  vi.doMock("@/integrations/supabase/client", () => ({ supabase: client }));
  vi.doMock("@tanstack/react-router", async () => ({
    ...(await makeRouterModule(routeSearch)),
    useNavigate: () => signals.navigate,
  }));
  const { ConsultPage } = await import("./consult");
  const view = render(<ConsultPage />);
  await screen.findByTestId("slot-10:00");
  return { auth, view, ConsultPage, routeSearch };
}
const party = (count: number) =>
  within(screen.getByRole("group", { name: "상담 인원" })).getByRole("button", {
    name: `${count}명`,
  });
async function selectTime() {
  fireEvent.click(await screen.findByTestId("slot-10:30"));
  return screen.getByRole("button", { name: "예약 접수하기" });
}
beforeEach(() => {
  vi.resetAllMocks();
  window.history.replaceState({}, "", "/");
  localStorage.clear();
  signals.save.mockResolvedValue({ ok: true });
  signals.read.mockResolvedValue({ data: null, error: null });
  signals.insert.mockImplementation(async (payload) => ({ data: stored(payload), error: null }));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState({}, "", "/");
  localStorage.clear();
});

describe("consult party size and frozen booking request", () => {
  it("requires a party allowed by the chosen counselor and sends only their published option", async () => {
    const first = "33000000-0000-4000-8000-000000000001";
    const second = "33000000-0000-4000-8000-000000000002";
    await setup(
      { partySize: 3 },
      [],
      [
        { id: first, partySizes: [1, 3] },
        { id: second, partySizes: [1, 2] },
      ],
    );
    expect(party(3)).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: /합성 상담사 2 타로/ }));
    expect(
      within(screen.getByRole("group", { name: "상담 인원" })).queryByRole("button", {
        name: "3명",
      }),
    ).toBeNull();
    await screen.findByText("상담 인원을 다시 선택해 주세요.");
    fireEvent.click(party(2));
    await selectTime();
    expect(screen.getAllByText(/124,000원/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "예약 접수하기" }));
    await waitFor(() => expect(signals.success).toHaveBeenCalled());
    expect(signals.insert).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        tarotist_id: counselors[1].id,
        booking_option_id: second,
        party_size: 2,
        duration_min: 30,
        price: 124000,
      }),
    );
  });
  it("does not offer a stale guest party or accept a reservation when the counselor closed intake", async () => {
    await setup({ partySize: 3 }, [], [{ id: null, partySizes: [] }]);
    await screen.findByText("현재 예약을 접수하지 않습니다.");
    expect(
      within(screen.getByRole("group", { name: "상담 인원" })).queryAllByRole("button"),
    ).toHaveLength(0);
    expect(await selectTime()).toBeDisabled();
    expect(signals.insert).not.toHaveBeenCalled();
  });
  it("defaults only an omitted party size to one and submits one pending 30-minute booking", async () => {
    await setup();
    expect(party(1)).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(await selectTime());
    await waitFor(() => expect(signals.success).toHaveBeenCalled());
    expect(signals.insert).toHaveBeenCalledTimes(1);
    const payload = signals.insert.mock.calls[0][0];
    expect(payload).toMatchObject({
      user_id: actor,
      tarotist_id: counselors[0].id,
      booking_date: date,
      booking_time: "10:30",
      party_size: 1,
      duration_min: 30,
      price: 41000,
      status: "pending_payment",
      payment_method: "bank_transfer",
    });
    expect(signals.navigate).toHaveBeenCalledWith({
      to: "/checkout",
      search: { bookingId: payload.id },
    });
  });
  it("recalculates for three people without losing the chosen date/time and keeps public return fields", async () => {
    const { routeSearch } = await setup();
    await selectTime();
    fireEvent.click(party(3));
    await waitFor(() => expect(party(3)).toHaveAttribute("aria-pressed", "true"));
    expect(screen.getAllByText(/123,000원/).length).toBeGreaterThan(0);
    expect(routeSearch).toMatchObject({
      tarotistId: counselors[0].id,
      date,
      time: "10:30",
      partySize: 3,
    });
    expect(screen.getByRole("link", { name: "선생님 상세" }).getAttribute("href")).toContain(
      "partySize=3",
    );
    fireEvent.click(screen.getByRole("button", { name: "예약 접수하기" }));
    await waitFor(() => expect(signals.insert).toHaveBeenCalledTimes(1));
    expect(signals.insert.mock.calls[0][0]).toMatchObject({
      party_size: 3,
      price: 123000,
      booking_date: date,
      booking_time: "10:30",
      duration_min: 30,
    });
  });
  it("never substitutes a different start time if the requested time is outside the schedule", async () => {
    await setup({ partySize: 1, time: "08:30" });
    const ten = await screen.findByTestId("slot-10:00");
    expect(ten).toHaveAttribute("aria-pressed", "false");
    const submit = screen.getByRole("button", { name: "예약 접수하기" });
    expect(submit).toBeDisabled();
    expect(screen.getByText(/선택한 시간은 예약할 수 없습니다/)).toBeVisible();
    fireEvent.click(ten);
    expect(ten).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(submit).toBeEnabled());
    expect(signals.insert).not.toHaveBeenCalled();
  });

  it("keeps three people after login when the prefilled time is occupied and requires another available time", async () => {
    const { routeSearch } = await setup({ partySize: 3, time: "10:30" }, ["10:30"]);
    expect(party(3)).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByTestId("slot-10:30")).not.toBeInTheDocument();
    const submit = screen.getByRole("button", { name: "예약 접수하기" });
    expect(submit).toBeDisabled();
    expect(
      await screen.findByText("선택한 시간은 예약할 수 없습니다. 다른 시간을 선택해 주세요."),
    ).toBeInTheDocument();
    fireEvent.click(submit);
    expect(signals.insert).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("slot-11:00"));
    await waitFor(() => expect(submit).toBeEnabled());
    expect(routeSearch).toMatchObject({ partySize: 3, date, time: "11:00" });
    expect(party(3)).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(submit);
    await waitFor(() => expect(signals.success).toHaveBeenCalled());
    expect(signals.insert).toHaveBeenCalledTimes(1);
    expect(signals.insert.mock.calls[0][0]).toMatchObject({
      party_size: 3,
      booking_date: date,
      booking_time: "11:00",
      duration_min: 30,
      price: 123000,
    });
  });
  it.each([0, 7, "1.5", ["1", "2"]])(
    "requires an explicit valid selection for invalid party input %j",
    async (partySize) => {
      await setup({ partySize });
      expect(screen.getByRole("alert")).toHaveTextContent("상담 인원을 다시 선택해 주세요.");
      for (const count of [1, 2, 3, 4, 5, 6])
        expect(party(count)).toHaveAttribute("aria-pressed", "false");
      const submit = await selectTime();
      expect(submit).toBeDisabled();
      fireEvent.click(submit);
      expect(signals.insert).not.toHaveBeenCalled();
      fireEvent.click(party(6));
      await waitFor(() => expect(submit).toBeEnabled());
      expect(screen.queryByText("상담 인원을 다시 선택해 주세요.")).not.toBeInTheDocument();
      expect(screen.getAllByText(/246,000원/).length).toBeGreaterThan(0);
    },
  );
  it("uses the newly selected counselor's base price and preserves the selected party count", async () => {
    await setup({ partySize: 3 });
    fireEvent.click(screen.getByRole("button", { name: /합성 상담사 2/ }));
    await waitFor(() => expect(screen.getAllByText(/186,000원/).length).toBeGreaterThan(0));
    expect(party(3)).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(await selectTime());
    await waitFor(() => expect(signals.insert).toHaveBeenCalledTimes(1));
    expect(signals.insert.mock.calls[0][0]).toMatchObject({
      tarotist_id: counselors[1].id,
      party_size: 3,
      price: 186000,
    });
  });
  it("locks unknown input and queries or retries exactly the same UUID and payload", async () => {
    let finish!: (value: unknown) => void;
    signals.insert.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await setup({ partySize: 3 });
    const submit = await selectTime();
    fireEvent.change(screen.getByLabelText("상담받고 싶은 내용"), {
      target: { value: "남겨 둔 상담 내용" },
    });
    fireEvent.click(submit);
    fireEvent.click(submit);
    await waitFor(() => expect(signals.insert).toHaveBeenCalledTimes(1));
    const original = signals.insert.mock.calls[0][0];
    await act(async () => {
      finish({ data: null, error: new Error("network result missing") });
    });
    const check = await screen.findByRole("button", { name: "접수 결과 확인" });
    expect(party(1)).toBeDisabled();
    expect(screen.getByLabelText("상담받고 싶은 내용")).toBeDisabled();
    expect(screen.getByLabelText("상담받고 싶은 내용")).toHaveValue("남겨 둔 상담 내용");
    fireEvent.click(check);
    await waitFor(() => expect(signals.read).toHaveBeenCalledTimes(2));
    expect(signals.insert).toHaveBeenCalledTimes(1);
    expect(signals.read).toHaveBeenLastCalledWith({ id: original.id, user_id: actor });
    const retry = screen.getByRole("button", { name: "같은 예약 다시 접수" });
    await waitFor(() => expect(retry).toBeEnabled());
    fireEvent.click(retry);
    fireEvent.click(retry);
    await waitFor(() => expect(signals.success).toHaveBeenCalled());
    expect(signals.insert).toHaveBeenCalledTimes(2);
    expect(signals.insert.mock.calls[1][0]).toEqual(original);
    expect(signals.navigate).toHaveBeenCalledWith({
      to: "/checkout",
      search: { bookingId: original.id },
    });
  });
  it("keeps the form editable after a confirmed slot rejection and keeps the user's input", async () => {
    signals.insert.mockResolvedValueOnce({
      data: null,
      error: { code: "23P01", message: "slot overlap" },
    });
    await setup({ partySize: 3 });
    const submit = await selectTime();
    fireEvent.change(screen.getByLabelText("상담받고 싶은 내용"), {
      target: { value: "보존할 내용" },
    });
    fireEvent.click(submit);
    await waitFor(() =>
      expect(signals.error).toHaveBeenCalledWith("선택한 시간을 다시 확인해주세요."),
    );
    expect(party(6)).toBeEnabled();
    expect(screen.getByLabelText("상담받고 싶은 내용")).toHaveValue("보존할 내용");
    expect(screen.queryByRole("button", { name: "같은 예약 다시 접수" })).not.toBeInTheDocument();
    expect(signals.navigate).not.toHaveBeenCalledWith(expect.objectContaining({ to: "/checkout" }));
  });
  it("shows a changed server amount and uses the stored booking ID for checkout", async () => {
    signals.insert.mockImplementationOnce(async (payload) => ({
      data: stored(payload, 135000),
      error: null,
    }));
    await setup({ partySize: 3 });
    fireEvent.click(await selectTime());
    await waitFor(() =>
      expect(signals.info).toHaveBeenCalledWith("저장된 예약 금액은 135,000원입니다."),
    );
    expect(signals.insert.mock.calls[0][0].price).toBe(123000);
    expect(signals.navigate).toHaveBeenCalledWith({
      to: "/checkout",
      search: { bookingId: signals.insert.mock.calls[0][0].id },
    });
  });
  it("discards an old actor's delayed success without checkout or a success notice", async () => {
    let finish!: (value: unknown) => void;
    signals.insert.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const { auth, view, ConsultPage } = await setup({ partySize: 3 });
    fireEvent.click(await selectTime());
    await waitFor(() => expect(signals.insert).toHaveBeenCalledTimes(1));
    const original = signals.insert.mock.calls[0][0];
    auth.user = { id: "10000000-0000-4000-8000-000000000002" };
    view.rerender(<ConsultPage />);
    await act(async () => {
      finish({ data: stored(original), error: null });
    });
    expect(signals.success).not.toHaveBeenCalled();
    expect(signals.navigate).not.toHaveBeenCalledWith(expect.objectContaining({ to: "/checkout" }));
    expect(screen.queryByRole("button", { name: "접수 결과 확인" })).not.toBeInTheDocument();
  });
});
