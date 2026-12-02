import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
const calls = vi.hoisted(() => ({
  status: vi.fn(),
  request: vi.fn(),
  review: vi.fn(),
  override: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/booking-policy.functions", () => ({
  bookingPolicyStatusFn: calls.status,
  requestBookingAdjustmentFn: calls.request,
  reviewBookingAdjustmentFn: calls.review,
  overrideCancelBookingFn: calls.override,
}));
import { BookingPolicyActions } from "./booking-policy-actions";
beforeEach(() => {
  vi.clearAllMocks();
  calls.status.mockResolvedValue({
    requests: [],
    canOverride: false,
    overrideReasons: [],
    policyVersion: "unapproved",
  });
});
it("keeps an unapproved override disabled even for the admin screen", async () => {
  render(<BookingPolicyActions admin />);
  expect(await screen.findByText(/비활성: 소유자의/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "기한 예외 취소 실행" })).not.toBeInTheDocument();
  expect(calls.override).not.toHaveBeenCalled();
});
it("keeps the same request identity and input after a lost adjustment response", async () => {
  calls.request.mockRejectedValueOnce(new Error("lost response")).mockResolvedValueOnce({});
  render(<BookingPolicyActions bookingId="60000000-0000-4000-8000-000000000001" />);
  fireEvent.change(screen.getByLabelText("검토 요청 사유"), {
    target: { value: "상담 시간을 늘리고 싶어요" },
  });
  fireEvent.change(screen.getByLabelText("변경 희망 상담 시간"), { target: { value: "60" } });
  fireEvent.click(screen.getByRole("button", { name: "서버 견적으로 차액 검토 요청" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("처리되지 않았습니다");
  const first = calls.request.mock.calls[0][0];
  expect(first.data).toMatchObject({
    durationMin: 60,
    partySize: 1,
    reason: "상담 시간을 늘리고 싶어요",
  });
  expect(first.data).not.toHaveProperty("price");
  fireEvent.click(screen.getByRole("button", { name: "서버 견적으로 차액 검토 요청" }));
  await waitFor(() => expect(calls.request).toHaveBeenCalledTimes(2));
  expect(calls.request.mock.calls[1][0]).toEqual(first);
  expect(await screen.findByRole("status")).toHaveTextContent(
    "실제 추가 결제·환불은 실행하지 않았습니다",
  );
});
