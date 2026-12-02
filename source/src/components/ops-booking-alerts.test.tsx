import { render } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({
  userId: "A",
  toast: Object.assign(vi.fn(), { dismiss: vi.fn() }),
  callbacks: new Map<string, (payload: unknown) => void>(),
  remove: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: { id: state.userId } }) }));
vi.mock("sonner", () => ({ toast: state.toast }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    channel: (name: string) => {
      const ch = {
        on: (_type: string, _filter: unknown, cb: (payload: unknown) => void) => {
          state.callbacks.set(name, cb);
          return ch;
        },
        subscribe: () => ch,
      };
      return ch;
    },
    removeChannel: state.remove,
  },
}));
import { OpsBookingAlerts } from "./ops-booking-alerts";
beforeEach(() => {
  vi.clearAllMocks();
  state.callbacks.clear();
  state.userId = "A";
});
it("dismisses old-account alerts and ignores late subscription events after account change", () => {
  const event = (id: string) => ({
    new: { id, title: `합성 ${id}`, body: "합성 알림", type: "ops_booking", booking_id: null },
  });
  const view = render(<OpsBookingAlerts />);
  const old = state.callbacks.get("ops-booking-alerts:A")!;
  old(event("A-1"));
  expect(state.toast).toHaveBeenCalledTimes(1);
  state.userId = "B";
  view.rerender(<OpsBookingAlerts />);
  expect(state.toast.dismiss).toHaveBeenCalledWith("ops-booking-A-1");
  old(event("A-late"));
  expect(state.toast).toHaveBeenCalledTimes(1);
  const current = state.callbacks.get("ops-booking-alerts:B")!;
  current(event("B-1"));
  expect(state.toast).toHaveBeenCalledTimes(2);
  view.unmount();
  current(event("B-late"));
  expect(state.toast).toHaveBeenCalledTimes(2);
  expect(state.toast.dismiss).toHaveBeenCalledWith("ops-booking-B-1");
});
