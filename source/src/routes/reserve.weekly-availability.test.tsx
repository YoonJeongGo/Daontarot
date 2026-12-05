import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { parseReserveSearch } from "@/lib/consult-navigation";
import {
  installRouteHarness,
  makeRouterModule,
  makeSupabaseClient,
  type HarnessAuth,
} from "@/test/route-harness";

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

it("announces the counselor and time selected with the keyboard", async () => {
  const keyboard = userEvent.setup();
  installRouteHarness({
    reset: true,
    auth: { user: null },
    supabase: makeSupabaseClient({
      tarotists: {
        list: [
          { id: counselor, name: "다온", price_30min: 50000 },
          { id: "20000000-0000-4000-8000-000000000002", name: "두 번째", price_30min: 50000 },
        ],
      },
      tarotist_availability: { list: [{ ...row, end_time: "11:00" }] },
    }),
  });
  const { ReservePage } = await import("./reserve");
  render(<ReservePage selection={{ tarotistId: counselor, date, time: "10:00" }} />);

  expect(await screen.findByRole("button", { name: /다온/, pressed: true })).toBeVisible();
  const other = screen.getByRole("button", { name: /두 번째/, pressed: false });
  other.focus();
  await keyboard.keyboard("{Enter}");
  expect(screen.getByRole("button", { name: /두 번째/, pressed: true })).toBe(other);
  expect(screen.getByRole("button", { name: /다온/, pressed: false })).toBeVisible();

  const later = await screen.findByRole("button", { name: "10:30", pressed: false });
  later.focus();
  await keyboard.keyboard("[Space]");
  expect(screen.getByRole("button", { name: "10:30", pressed: true })).toBe(later);
  expect(screen.getByRole("button", { name: "10:00", pressed: false })).toBeVisible();
});

it("collects contact only after sign-in and restores the guest's booking selection", async () => {
  const selection = { tarotistId: counselor, date, time: "10:00", partySize: 2 };
  const auth: HarnessAuth = { user: null };
  const client = makeSupabaseClient({
    tarotists: { list: [{ id: counselor, name: "다온", price_30min: 50000 }] },
    tarotist_availability: { list: [row] },
    profiles: { single: { phone: "010-1111-1111" } },
  });
  const from = vi.spyOn(client, "from");
  installRouteHarness({ reset: true, auth, supabase: client });
  vi.doMock("@tanstack/react-router", async () => {
    const router = await makeRouterModule();
    return {
      ...router,
      Link: ({
        children,
        to,
        search,
      }: {
        children: React.ReactNode;
        to: string;
        search: Record<string, unknown>;
      }) => <a href={to + router.defaultStringifySearch(search ?? {})}>{children}</a>,
    };
  });
  const { ReservePage } = await import("./reserve");
  const view = render(<ReservePage selection={selection} />);
  expect(await screen.findByText(/다온 · 2099-01-05 10:00 · 30분 · 2명/)).toBeVisible();
  expect(screen.queryByRole("textbox", { name: "예약자 연락처" })).not.toBeInTheDocument();
  expect(screen.getByText("연락처는 로그인 후 입력해 주세요.")).toBeVisible();
  expect(from).not.toHaveBeenCalledWith("profiles");
  const login = screen.getByRole("link", { name: "로그인하고 예약하기" });
  const origin = "https://local.invalid";
  const loginUrl = new URL(login.getAttribute("href")!, origin);
  expect(loginUrl.pathname).toBe("/login");
  const returnUrl = new URL(loginUrl.searchParams.get("redirectTo")!, origin);
  expect(returnUrl.pathname).toBe("/reserve");
  const returnedSelection = parseReserveSearch(
    Object.fromEntries(returnUrl.searchParams),
    returnUrl.search,
  );
  expect(returnedSelection).toEqual(selection);

  auth.user = { id: "10000000-0000-4000-8000-000000000001" };
  view.rerender(<ReservePage selection={returnedSelection} />);
  expect(await screen.findByText(/다온 · 2099-01-05 10:00 · 30분 · 2명/)).toBeVisible();
  expect(screen.getByRole("textbox", { name: "예약자 연락처" })).toHaveValue("010-1111-1111");
});
