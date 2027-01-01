import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { AdminBooking } from "@/lib/admin-booking-data";
import {
  filterBookings,
  filterDepositReports,
  initialBookingFilters,
  initialDepositFilters,
  listDepositReports,
} from "@/lib/admin-booking-filters";
import { AdminBookingTable } from "./admin-booking-table";

const sample: AdminBooking = {
  id: "book-a",
  user_id: "customer-a",
  booking_date: "2027-01-24",
  booking_time: "09:30:00",
  party_size: 1,
  duration_min: 30,
  price: 30000,
  status: "pending_payment",
  depositor_name: "입금자",
  paid_at: null,
  payment_route: "self_report",
  payment_environment: "live",
  is_instant: false,
  deposit_reported_at: new Date(2027, 0, 20, 23, 59, 59, 999).toISOString(),
  deposit_note: "참고 메모",
  pending_reschedule_date: null,
  pending_reschedule_time: null,
  reschedule_requested_at: null,
  reschedule_status: null,
  tarotists: { name: "담당 선생님", title: "", user_id: "teacher" },
  profiles: { display_name: "고객" },
};

it("changes deposit columns without changing the target of an action", () => {
  const action = vi.fn();
  const rows = [sample, { ...sample, id: "book-b" }];
  const renderActions = (booking: AdminBooking) => (
    <button onClick={() => action(booking.id)}>보기</button>
  );
  const view = render(
    <AdminBookingTable view="bookings" rows={rows} renderActions={renderActions} />,
  );
  expect(screen.queryByRole("columnheader", { name: "보고 시각" })).toBeNull();
  expect(screen.queryByText("참고 메모")).toBeNull();
  fireEvent.click(screen.getAllByRole("button", { name: "보기" })[1]);
  view.rerender(<AdminBookingTable view="deposits" rows={rows} renderActions={renderActions} />);
  expect(screen.getByRole("columnheader", { name: "보고 시각" })).toBeVisible();
  expect(screen.getAllByText("참고 메모")).toHaveLength(2);
  fireEvent.click(screen.getAllByRole("button", { name: "보기" })[0]);
  expect(action.mock.calls).toEqual([["book-b"], ["book-a"]]);
});

it("keeps the original order of all bookings and uses the report date before the payment date", () => {
  const paid = new Date(2027, 0, 22).toISOString();
  const rows = [
    { ...sample, paid_at: paid },
    {
      ...sample,
      id: "legacy",
      deposit_reported_at: null,
      paid_at: new Date(2027, 0, 21).toISOString(),
    },
    { ...sample, id: "no-report", deposit_reported_at: null },
  ];
  expect(listDepositReports(rows).map((row) => row.id)).toEqual(["legacy", "book-a"]);
  expect(rows.map((row) => row.id)).toEqual(["book-a", "legacy", "no-report"]);
});

it("applies the booking time separately from the day of the deposit report", () => {
  const day = new Date(2027, 0, 20);
  const appointment = new Date(2027, 0, 24);
  const filters = {
    ...initialDepositFilters,
    bookingFrom: appointment,
    bookingTo: appointment,
    reportFrom: day,
    reportTo: day,
    timeFrom: "09:30",
    timeTo: "09:30",
  };
  expect(filterDepositReports([sample], filters)).toEqual([sample]);
  expect(filterDepositReports([sample], { ...filters, reportFrom: appointment })).toEqual([]);
  expect(filterDepositReports([sample], { ...filters, timeFrom: "09:31" })).toEqual([]);
});

it("restricts deposit text searches to customer, depositor and note fields", () => {
  const search = "담당 선생님";
  expect(filterBookings([sample], { ...initialBookingFilters, search })).toEqual([sample]);
  expect(filterDepositReports([sample], { ...initialDepositFilters, search })).toEqual([]);
  expect(
    filterDepositReports([sample], {
      ...initialDepositFilters,
      tarotist: search,
      search: " 메모 ",
    }),
  ).toEqual([sample]);
});
