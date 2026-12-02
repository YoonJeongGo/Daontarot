import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useCancelBooking } from "./use-cancel-booking";

const mocks = vi.hoisted(() => ({
  cancel: vi.fn(),
  fetch: vi.fn(),
  from: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  event: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/cancel-booking.functions", () => ({ cancelBookingFn: mocks.cancel }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: mocks.from } }));
vi.mock("@/lib/toast-dedupe", () => ({ toast: { success: mocks.success, error: mocks.error } }));
vi.mock("@/lib/booking-analytics", () => ({ emitBookingCancelEvent: mocks.event }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const success = { refundPolicy: "not_paid" as const, refundAmount: 0 };
function setup() {
  const callbacks = {
    onOptimisticUpdate: vi.fn(),
    onAfterRefetch: vi.fn(),
    onNavigateAfterUnpaidCancel: vi.fn(),
    onCancelEvent: vi.fn(),
  };
  return { ...renderHook(() => useCancelBooking(callbacks)), callbacks };
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.from.mockReturnValue({ select: () => ({ eq: () => ({ maybeSingle: mocks.fetch }) }) });
  mocks.fetch.mockResolvedValue({ data: { id: "booking-a" }, error: null });
});
describe("cancel request lifetime", () => {
  it("drops a previous screen's late success without refetch, event, toast or navigation", async () => {
    const pending = deferred<typeof success>();
    mocks.cancel.mockReturnValue(pending.promise);
    const hook = setup();
    let request!: Promise<unknown>;
    act(() => {
      request = hook.result.current.executeCancel("booking-a", false);
    });
    hook.unmount();
    await act(async () => {
      pending.resolve(success);
      await request;
    });
    expect(hook.callbacks.onOptimisticUpdate).not.toHaveBeenCalled();
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.event).not.toHaveBeenCalled();
    expect(mocks.success).not.toHaveBeenCalled();
    expect(hook.callbacks.onNavigateAfterUnpaidCancel).not.toHaveBeenCalled();
  });
  it("drops a previous screen's late rejection", async () => {
    const pending = deferred<typeof success>();
    mocks.cancel.mockReturnValue(pending.promise);
    const hook = setup();
    let request!: Promise<unknown>;
    act(() => {
      request = hook.result.current.executeCancel("booking-a", false);
    });
    hook.unmount();
    await act(async () => {
      pending.reject(new Error("old account response"));
      await request;
    });
    expect(mocks.error).not.toHaveBeenCalled();
    expect(mocks.event).not.toHaveBeenCalled();
    expect(hook.callbacks.onCancelEvent).not.toHaveBeenCalled();
  });
  it("drops a late refetch after the successful request and keeps a new screen independent", async () => {
    const pending = deferred<{ data: { id: string }; error: null }>();
    mocks.cancel.mockResolvedValue(success);
    mocks.fetch.mockReturnValueOnce(pending.promise);
    const old = setup();
    let request!: Promise<unknown>;
    await act(async () => {
      request = old.result.current.executeCancel("booking-a", false);
    });
    expect(old.callbacks.onOptimisticUpdate).toHaveBeenCalledTimes(1);
    old.unmount();
    const current = setup();
    await act(async () => {
      pending.resolve({ data: { id: "booking-a" }, error: null });
      await request;
    });
    expect(old.callbacks.onAfterRefetch).not.toHaveBeenCalled();
    expect(mocks.success).not.toHaveBeenCalled();
    expect(mocks.event).not.toHaveBeenCalled();
    await act(async () => {
      await current.result.current.executeCancel("booking-b", false);
    });
    expect(current.callbacks.onOptimisticUpdate).toHaveBeenCalledWith("booking-b", success);
    expect(current.callbacks.onNavigateAfterUnpaidCancel).toHaveBeenCalledTimes(1);
    expect(mocks.success).toHaveBeenCalledTimes(1);
    expect(mocks.event).toHaveBeenCalledTimes(1);
  });
});
