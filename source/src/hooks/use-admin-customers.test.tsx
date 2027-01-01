import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { makeSupabaseClient } from "@/test/route-harness";

const notices = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock("@/lib/toast-dedupe", () => ({ toast: notices }));

it("reads only live bookings with access and updates only the selected booking's validated contact", async () => {
  const base = makeSupabaseClient({
    bookings: {
      list: [
        { id: "live-1", payment_environment: "live" },
        { id: "test-1", payment_environment: "provider_test" },
      ],
    },
  });
  const eq = vi.fn();
  const update = vi.fn(() => ({ eq }));
  const from = vi.fn((table: string) => Object.assign(base.from(table), { update }));
  const unsubscribe = vi.fn();
  vi.doMock("@/integrations/supabase/client", () => ({
    supabase: { ...base, from, removeChannel: unsubscribe },
  }));
  const { useAdminCustomers } = await import("./use-admin-customers");
  const view = renderHook((enabled) => useAdminCustomers(enabled), { initialProps: false });

  expect(from).not.toHaveBeenCalled();
  view.rerender(true);
  await waitFor(() => expect(view.result.current.loading).toBe(false));
  expect(view.result.current.records.bookings.map((b) => b.id)).toEqual(["live-1"]);
  await act(async () => {
    expect(await view.result.current.saveContact("live-1", "invalid")).toBe(false);
  });
  expect(update).not.toHaveBeenCalled();

  eq.mockResolvedValueOnce({ error: null });
  from.mockClear();
  await act(async () => {
    expect(await view.result.current.saveContact("live-1", " 010-0000-0000 ")).toBe(true);
  });
  expect(update).toHaveBeenCalledExactlyOnceWith({ contact_phone: "010-0000-0000" });
  expect(eq).toHaveBeenCalledWith("id", "live-1");
  expect(from.mock.calls.map(([table]) => table)).toEqual(["bookings", "bookings", "profiles"]);
  expect(notices.success).toHaveBeenCalledWith("연락처를 저장했어요");

  view.rerender(false);
  expect(unsubscribe).toHaveBeenCalledTimes(1);
  from.mockClear();
  await act(async () => {
    expect(await view.result.current.saveContact("live-1", "010-0000-0000")).toBe(false);
  });
  expect(from).not.toHaveBeenCalled();
});

it("keeps the newer realtime result when an earlier customer query finishes late", async () => {
  vi.resetModules();
  const base = makeSupabaseClient({ bookings: { list: [{ id: "new" }] } });
  let notify!: () => void;
  const channel = {
    on: (_event: string, _filter: unknown, callback: () => void) => {
      notify = callback;
      return channel;
    },
    subscribe: () => channel,
  };
  let finishFirst!: () => void;
  const from = vi.fn(base.from).mockImplementationOnce((table) => {
    const query = base.from(table);
    query.then = (resolve: (response: unknown) => void) => {
      finishFirst = () => resolve({ data: [{ id: "old" }], error: null });
    };
    return query;
  });
  vi.doMock("@/integrations/supabase/client", () => ({
    supabase: { ...base, from, channel: () => channel },
  }));
  const { useAdminCustomers } = await import("./use-admin-customers");
  const { result } = renderHook(() => useAdminCustomers(true));
  await waitFor(() => expect(finishFirst).toBeTypeOf("function"));
  await act(async () => notify());
  expect(result.current.records.bookings[0]?.id).toBe("new");
  await act(async () => finishFirst());
  expect(result.current.records.bookings[0]?.id).toBe("new");
});
