import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";

const counselor = {
  id: "20000000-0000-4000-8000-000000000001",
  name: "합성 상담사",
  price_30min: 50_000,
};
const availability = Array.from({ length: 7 }, (_, day_of_week) => ({
  day_of_week,
  start_time: "09:00",
  end_time: "12:00",
  slot_duration_min: 30,
}));
const closed = {
  schedule_date: "2028-01-03",
  kind: "closed",
  start_time: null,
  end_time: null,
  slot_duration_min: 30,
};

async function openCalendar(failJanuary = false) {
  const ranges: Array<[string, string]> = [];
  const base = makeSupabaseClient({
    tarotists: { list: [counselor] },
    tarotist_availability: { list: availability },
    tarotist_schedule_exceptions: { list: [closed] },
  });
  installRouteHarness({
    reset: true,
    search: { tarotistId: counselor.id, date: "2027-12-30", time: "10:00", partySize: 3 },
    supabase: {
      ...base,
      rpc: async (name: string, args?: Record<string, unknown>) => {
        if (name === "get_tarotist_date_availability_range") {
          ranges.push([String(args?._from), String(args?._to)]);
          if (failJanuary && args?._from === "2028-01-01") {
            failJanuary = false;
            return { data: null, error: { message: "offline" } };
          }
        }
        return base.rpc(name, args);
      },
    },
  });
  const { ConsultPage } = await import("./consult");
  render(<ConsultPage />);
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "로그인 후 예약 접수하기" })).toBeEnabled(),
  );
  return { grid: screen.getByTestId("consult-date-grid"), ranges };
}

