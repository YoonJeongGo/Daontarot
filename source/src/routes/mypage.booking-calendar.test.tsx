import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { installRouteHarness, makeRouterModule, makeSupabaseClient } from "@/test/route-harness";

vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/components/tarotist-reviews", () => ({ BookingReviewEntry: () => null }));

function booking(id: string, date: string, name: string) {
  return {
    id,
    booking_date: date,
    booking_time: "15:00:00",
    status: "confirmed",
    duration_min: 30,
    party_size: 1,
    price: 30000,
    tarotists: { name, title: "테스트 상담사" },
  };
}

async function mount(client: ReturnType<typeof makeSupabaseClient>) {
  installRouteHarness({ reset: true, auth: { user: { id: "customer-a" } }, supabase: client });
  vi.doMock("@tanstack/react-router", async () => ({
    ...(await makeRouterModule()),
    Link: ({
      to,
      params,
      children,
    }: {
      to: string;
      params?: { bookingId?: string };
      children: React.ReactNode;
    }) => <a href={to.replace("$bookingId", params?.bookingId ?? "")}>{children}</a>,
  }));
  const { Route } = await import("./mypage");
  const Page = Route.options.component!;
  return render(<Page />);
}

afterEach(() => vi.useRealTimers());

it("uses the Korean date in the list and opens bookings by day in the monthly calendar", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-03T15:30:00Z"));
  await mount(
    makeSupabaseClient({
      bookings: {
        list: [
          booking("today-booking", "2026-12-04", "오늘 상담사"),
          booking("yesterday-booking", "2026-12-03", "어제 상담사"),
        ],
      },
    }),
  );

  expect(await screen.findByRole("heading", { name: "예정된 상담 (1)" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "지난 상담" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "월간 달력 보기" }));
  const calendar = screen.getByRole("region", { name: "예약 달력" });
  expect(screen.getByRole("button", { name: "월간 달력 보기", pressed: true })).toBeVisible();
  expect(within(calendar).getByText("오늘 상담사")).toBeVisible();
  expect(within(calendar).getByRole("link", { name: "예약 상세" })).toHaveAttribute(
    "href",
    "/booking/today-booking",
  );

  fireEvent.click(within(calendar).getByRole("button", { name: /12월 3일.*예약 있음/ }));
  expect(within(calendar).getByText("어제 상담사")).toBeVisible();
  expect(within(calendar).queryByText("오늘 상담사")).not.toBeInTheDocument();
  fireEvent.click(within(calendar).getByRole("button", { name: /12월 5일/ }));
  expect(within(calendar).getByText("선택한 날에 예약이 없어요.")).toHaveAttribute(
    "role",
    "status",
  );

  fireEvent.click(screen.getByRole("button", { name: "목록 보기" }));
  expect(screen.getByRole("heading", { name: "예정된 상담 (1)" })).toBeVisible();
});

it("offers to retry a failed own booking read and only then shows the empty state", async () => {
  const client = makeSupabaseClient();
  const original = client.from;
  let attempts = 0;
  vi.spyOn(client, "from").mockImplementation((table) => {
    const query = original(table);
    if (table === "bookings" && ++attempts === 1) {
      query.then = (resolve: (value: unknown) => unknown) =>
        resolve({ data: null, error: { message: "Unavailable" } });
    }
    return query;
  });
  await mount(client);

  expect(await screen.findByText("예약 내역을 불러오지 못했어요.")).toBeVisible();
  expect(screen.queryByText("예정된 상담이 없습니다.")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "예약 내역 다시 불러오기" }));
  expect(await screen.findByText("예정된 상담이 없습니다.")).toBeVisible();
  expect(screen.queryByText("예약 내역을 불러오지 못했어요.")).not.toBeInTheDocument();
  expect(attempts).toBe(2);
});

it("shows a paid instant cancellation without exposing its hold time, preserving the refund link", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-03T15:30:00Z"));
  await mount(
    makeSupabaseClient({
      bookings: {
        list: [
          {
            ...booking("instant-paid", "2026-12-04", "실시간 선생님"),
            is_instant: true,
            payment_environment: "live",
            paid_at: "2026-12-03T15:00:00Z",
            status: "cancelled",
          },
        ],
      },
    }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "월간 달력 보기" }));
  const calendar = within(screen.getByRole("region", { name: "예약 달력" }));
  expect(calendar.getByText(/실시간 상담 · 취소/)).toBeVisible();
  expect(calendar.queryByText(/15:00/)).not.toBeInTheDocument();
  expect(calendar.getByRole("link", { name: "입장·환불 확인" })).toHaveAttribute(
    "href",
    "/consult-room/instant-paid",
  );
});
