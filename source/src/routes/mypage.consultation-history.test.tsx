import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { installRouteHarness, makeSupabaseClient, makeRouterModule } from "@/test/route-harness";

it("keeps a completed consultation reachable from the customer's booking history", async () => {
  installRouteHarness({
    auth: { user: { id: "customer-a" } },
    supabase: makeSupabaseClient({
      bookings: {
        list: [
          {
            id: "completed-booking",
            tarotist_id: "20000000-0000-4000-8000-000000000001",
            booking_date: "2026-10-01",
            booking_time: "10:00",
            status: "completed",
            paid_at: "2026-09-30T12:00:00Z",
            price: 30000,
            tarotists: { name: "합성 상담사", title: "테스트" },
          },
        ],
      },
      profiles: { single: { display_name: "합성 고객", avatar_url: null } },
      app_settings: { list: [] },
      user_roles: { list: [] },
      notifications: { list: [] },
    }),
  });
  vi.doMock("@tanstack/react-router", async () => ({
    ...(await makeRouterModule()),
    Link: ({
      to,
      params,
      search,
      children,
    }: {
      to: string;
      params?: { bookingId?: string };
      search?: Record<string, string>;
      children: React.ReactNode;
    }) => (
      <a
        href={
          to.replace("$bookingId", params?.bookingId ?? "") +
          (search ? `?${new URLSearchParams(search)}` : "")
        }
      >
        {children}
      </a>
    ),
  }));
  const { Route } = await import("./mypage");
  const Component = Route.options.component!;
  render(<Component />);
  expect(await screen.findByRole("link", { name: "상담 기록" })).toHaveAttribute(
    "href",
    "/consultation/completed-booking",
  );
  expect(screen.getByRole("link", { name: "같은 선생님에게 다시 예약" })).toHaveAttribute(
    "href",
    "/consult?tarotistId=20000000-0000-4000-8000-000000000001",
  );
});
