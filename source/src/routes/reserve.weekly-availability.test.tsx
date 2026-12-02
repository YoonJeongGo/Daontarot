import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

vi.mock("@tanstack/react-start", async () => ({
  ...(await vi.importActual<typeof import("@tanstack/react-start")>("@tanstack/react-start")),
  useServerFn: (fn: unknown) => fn,
}));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));

const date = "2099-01-05";
const counselor = "20000000-0000-4000-8000-000000000001";
const day = new Date(date + "T00:00:00Z").getUTCDay();
const row = { day_of_week: day, start_time: "10:00", end_time: "10:30", slot_duration_min: 30 };

it("shows a weekly read failure, then restores the chosen time after retry", async () => {
  const client = makeSupabaseClient({
    tarotists: { list: [{ id: counselor, name: "다온", price_30min: 50000 }] },
    tarotist_availability: { list: [row] },
    tarotist_schedule_exceptions: {
      list: [{ ...row, schedule_date: date, kind: "override", is_active: true }],
    },
  });
  const original = client.from;
  let attempts = 0;
  vi.spyOn(client, "from").mockImplementation((table) => {
    if (table !== "tarotist_availability" || ++attempts > 1) return original(table);
    const query = original(table);
    query.then = (resolve: (value: unknown) => unknown) =>
      resolve({ data: null, error: { message: "weekly fixture offline" } });
    return query;
  });
  installRouteHarness({ reset: true, auth: { user: null }, supabase: client });
  const { ReservePage } = await import("./reserve");
  render(<ReservePage selection={{ tarotistId: counselor, date, time: "10:00" }} />);
  const retry = await screen.findByRole("button", { name: "주간 일정 다시 확인" });
  expect(screen.queryByText("이 날은 상담 가능한 시간이 없어요.")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "10:00" })).not.toBeInTheDocument();
  fireEvent.click(retry);
  expect(await screen.findByRole("button", { name: "10:00" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "주간 일정 다시 확인" })).not.toBeInTheDocument();
  expect(screen.getByText(/다온 · 2099-01-05 10:00 ·/)).toBeVisible();
});

it("reports a genuinely empty day only after the selected counselor's schedule is read", async () => {
  installRouteHarness({
    reset: true,
    auth: { user: null },
    supabase: makeSupabaseClient({
      tarotists: { list: [{ id: counselor, name: "다온", price_30min: 50000 }] },
      tarotist_availability: { list: [] },
    }),
  });
  const { ReservePage } = await import("./reserve");
  render(<ReservePage selection={{ tarotistId: counselor, date }} />);
  expect(await screen.findByText("이 날은 상담 가능한 시간이 없어요.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "주간 일정 다시 확인" })).not.toBeInTheDocument();
});
