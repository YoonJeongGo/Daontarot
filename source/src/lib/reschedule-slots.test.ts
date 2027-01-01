import { afterEach, expect, it, vi } from "vitest";
import { loadRescheduleSlots } from "./reschedule-slots";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));

afterEach(() => {
  vi.useRealTimers();
});

it("drops an obsolete date's response even when the transport ignores cancellation", async () => {
  const controller = new AbortController();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      controller.abort();
      return Response.json({ slots: [{ time: "11:00", booked: true }] });
    }),
  );
  const result = await loadRescheduleSlots(
    "counselor",
    "2099-01-01",
    60,
    controller.signal,
    vi.fn(),
  );
  expect(result).toBeNull();
  expect(rpc).not.toHaveBeenCalled();
});

it("aborts a pending network retry before issuing a second request", async () => {
  vi.useFakeTimers();
  const transport = vi.fn().mockRejectedValue(new Error("network unavailable"));
  vi.stubGlobal("fetch", transport);
  const controller = new AbortController();
  const retry = vi.fn();
  const pending = loadRescheduleSlots("counselor", "2099-01-01", 30, controller.signal, retry);
  await vi.advanceTimersByTimeAsync(1);
  expect(retry).toHaveBeenCalledWith(expect.objectContaining({ attempt: 2, max: 4 }));
  controller.abort();
  await vi.runAllTimersAsync();
  expect(await pending).toBeNull();
  expect(transport).toHaveBeenCalledTimes(1);
  expect(rpc).not.toHaveBeenCalled();
});

it("uses the full-day fallback for non-retryable errors", async () => {
  rpc.mockResolvedValueOnce({ data: [{ booking_time: "09:00:00" }], error: null });
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(Response.json({ error: "unavailable" }, { status: 403 })),
  );
  const retry = vi.fn();
  const result = await loadRescheduleSlots(
    "counselor",
    "2099-01-01",
    30,
    new AbortController().signal,
    retry,
  );
  expect(retry).not.toHaveBeenCalled();
  expect(rpc).toHaveBeenCalledWith("get_booked_slots", {
    _tarotist_id: "counselor",
    _booking_date: "2099-01-01",
    _time_from: null,
    _time_to: null,
  });
  expect(result).toEqual({
    bookedTimes: ["09:00"],
    slotsError: { kind: "client", status: 403, message: "unavailable" },
  });
});
