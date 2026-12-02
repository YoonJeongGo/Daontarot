import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
const transport = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: transport.rpc } }));
import { useDateScheduleRules, weekDateRange } from "./use-date-schedule-rules";

type Reply = { data: unknown[] | null; error: { message: string } | null };
let pending: Array<(reply: Reply) => void>;
const closed = (date: string) => ({
  schedule_date: date,
  kind: "closed",
  start_time: null,
  end_time: null,
  slot_duration_min: 30,
});
const finish = async (index: number, data: unknown[] = []) => {
  await act(async () => pending[index]({ data, error: null }));
};
beforeEach(() => {
  pending = [];
  transport.rpc
    .mockReset()
    .mockImplementation(() => new Promise((resolve) => pending.push(resolve)));
});

describe("date schedule effective request window", () => {
  it("preserves closed-day rules when selecting or clearing a date already in the week", async () => {
    const range = weekDateRange(0);
    const rule = closed(range.from);
    const { result, rerender } = renderHook(
      ({ date }: { date: string | null }) => useDateScheduleRules("counselor-a", date),
      { initialProps: { date: range.from as string | null } },
    );
    await finish(0, [rule]);
    await waitFor(() => expect(result.current.loading).toBe(false));
    rerender({ date: range.to });
    expect(result.current.loading).toBe(false);
    expect(result.current.rules).toEqual([rule]);
    rerender({ date: null });
    expect(result.current.loading).toBe(false);
    expect(result.current.rules).toEqual([rule]);
    expect(transport.rpc).toHaveBeenCalledTimes(1);
  });

  it("keeps an in-flight weekly request alive when only the covered selection changes", async () => {
    const range = weekDateRange(0);
    const { result, rerender } = renderHook(
      ({ date }: { date: string | null }) => useDateScheduleRules("counselor-a", date),
      { initialProps: { date: range.from as string | null } },
    );
    rerender({ date: range.to });
    rerender({ date: null });
    expect(transport.rpc).toHaveBeenCalledTimes(1);
    expect(result.current.loading).toBe(true);
    await finish(0, [closed(range.from)]);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.rules).toEqual([closed(range.from)]);
  });

  it("blocks the next week until its response arrives and ignores the older response", async () => {
    const oldRange = weekDateRange(0),
      nextRange = weekDateRange(1);
    const { result, rerender } = renderHook(
      ({ week }) => useDateScheduleRules("counselor-a", null, week),
      {
        initialProps: { week: 0 },
      },
    );
    rerender({ week: 1 });
    expect(transport.rpc).toHaveBeenCalledTimes(2);
    expect(transport.rpc.mock.calls[1][1]).toMatchObject({
      _from: nextRange.from,
      _to: nextRange.to,
    });
    await finish(0, [closed(oldRange.from)]);
    expect(result.current.loading).toBe(true);
    expect(result.current.rules).toEqual([]);
    await finish(1, [closed(nextRange.from)]);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.rules).toEqual([closed(nextRange.from)]);
  });

  it("does not use another counselor's late response", async () => {
    const range = weekDateRange(0);
    const { result, rerender } = renderHook(({ id }) => useDateScheduleRules(id, range.from), {
      initialProps: { id: "counselor-a" },
    });
    rerender({ id: "counselor-b" });
    expect(transport.rpc.mock.calls[1][1]).toMatchObject({ _tarotist_id: "counselor-b" });
    await finish(0, [closed(range.from)]);
    expect(result.current.loading).toBe(true);
    expect(result.current.rules).toEqual([]);
    await finish(1);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.rules).toEqual([]);
  });

  it("fetches an extra out-of-range date and reloads when that effective window changes", async () => {
    const range = weekDateRange(0),
      extra = weekDateRange(2).from;
    const { result, rerender } = renderHook(
      ({ date }: { date: string | null }) => useDateScheduleRules("counselor-a", date),
      { initialProps: { date: extra as string | null } },
    );
    expect(transport.rpc).toHaveBeenCalledTimes(2);
    expect(transport.rpc.mock.calls[1][1]).toMatchObject({ _from: extra, _to: extra });
    await finish(0, [closed(range.from)]);
    expect(result.current.loading).toBe(true);
    await finish(1, [closed(extra)]);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.rules).toEqual([closed(range.from), closed(extra)]);
    rerender({ date: null });
    expect(transport.rpc).toHaveBeenCalledTimes(3);
    expect(result.current.loading).toBe(true);
    expect(result.current.rules).toEqual([]);
    await finish(2, [closed(range.from)]);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.rules).toEqual([closed(range.from)]);
  });

  it("retains error blocking and permits an explicit retry of the same window", async () => {
    const { result } = renderHook(() => useDateScheduleRules("counselor-a", null));
    await act(async () => pending[0]({ data: null, error: { message: "synthetic failure" } }));
    await waitFor(() => expect(result.current.error).not.toBe(""));
    expect(result.current.rules).toEqual([]);
    act(() => result.current.retry());
    expect(result.current.loading).toBe(true);
    expect(transport.rpc).toHaveBeenCalledTimes(2);
    await finish(1);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe("");
  });
});
