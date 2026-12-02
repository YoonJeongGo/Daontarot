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
      children,
    }: {
      to: string;
      params?: { bookingId?: string };
      children: React.ReactNode;
    }) => <a href={to.replace("$bookingId", params?.bookingId ?? "")}>{children}</a>,
  }));
  const { Route } = await import("./mypage");
  const Component = Route.options.component!;
  render(<Component />);
  expect(await screen.findByRole("link", { name: "상담 기록" })).toHaveAttribute(
    "href",
    "/consultation/completed-booking",
  );
});
