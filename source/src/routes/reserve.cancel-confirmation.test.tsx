import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

const cancelCall = vi.hoisted(() => vi.fn());
vi.mock("@/lib/cancel-booking.functions", () => ({ cancelBookingFn: cancelCall }));
vi.mock("@tanstack/react-start", async () => ({
  ...(await vi.importActual<typeof import("@tanstack/react-start")>("@tanstack/react-start")),
  useServerFn: (fn: unknown) => fn,
}));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/lib/use-date-schedule-rules", () => ({
  useDateScheduleRules: () => ({ rules: [], loading: false, error: null }),
}));

const actor = "10000000-0000-4000-8000-000000000001";
const first = {
  id: "30000000-0000-4000-8000-000000000001",
  tarotist_id: "20000000-0000-4000-8000-000000000001",
  booking_date: "2099-05-06",
  booking_time: "10:00:00",
  status: "pending_payment",
  paid_at: null,
  payment_status: "unpaid",
  price: 50000,
  duration_min: 30,
  party_size: 1,
};
const second = { ...first, id: "30000000-0000-4000-8000-000000000002", booking_time: "11:00:00" };

it.each(["successful", "failed"])(
  "requires consent and keeps the chosen cancellation after a %s row refresh",
  async (refresh) => {
    const client = makeSupabaseClient({
      bookings: { list: [first, second], single: { ...second, status: "cancelled" } },
    });
    const readCancelledRow = vi.fn().mockRejectedValue(new Error("row read unavailable"));
    if (refresh === "failed") {
      const from = client.from;
      vi.spyOn(client, "from").mockImplementation((table) => {
        const query = from(table);
        if (table === "bookings") query.maybeSingle = readCancelledRow;
        return query;
      });
    }
    installRouteHarness({
      reset: true,
      auth: { user: { id: actor } },
      supabase: client,
    });
    cancelCall.mockResolvedValue({
      ok: true,
      bookingId: second.id,
      status: "cancelled",
      refundAmount: 0,
      refundPolicy: "not_paid",
      cancelledAt: "2099-05-01T00:00:00Z",
      hoursUntilStart: 120,
      alreadyCancelled: false,
    });

    const { ReservePage } = await import("./reserve");
    render(<ReservePage />);
    const rows = await screen.findAllByTestId("reserve-my-booking");
    const trigger = within(rows[1]).getByRole("button", { name: "취소" });
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/2099-05-06 11:00/)).toBeVisible();
    expect(within(dialog).getByRole("button", { name: "예약 취소" })).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("button", { name: "닫기" }));
    expect(cancelCall).not.toHaveBeenCalled();

    fireEvent.click(trigger);
    const confirm = await screen.findByRole("dialog");
    fireEvent.click(within(confirm).getByRole("checkbox"));
    fireEvent.click(within(confirm).getByRole("button", { name: "예약 취소" }));
    expect(await screen.findByText("예약 취소 완료", {}, { timeout: 5000 })).toBeVisible();
    if (refresh === "failed") expect(readCancelledRow).toHaveBeenCalled();
    expect(cancelCall).toHaveBeenCalledTimes(1);
    expect(cancelCall).toHaveBeenCalledWith({
      data: { bookingId: second.id, expectedActorId: actor },
    });
    fireEvent.click(screen.getByRole("button", { name: "확인" }));
    expect(within(rows[1]).getByText("취소됨")).toBeVisible();
    expect(within(rows[1]).queryByRole("button", { name: "취소" })).not.toBeInTheDocument();
    expect(within(rows[0]).getByText("입금대기")).toBeVisible();
  },
);

function expectUnknownBookingCounts() {
  expect(screen.queryByText("아직 예약이 없어요.")).not.toBeInTheDocument();
  expect(screen.queryByTestId("reserve-unpaid-total")).not.toBeInTheDocument();
  expect(screen.queryByTestId("reserve-paid-total")).not.toBeInTheDocument();
  expect(screen.queryByTestId("reserve-refunded-total")).not.toBeInTheDocument();
}