const day = (grid: HTMLElement, date: string) => {
  const button = grid.querySelector<HTMLButtonElement>(`button[data-date="${date}"]`);
  expect(button).not.toBeNull();
  return button!;
};
describe("주 예약 월별 날짜 탐색", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2027-12-28T09:00:00+09:00"));
  });
  afterEach(() => vi.useRealTimers());

  it("lets guests review the selection without collecting text that login would discard", async () => {
    const { grid } = await openCalendar();
    expect(screen.queryByLabelText("상담받고 싶은 내용")).toBeNull();
    expect(screen.queryByLabelText("이름 (선택)")).toBeNull();
    expect(
      screen.getByRole("button", { name: "로그인 후 예약 접수하기" }),
    ).toHaveAccessibleDescription(/로그인 후 선택한 조건/);
    expect(day(grid, "2027-12-30")).toHaveAccessibleName("2027년 12월 30일 목요일");
    expect(screen.getByTestId("slot-10:00")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "3 내용 확인" }));
    expect(screen.getByRole("heading", { name: "3 예약 내용 확인" })).toHaveFocus();
  });

  it("attaches range feedback to both fields and removes the warning on reset", async () => {
    await openCalendar();
    const from = screen.getByLabelText("몇 시부터");
    const to = screen.getByLabelText("몇 시까지");
    fireEvent.change(from, { target: { value: "11:00" } });
    fireEvent.change(to, { target: { value: "09:00" } });
    for (const input of [from, to]) {
      expect(input).toHaveAttribute("aria-invalid", "true");
      expect(input).toHaveAccessibleDescription(/예약 가능한 시간을 모두/);
    }
    fireEvent.click(screen.getByRole("button", { name: "시간 필터 초기화" }));
    expect(from).toHaveValue("");
    expect(to).toHaveValue("");
    expect(screen.queryByTestId("consult-time-range-invalid")).toBeNull();
    expect(screen.queryByRole("button", { name: "로그인 후 예약 접수하기" })).toBeNull();
  });

  it("keeps the chosen slot and party while browsing; resolves closed dates, a leap February and the newly selected day", async () => {
    const { grid, ranges } = await openCalendar();
    expect(within(grid).getAllByRole("button")).toHaveLength(7);
    fireEvent.click(screen.getByRole("button", { name: /^월간$/ }));
    await waitFor(() => expect(day(grid, "2027-12-30")).toBeEnabled());
    expect(day(grid, "2027-12-30")).toHaveAttribute("aria-pressed", "true");
    expect(day(grid, "2027-12-01")).toBeDisabled();
    expect(screen.getByRole("button", { name: "이전 달" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "다음 달" }));
    await waitFor(() => expect(day(grid, "2028-01-02")).toBeEnabled());
    expect(day(grid, "2028-01-03")).toBeDisabled();
    expect(within(grid).getAllByRole("button")).toHaveLength(31);
    expect(screen.getByText(/12\/30 10:00/)).toBeVisible();
    expect(screen.getByRole("button", { name: "3명" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "로그인 후 예약 접수하기" })).toBeEnabled();
    expect(ranges).toContainEqual(["2028-01-01", "2028-01-31"]);
    expect(ranges).toContainEqual(["2027-12-30", "2027-12-30"]);
    fireEvent.click(screen.getByRole("button", { name: "다음 달" }));
    await waitFor(() => expect(day(grid, "2028-02-29")).toBeEnabled());
    expect(within(grid).getAllByRole("button")).toHaveLength(29);
    expect(ranges).toContainEqual(["2028-02-01", "2028-02-29"]);
    fireEvent.click(day(grid, "2028-02-29"));
    expect(
      screen.queryByRole("button", { name: "로그인 후 예약 접수하기" }),
    ).not.toBeInTheDocument();
    fireEvent.click(await screen.findByTestId("slot-09:30"));
    expect(screen.getByText(/2\/29 09:30/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /^주간$/ }));
    await waitFor(() => expect(day(grid, "2028-02-29")).toHaveAttribute("aria-pressed", "true"));
    expect(within(grid).getAllByRole("button")).toHaveLength(7);
    expect(screen.getByText(/2\/29 09:30/)).toBeVisible();
  });

  it("disables the unverified month after a range error and retries without losing the previous selection", async () => {
    const { grid } = await openCalendar(true);
    fireEvent.click(screen.getByRole("button", { name: /^월간$/ }));
    fireEvent.click(screen.getByRole("button", { name: "다음 달" }));
    const retry = await screen.findByRole("button", { name: "다시 확인" });
    for (const button of within(grid).getAllByRole("button")) expect(button).toBeDisabled();
    expect(screen.getByText(/12\/30 10:00/)).toBeVisible();
    expect(screen.getByRole("button", { name: "로그인 후 예약 접수하기" })).toBeDisabled();
    fireEvent.click(retry);
    await waitFor(() => expect(day(grid, "2028-01-04")).toBeEnabled());
    expect(day(grid, "2028-01-03")).toBeDisabled();
    expect(screen.getByRole("button", { name: "로그인 후 예약 접수하기" })).toBeEnabled();
  });

  it("retains the prefetched date/time while weekly hours are delayed, fail, and then recover", async () => {
    const base = makeSupabaseClient({
      tarotists: { list: [counselor] },
      tarotist_schedule_exceptions: { list: [{ ...closed, schedule_date: "2027-12-20" }] },
    });
    let release!: () => void;
    const weeklyResponse = new Promise<void>((resolve) => {
      release = resolve;
    });
    let weeklyFailed = false;
    const monthlyRead = vi.fn();
    installRouteHarness({
      reset: true,
      search: { tarotistId: counselor.id, date: "2027-12-30", time: "10:00", partySize: 3 },
      supabase: {
        ...base,
        from: (table: string) => {
          const builder = base.from(table);
          if (table === "tarotist_availability") {
            builder.then = (resolve: (response: unknown) => unknown) =>
              weeklyResponse.then(() => {
                if (weeklyFailed) return resolve({ data: availability, error: null });
                weeklyFailed = true;
                return resolve({ data: null, error: { message: "offline" } });
              });
          }
          return builder;
        },
        rpc: async (name, args) => {
          const response = await base.rpc(name, args);
          if (name === "get_tarotist_date_availability_range" && args?._from === "2027-12-01")
            monthlyRead(response.data);
          return response;
        },
      },
    });
    const { ConsultPage } = await import("./consult");
    render(<ConsultPage />);
    fireEvent.click(await screen.findByRole("button", { name: /^월간$/ }));
    await waitFor(() =>
      expect(monthlyRead).toHaveBeenCalledWith([
        expect.objectContaining({
          schedule_date: "2027-12-20",
        }),
      ]),
    );
    const submit = screen.getByRole("button", { name: "로그인 후 예약 접수하기" });
    expect(submit).toBeDisabled();
    expect(screen.getByText(/12\/30 10:00/)).toBeVisible();
    await act(async () => {
      release();
    });
    const retryWeekly = await screen.findByRole("button", { name: "운영시간 다시 확인" });
    expect(submit).toBeDisabled();
    expect(screen.getByText(/12\/30 10:00/)).toBeVisible();
    fireEvent.click(retryWeekly);
    await waitFor(() => expect(submit).toBeEnabled());
    expect(screen.getByText(/12\/30 10:00/)).toBeVisible();
  });
});
