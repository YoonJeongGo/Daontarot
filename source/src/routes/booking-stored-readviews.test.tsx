import type { ComponentType } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseClient } from "@/test/route-harness";

const mock = vi.hoisted(() => ({
  select: vi.fn(),
  write: vi.fn(),
  callbacks: [] as Array<(payload: unknown) => void>,
}));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: { id: "assigned-counselor" } }) }));
vi.mock("@/hooks/use-admin-access", () => ({
  useAdminAccess: () => ({
    signedIn: true,
    sessionVerified: true,
    isAdmin: true,
    loading: false,
    permissions: ["admin"],
  }),
}));
vi.mock("@/hooks/use-access-audit", () => ({ useAccessAudit: () => undefined }));
vi.mock("@/lib/use-date-schedule-rules", () => ({ loadDateScheduleRules: async () => [] }));
vi.mock("@/lib/schedule-preview", () => ({ loadCounselorSchedulePreview: async () => [] }));
vi.mock("@/components/customer-booking-stats", () => ({ CustomerBookingStats: () => null }));
vi.mock("@/components/unpaid-aging-chart", () => ({ UnpaidAgingChart: () => null }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
  useNavigate: () => () => undefined,
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => {
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(new Date());
      const base = makeSupabaseClient({
        bookings: {
          list: [
            {
              id: "saved-booking",
              user_id: "customer",
              booking_date: today,
              booking_time: "14:30:00",
              party_size: 3,
              duration_min: 30,
              price: 47000,
              status: "confirmed",
              payment_status: "unpaid",
              depositor_name: "합성 예약자",
              contact_phone: null,
              payment_due_at: null,
              auto_cancelled_at: null,
              created_at: "2026-11-03T00:00:00Z",
            },
          ],
        },
        profiles: {
          list: [{ user_id: "customer", display_name: "합성 예약자", nickname: null, phone: null }],
        },
      }).from(table);
      base.select = (columns: unknown) => {
        mock.select(table, columns);
        return base;
      };
      for (const method of ["insert", "update", "delete", "upsert"]) base[method] = mock.write;
      return base;
    },
    channel: () => {
      const channel = {
        on: (_event: string, filter: { table?: string }, callback: (payload: unknown) => void) => {
          if (filter.table === "bookings") mock.callbacks.push(callback);
          return channel;
        },
        subscribe: () => channel,
      };
      return channel;
    },
    removeChannel: () => undefined,
  },
}));
import { CalendarPreview } from "./tarotist-availability";
import { Route } from "./admin.customers";
const CustomersPage = Route.options.component as ComponentType;

beforeEach(() => {
  vi.clearAllMocks();
  mock.callbacks.length = 0;
});
describe("stored booking terms in authorized read views", () => {
  it("shows the counselor's stored three-person 30-minute booking and retains terms in a partial status event", async () => {
    render(<CalendarPreview rows={[]} tarotistId="assigned-counselor" />);
    expect(await screen.findByText("3명")).toBeVisible();
    expect(screen.getByText("30분")).toBeVisible();
    expect(screen.getByText("47,000원")).toBeVisible();
    expect(screen.getByText("14:30")).toBeVisible();
    expect(mock.select).toHaveBeenCalledWith(
      "bookings",
      expect.stringContaining("duration_min, party_size, price"),
    );
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(new Date());
    await act(async () =>
      mock.callbacks[0]({
        eventType: "UPDATE",
        old: { booking_date: today, booking_time: "14:30:00", status: "confirmed" },
        new: { booking_date: today, booking_time: "14:30:00", status: "completed" },
      }),
    );
    expect(screen.getByText("3명")).toBeVisible();
    expect(screen.getByText("30분")).toBeVisible();
    expect(screen.getByText("47,000원")).toBeVisible();
    expect(mock.write).not.toHaveBeenCalled();
  });
  it("shows the same stored terms in the administrator's customer booking detail without a write", async () => {
    render(<CustomersPage />);
    fireEvent.click(await screen.findByRole("button", { name: "예약 내역" }));
    const list = within(screen.getByTestId("customer-bookings"));
    expect(list.getByText("3명")).toBeVisible();
    expect(list.getByText("30분")).toBeVisible();
    expect(list.getByText("47,000원")).toBeVisible();
    expect(mock.select).toHaveBeenCalledWith(
      "bookings",
      expect.stringContaining("party_size, duration_min, price"),
    );
    expect(mock.write).not.toHaveBeenCalled();
  });
});