it.each(["returned error", "rejected request"])(
  "shows pending and retry states for a %s before displaying confirmed booking totals",
  async (failure) => {
    const retryRows = failure === "returned error" ? [] : [first];
    const client = makeSupabaseClient({ bookings: { list: retryRows } });
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const firstRead = pending.then(() => {
      if (failure === "rejected request") throw new Error("offline");
      return { data: null, error: { message: "read unavailable" } };
    });
    const from = client.from;
    let reads = 0;
    vi.spyOn(client, "from").mockImplementation((table) => {
      const query = from(table);
      if (table === "bookings" && ++reads === 1) query.then = firstRead.then.bind(firstRead);
      return query;
    });
    installRouteHarness({ reset: true, auth: { user: { id: actor } }, supabase: client });
    const { ReservePage } = await import("./reserve");
    render(<ReservePage />);
    const list = within(screen.getByTestId("reserve-my-bookings"));
    expect(list.getByRole("status")).toHaveTextContent("예약 내역을 불러오는 중");
    expectUnknownBookingCounts();

    await act(async () => finish());
    expect(await list.findByRole("alert")).toHaveTextContent("예약 내역을 불러오지 못했어요.");
    expectUnknownBookingCounts();
    fireEvent.click(list.getByRole("button", { name: "예약 내역 다시 불러오기" }));
    const unpaid = await screen.findByTestId("reserve-unpaid-total");
    expect(reads).toBe(2);
    expect(list.queryByRole("alert")).not.toBeInTheDocument();
    if (retryRows.length === 0) {
      expect(list.getByText("아직 예약이 없어요.")).toBeVisible();
      expect(unpaid).toHaveTextContent("미결제 0건 · 0원");
    } else {
      expect(list.getByTestId("reserve-my-booking")).toHaveTextContent("2099-05-06 10:00");
      expect(list.queryByText("아직 예약이 없어요.")).not.toBeInTheDocument();
      expect(unpaid).toHaveTextContent("미결제 1건 · 50,000원");
    }
  },
);

it("keeps instant payment, room, and refund actions separate from scheduled cancellation", async () => {
  const instant = { ...first, is_instant: true };
  const paid = { ...instant, payment_status: "paid", paid_at: "2099-05-06T00:59:00Z" };
  installRouteHarness({
    reset: true,
    auth: { user: { id: actor } },
    supabase: makeSupabaseClient({
      bookings: {
        list: [
          instant,
          { ...paid, id: second.id, status: "confirmed" },
          {
            ...paid,
            id: "30000000-0000-4000-8000-000000000003",
            status: "cancelled",
            refund_amount: 50000,
          },
          { ...paid, id: "30000000-0000-4000-8000-000000000004", status: "completed" },
        ],
      },
    }),
  });
  const { ReservePage } = await import("./reserve");
  render(<ReservePage />);
  const [pending, confirmed, cancelled, completed] =
    await screen.findAllByTestId("reserve-my-booking");
  expect(within(pending).getByText("입금 안내 · 보고")).toHaveAttribute("to", "/payments/checkout");
  expect(within(pending).getByText("미입금 취소")).toHaveAttribute("to", "/instant");
  expect(within(confirmed).getByText("상담 채팅방")).toHaveAttribute(
    "to",
    "/consult-room/$bookingId",
  );
  expect(within(cancelled).getByText("입장·환불 확인")).toHaveAttribute(
    "to",
    "/consult-room/$bookingId",
  );
  expect(within(cancelled).getByText("환불 승인 · 송금 대기")).toBeVisible();
  expect(within(completed).getByText("상담 기록")).toHaveAttribute(
    "to",
    "/consultation/$bookingId",
  );
  expect(screen.queryByRole("button", { name: "취소" })).not.toBeInTheDocument();
  expect(screen.getAllByText("이 예약 문의")).toHaveLength(4);
});
