import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CalendarPreview } from "./teacher-calendar-preview";
import { loadDayPreview, saveExportHistory } from "@/lib/teacher-schedule-data";
import * as exportsModule from "@/lib/teacher-schedule-export";

vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: { id: "owner" } }) }));
vi.mock("@/lib/booking-availability-data", () => ({
  loadBlockingSettings: async () => ({ data: null }),
}));
vi.mock("@/lib/teacher-schedule-data", () => ({
  loadCalendarBookings: async () => ({ data: [] }),
  watchCalendarBookings: () => () => undefined,
  loadMonthRules: async () => [],
  loadDayPreview: vi.fn(async () => [
    { time: "09:30", duration: 30, available: true, past: false, booking: null },
    {
      time: "10:00",
      duration: 30,
      available: false,
      past: false,
      booking: { status: "confirmed", duration_min: 30, depositor_name: "Test 상담" },
    },
  ]),
  saveExportHistory: vi.fn(),
}));

async function openCalendar() {
  render(<CalendarPreview rows={[]} tarotistId="teacher" initialDate="2028-02-29" />);
  await screen.findByTitle("확정 · Test 상담");
  vi.mocked(loadDayPreview).mockClear();
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("teacher schedule preview", () => {
  it("applies the preview search to the selected-date CSV and history", async () => {
    const csv = vi.spyOn(exportsModule, "downloadCSV").mockReturnValue("csv");
    await openCalendar();
    fireEvent.change(screen.getByLabelText("예약자 이름 검색"), { target: { value: "test" } });
    expect(screen.getByText(/검색 결과: 가용 시작 시간 0개 · 점유 1개/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "선택일 CSV" }));
    await waitFor(() => expect(csv).toHaveBeenCalledOnce());
    expect(csv.mock.calls[0][0]).toBe("schedule_2028-02-29.csv");
    expect(csv.mock.calls[0][1]).toMatchObject([{ depositor: "Test 상담", time: "10:00" }]);
    expect(saveExportHistory).toHaveBeenCalledWith(
      "owner",
      expect.any(Function),
      expect.objectContaining({ depositorSearch: "test" }),
      expect.objectContaining({ kind: "selected", format: "csv", rowCount: 1 }),
    );
  });
  it("exports Sunday to Saturday across leap day and the month boundary", async () => {
    vi.spyOn(exportsModule, "downloadCSV").mockReturnValue("csv");
    await openCalendar();
    fireEvent.click(screen.getByRole("button", { name: "주간 CSV" }));
    await waitFor(() => expect(saveExportHistory).toHaveBeenCalledOnce());
    expect(vi.mocked(loadDayPreview).mock.calls.map(([, date]) => date)).toEqual([
      "2028-02-27",
      "2028-02-28",
      "2028-02-29",
      "2028-03-01",
      "2028-03-02",
      "2028-03-03",
      "2028-03-04",
    ]);
    expect(vi.mocked(saveExportHistory).mock.calls[0][3]).toMatchObject({
      title: "주간 일정 (2028-02-27 ~ 2028-03-04)",
      filename: "schedule_week_2028-02-27.csv",
      rowCount: 14,
    });
  });
});
