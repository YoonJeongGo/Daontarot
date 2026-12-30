import { useState } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TeacherWeeklyAvailability, type AvailabilityRow } from "./teacher-weekly-availability";

const query = vi.hoisted(() => ({
  insert: vi.fn().mockReturnThis(),
  update: vi.fn().mockReturnThis(),
  delete: vi.fn().mockReturnThis(),
  eq: vi.fn().mockReturnThis(),
  select: vi.fn().mockReturnThis(),
  single: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: () => query } }));
const row: AvailabilityRow = {
  id: "first",
  tarotist_id: "teacher",
  start_time: "09:00:00",
  end_time: "10:00:00",
  day_of_week: 1,
  is_active: true,
  slot_duration_min: 60,
};
function View() {
  const [rows, setRows] = useState([row]);
  return <TeacherWeeklyAvailability rows={rows} tarotistId="teacher" onChange={setRows} />;
}
beforeEach(() => vi.clearAllMocks());

describe("주간 가용시간", () => {
  it("prevents an incomplete or reversed interval and keeps focus on the invalid input", () => {
    render(<View />);
    const form = screen.getByRole("form", { name: "주간 가용시간 추가" });
    const start = within(form).getByLabelText("시작 시각");
    const end = within(form).getByLabelText("종료 시각");
    fireEvent.change(start, { target: { value: "" } });
    fireEvent.submit(form);
    expect(start).toHaveFocus();
    expect(start).toHaveAccessibleDescription("시작과 종료 시각을 모두 입력해 주세요.");
    fireEvent.change(start, { target: { value: "18:00" } });
    fireEvent.submit(form);
    expect(end).toHaveFocus();
    expect(end).toHaveAttribute("aria-invalid", "true");
    fireEvent.change(start, { target: { value: "17:50" } });
    fireEvent.submit(form);
    expect(end).toHaveAccessibleDescription(/30분 이상/);
    expect(query.insert).not.toHaveBeenCalled();
  });
  it("saves only after explicit submission and keeps a failed draft available for retry", async () => {
    render(<View />);
    fireEvent.click(screen.getByRole("button", { name: /월요일 .* 수정/ }));
    const form = screen.getByRole("form", { name: /월요일 .* 수정/ });
    const start = within(form).getByLabelText("시작 시각");
    fireEvent.change(start, { target: { value: "12:00" } });
    fireEvent.blur(start);
    expect(query.update).not.toHaveBeenCalled();
    fireEvent.change(within(form).getByLabelText("종료 시각"), { target: { value: "15:00" } });
    query.single.mockRejectedValueOnce(Error("private SQL details"));
    fireEvent.submit(form);
    expect(await screen.findByRole("alert")).not.toHaveTextContent("private SQL");
    expect(start).toHaveValue("12:00");
    const updated = { ...row, start_time: "12:00", end_time: "15:00" };
    query.single.mockResolvedValueOnce({ data: updated, error: null });
    fireEvent.click(within(form).getByRole("button", { name: "변경 저장" }));
    expect(await screen.findByRole("status")).toHaveTextContent("월요일 12:00~15:00");
    expect(query.update).toHaveBeenLastCalledWith({
      start_time: "12:00",
      end_time: "15:00",
      day_of_week: 1,
      slot_duration_min: 60,
    });
    expect(query.eq).toHaveBeenCalledWith("tarotist_id", "teacher");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "월요일 12:00~15:00 수정" })).toHaveFocus();
  });
  it("defaults to cancellation, requires confirmation and handles an unverified deletion safely", async () => {
    render(<View />);
    const trigger = screen.getByRole("button", { name: /월요일 .* 삭제/ });
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("월요일 09:00~10:00");
    const cancel = within(dialog).getByRole("button", { name: "취소" });
    expect(cancel).toHaveFocus();
    fireEvent.click(cancel);
    expect(query.delete).not.toHaveBeenCalled();
    fireEvent.click(trigger);
    query.single.mockResolvedValueOnce({ data: null, error: null });
    fireEvent.click(screen.getByRole("button", { name: "가용시간 삭제" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("변경 결과를 확인하지 못했어요");
    query.single.mockResolvedValueOnce({ data: { id: row.id }, error: null });
    fireEvent.click(screen.getByRole("button", { name: "가용시간 삭제" }));
    expect(await screen.findByRole("status")).toHaveTextContent("삭제했어요");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(trigger).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "주간 가용시간" })).toHaveFocus();
  });
});
