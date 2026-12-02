import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { installRouteHarness, makeSupabaseClient } from "@/test/route-harness";
const tarotist = {
  id: "20000000-0000-4000-8000-000000000001",
  slug: "fixture",
  name: "합성 상담사",
  title: "테스트",
  specialty: "테스트",
  years: 1,
  rating: 0,
  reviews_count: 0,
  price_30min: 50000,
};
const weekly = Array.from({ length: 7 }, (_, day_of_week) => ({
  day_of_week,
  start_time: "09:00",
  end_time: "12:00",
  slot_duration_min: 30,
}));
const rule = (
  date: string,
  kind: string,
  start: string | null = null,
  end: string | null = null,
) => ({
  tarotist_id: tarotist.id,
  schedule_date: date,
  kind,
  start_time: start,
  end_time: end,
  slot_duration_min: 30,
  is_active: true,
  reason: "고객에게 노출하면 안 되는 내부 사유",
});
beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date("2026-06-03T00:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});
describe("customer date-specific availability", () => {
  it("keeps a closed URL prefill inside the rolling week and clears it without another rule fetch", async () => {
    vi.setSystemTime(new Date("2026-10-30T15:10:00Z"));
    const base = makeSupabaseClient({
      tarotists: { list: [tarotist] },
      tarotist_availability: { list: weekly },
      tarotist_schedule_exceptions: { list: [rule("2026-11-03", "closed")] },
    });
    const ranges: Record<string, unknown>[] = [];
    installRouteHarness({
      reset: true,
      search: { tarotistId: tarotist.id, date: "2026-11-03", time: "10:00" },
      auth: { user: null },
      supabase: {
        ...base,
        rpc: async (fn: string, params?: Record<string, unknown>) => {
          if (fn === "get_tarotist_date_availability_range") ranges.push(params ?? {});
          return base.rpc(fn, params);
        },
      },
    });
    const { ConsultPage } = await import("./consult");
    render(<ConsultPage />);
    const grid = await screen.findByTestId("consult-date-grid");
    await waitFor(() =>
      expect(grid.querySelectorAll("button")[3]).toHaveAttribute(
        "title",
        "이 날짜는 상담 가능한 시간이 없습니다",
      ),
    );
    expect(grid.querySelectorAll("button")[0]).toHaveTextContent("31");
    expect(grid.querySelectorAll("button")[3]).toHaveTextContent("3");
    expect(grid.querySelectorAll("button")[3]).toBeDisabled();
    expect(grid.querySelectorAll("button.bg-gold\\/15")).toHaveLength(0);
    expect(screen.queryByTestId("slot-10:00")).not.toBeInTheDocument();
    expect(ranges).toEqual([{ _tarotist_id: tarotist.id, _from: "2026-10-31", _to: "2026-11-06" }]);
  });
  it("keeps calendar dates disabled until the actual pending rules resolve", async () => {
    const base = makeSupabaseClient({
      tarotists: { list: [tarotist] },
      tarotist_availability: { list: weekly },
    });
    let release: (() => void) | undefined;
    installRouteHarness({
      reset: true,
      auth: { user: null },
      supabase: {
        ...base,
        rpc: async (fn: string, params?: Record<string, unknown>) =>
          fn === "get_tarotist_date_availability_range"
            ? new Promise<{ data: unknown[]; error: null }>((resolve) => {
                release = () => resolve({ data: [], error: null });
              })
            : base.rpc(fn, params),
      },
    });
    const { ConsultPage } = await import("./consult");
    render(
      <ConsultPage initialSelectedTarotistId={tarotist.id} initialSelectedDate="2026-06-04" />,
    );
    const grid = await screen.findByTestId("consult-date-grid");
    expect(release).toBeTypeOf("function");
    for (const button of grid.querySelectorAll("button")) {
      expect(button).toBeDisabled();
      expect(button).toHaveAttribute("title", "일정을 확인하고 있어요");
    }
    expect(screen.queryByTestId("slot-10:00")).not.toBeInTheDocument();
    await act(async () => release?.());
    expect(await screen.findByTestId("slot-10:00")).toBeEnabled();
    expect(grid.querySelectorAll("button")[1]).toBeEnabled();
  });
  it("disables a closure and uses date override/partial block in both slots and hours summary", async () => {
    installRouteHarness({
      reset: true,
      auth: { user: null },
      supabase: makeSupabaseClient({
        tarotists: { list: [tarotist] },
        tarotist_availability: { list: weekly },
        tarotist_schedule_exceptions: {
          list: [
            rule("2026-06-04", "closed"),
            rule("2026-06-05", "override", "18:00", "21:00"),
            rule("2026-06-05", "blocked", "19:00", "20:00"),
          ],
        },
      }),
    });
    const { ConsultPage } = await import("./consult");
    render(
      <ConsultPage initialSelectedTarotistId={tarotist.id} initialSelectedDate="2026-06-05" />,
    );
    expect(await screen.findByTestId("slot-18:00")).toBeEnabled();
    expect(screen.queryByTestId("slot-19:00")).not.toBeInTheDocument();
    expect(screen.queryByTestId("slot-09:00")).not.toBeInTheDocument();
    const buttons = screen.getByTestId("consult-date-grid").querySelectorAll("button");
    expect(buttons[1]).toBeDisabled();
    expect(screen.getByTestId("consult-business-hours-summary")).toHaveTextContent("18:00–19:00");
    expect(screen.getByTestId("consult-business-hours-summary")).toHaveTextContent("20:00–21:00");
    expect(screen.queryByText(/고객에게 노출하면 안/)).not.toBeInTheDocument();
  });
  it("does not fall back to weekly slots on RPC failure and supports explicit retry", async () => {
    const base = makeSupabaseClient({
      tarotists: { list: [tarotist] },
      tarotist_availability: { list: weekly },
    });
    let fail = true;
    installRouteHarness({
      reset: true,
      auth: { user: null },
      supabase: {
        ...base,
        rpc: async (fn: string, params?: Record<string, unknown>) =>
          fn === "get_tarotist_date_availability_range" && fail
            ? { data: null, error: { message: "missing migration" } }
            : base.rpc(fn, params),
      },
    });
    const { ConsultPage } = await import("./consult");
    render(
      <ConsultPage initialSelectedTarotistId={tarotist.id} initialSelectedDate="2026-06-04" />,
    );
    await screen.findByText(/날짜별 일정을 확인하지 못했습니다/);
    expect(screen.queryByTestId("slot-10:00")).not.toBeInTheDocument();
    for (const button of screen.getByTestId("consult-date-grid").querySelectorAll("button")) {
      expect(button).toBeDisabled();
      expect(button).toHaveAttribute("title", "일정을 다시 확인해주세요");
    }
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "다시 확인" }));
    await waitFor(() => expect(screen.getByTestId("slot-10:00")).toBeEnabled());
    expect(screen.getByTestId("consult-date-grid").querySelectorAll("button")[1]).toBeEnabled();
  });
  it("allows an override on a normally closed weekday", async () => {
    installRouteHarness({
      reset: true,
      auth: { user: null },
      supabase: makeSupabaseClient({
        tarotists: { list: [tarotist] },
        tarotist_availability: { list: [] },
        tarotist_schedule_exceptions: { list: [rule("2026-06-04", "override", "14:00", "15:00")] },
      }),
    });
    const { ConsultPage } = await import("./consult");
    render(
      <ConsultPage initialSelectedTarotistId={tarotist.id} initialSelectedDate="2026-06-04" />,
    );
    expect(await screen.findByTestId("slot-14:00")).toBeEnabled();
    expect(screen.getByTestId("consult-date-grid").querySelectorAll("button")[1]).toBeEnabled();
    expect(screen.queryByTestId("consult-no-availability-notice")).not.toBeInTheDocument();
  });
  it("explains a guarded new-booking denial without exposing an internal reason", async () => {
    const base = makeSupabaseClient({
      tarotists: { list: [tarotist] },
      tarotist_availability: { list: weekly },
    });
    installRouteHarness({
      reset: true,
      auth: { user: { id: "10000000-0000-4000-8000-000000000001" } },
      supabase: {
        ...base,
        from: (table: string) => {
          const builder = base.from(table);
          if (table === "bookings")
            builder.single = async () => ({
              data: null,
              error: {
                code: "42501",
                message: "이 상담사에게 신규 예약을 할 수 없습니다. 문의 경로를 확인해주세요.",
                details: "PRIVATE_REASON_MUST_NOT_APPEAR",
              },
            });
          return builder;
        },
      },
    });
    const { ConsultPage } = await import("./consult");
    render(
      <ConsultPage initialSelectedTarotistId={tarotist.id} initialSelectedDate="2026-06-04" />,
    );
    fireEvent.click(await screen.findByTestId("slot-10:00"));
    const submit = screen.getByRole("button", { name: /예약 접수하기/ });
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    expect(
      await screen.findByText(/이 상담사에게 신규 예약을 할 수 없습니다. 기존 예약/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/PRIVATE_REASON_MUST_NOT_APPEAR/)).not.toBeInTheDocument();
    expect(screen.queryByText("4.9")).not.toBeInTheDocument();
  });
});
