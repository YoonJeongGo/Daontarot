import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
const mocks = vi.hoisted(() => ({
  listBlocks: vi.fn(),
  setBlock: vi.fn(),
  listSchedules: vi.fn(),
  saveSchedule: vi.fn(),
  removeSchedule: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/lib/availability-management", async (original) => ({
  ...(await original<typeof import("@/lib/availability-management")>()),
  listCustomerBlocks: mocks.listBlocks,
  setCustomerBlock: mocks.setBlock,
  listScheduleExceptions: mocks.listSchedules,
  saveScheduleException: mocks.saveSchedule,
  removeScheduleException: mocks.removeSchedule,
}));
import { TarotistCustomerBlocks } from "./tarotist-customer-blocks";
import { TarotistDateSchedule } from "./tarotist-date-schedule";
const tarotistId = "20000000-0000-4000-8000-000000000001",
  customerId = "10000000-0000-4000-8000-000000000001";
const relation = {
  customer_id: customerId,
  display_label: "고객 · 000001",
  booking_count: 1,
  last_booking_date: "2099-01-05",
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.listBlocks.mockResolvedValue({ relationships: [relation], blocks: [], history: [] });
  mocks.listSchedules.mockResolvedValue({ exceptions: [], history: [] });
  mocks.setBlock.mockResolvedValue({ is_active: true });
  mocks.saveSchedule.mockResolvedValue({ exception: {}, conflicts: [] });
});
describe("schedule/block management UI", () => {
  it("requires explicit impact confirmation and reports storage failure with a retry", async () => {
    mocks.setBlock.mockRejectedValueOnce(new Error("합성 저장 실패"));
    render(<TarotistCustomerBlocks tarotistId={tarotistId} />);
    fireEvent.change(await screen.findByLabelText("예약 관계가 있는 고객"), {
      target: { value: customerId },
    });
    fireEvent.change(screen.getByLabelText("내부 메모·해제 사유"), {
      target: { value: "합성 안전 검토" },
    });
    expect(screen.getByRole("button", { name: "신규 예약 차단" })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "신규 예약 차단" }));
    const error = await screen.findByRole("alert");
    expect(error).toHaveTextContent("고객 제한 설정을 저장하지 못했습니다.");
    expect(error).not.toHaveTextContent("합성 저장 실패");
    expect(screen.getByLabelText("예약 관계가 있는 고객")).toHaveValue(customerId);
    expect(screen.getByLabelText("내부 메모·해제 사유")).toHaveValue("합성 안전 검토");
    expect(screen.getByRole("checkbox")).toBeChecked();
    expect(screen.getByRole("button", { name: "다시 불러오기" })).toBeEnabled();
    expect(
      screen.queryByText(
        "이 상담사의 신규 예약을 제한했습니다. 기존 예약과 후기 권리는 유지됩니다.",
      ),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "신규 예약 차단" }));
    expect(
      await screen.findByText(
        "이 상담사의 신규 예약을 제한했습니다. 기존 예약과 후기 권리는 유지됩니다.",
      ),
    ).toBeInTheDocument();
    expect(mocks.setBlock.mock.calls[0][1]).toEqual(mocks.setBlock.mock.calls[1][1]);
  });
  it("admin UI provides review/unblock and never a new-block action", async () => {
    mocks.listBlocks.mockResolvedValue({
      relationships: [relation],
      blocks: [
        {
          customer_id: customerId,
          tarotist_id: tarotistId,
          is_active: true,
          reason_code: "safety",
          internal_note: "합성검토",
          revision: 1,
        },
      ],
      history: [],
    });
    render(<TarotistCustomerBlocks tarotistId={tarotistId} adminReview />);
    await screen.findByText("고객 · 000001 · 차단 중");
    expect(screen.queryByRole("button", { name: "신규 예약 차단" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "이 고객 선택" }));
    fireEvent.change(screen.getByLabelText("내부 메모·해제 사유"), {
      target: { value: "검토 후 해제" },
    });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "차단 해제" }));
    await waitFor(() =>
      expect(mocks.setBlock).toHaveBeenCalledWith(
        {},
        expect.objectContaining({ blocked: false, expectedRevision: 1, customerId }),
      ),
    );
  });
  it("rejects a previous counselor's delayed private response after switching", async () => {
    let resolve!: (value: unknown) => void;
    mocks.listBlocks.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const view = render(<TarotistCustomerBlocks tarotistId={tarotistId} />);
    view.rerender(<TarotistCustomerBlocks tarotistId="20000000-0000-4000-8000-000000000002" />);
    await screen.findByLabelText("예약 관계가 있는 고객");
    await act(async () =>
      resolve({
        relationships: [],
        blocks: [
          {
            customer_id: customerId,
            is_active: true,
            reason_code: "safety",
            internal_note: "이전 상담사의 비공개 메모",
          },
        ],
        history: [],
      }),
    );
    expect(screen.queryByText(/이전 상담사의 비공개 메모/)).not.toBeInTheDocument();
  });
  it("shows retained conflicting reservations after saving a closure and uses the same id after a failed response", async () => {
    mocks.saveSchedule
      .mockRejectedValueOnce(new Error("합성 저장 응답 실패"))
      .mockResolvedValueOnce({
        exception: {},
        conflicts: [
          {
            booking_id: "30000000-0000-4000-8000-000000000001",
            date: "2099-01-05",
            time: "10:00:00",
            duration_min: 30,
            status: "confirmed",
          },
        ],
      });
    render(<TarotistDateSchedule tarotistId={tarotistId} />);
    await screen.findByText("이 날짜에 등록한 예외 일정이 없습니다.");
    fireEvent.change(screen.getByLabelText("등록·수정·해제 사유 (고객에게 비공개)"), {
      target: { value: "합성 휴무" },
    });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "날짜별 일정 등록" }));
    const error = await screen.findByRole("alert");
    expect(error).toHaveTextContent("일정을 저장하지 못했습니다.");
    expect(error).not.toHaveTextContent("합성 저장 응답 실패");
    expect(screen.getByLabelText("등록·수정·해제 사유 (고객에게 비공개)")).toHaveValue("합성 휴무");
    expect(screen.getByRole("checkbox")).toBeChecked();
    expect(screen.queryByText(/새 일정과 충돌하는 기존 예약/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "날짜별 일정 등록" }));
    expect(await screen.findByText(/새 일정과 충돌하는 기존 예약 1건/)).toBeInTheDocument();
    expect(mocks.saveSchedule.mock.calls[0][1].id).toBe(mocks.saveSchedule.mock.calls[1][1].id);
    expect(mocks.saveSchedule).toHaveBeenCalledTimes(2);
    expect(mocks.saveSchedule.mock.calls[0][1]).toEqual(mocks.saveSchedule.mock.calls[1][1]);
    expect(screen.getByText(/예약은 유지됩니다/)).toBeInTheDocument();
    expect(screen.getByText(/2099-01-05 10:00/)).toBeInTheDocument();
  });
});
