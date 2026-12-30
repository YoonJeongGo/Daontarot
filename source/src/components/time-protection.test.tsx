import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { TimeProtection } from "./time-protection";
import { TimeProtectionReview } from "./time-protection-review";
import type { RoomSnapshot } from "@/lib/consult-room";
import { myTimeCase } from "@/lib/time-protection";

const mock = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: mock } }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));
const bookingId = "b7deb882-eb99-41b4-8010-b8f0bb254894";
const actorId = "ac700ccc-ed3a-46b6-80a8-00fe6c2992c9";
const serverTime = "2026-12-25T00:00:00Z";
const room: RoomSnapshot = {
  bookingId,
  role: "customer",
  mode: "scheduled",
  counselorName: "별",
  stage: "waiting",
  serverTime,
  opensAt: serverTime,
  endsAt: "2026-12-25T00:30:00Z",
  joined: true,
  peerJoined: false,
  peerSeen: 0,
  messages: [],
  hasMore: false,
  received: 0,
};
const item = {
  id: "d99d49dd-c34b-4be3-a766-eda499b69094",
  bookingId,
  issue: "late",
  remedy: "refund",
  status: "open",
  openedAt: serverTime,
  reviewedAt: null,
  escalatedAt: null,
  originalRemedy: null,
  responded: false,
  response: null,
};
const review = {
  ...item,
  amount: 30000,
  counselor: "별",
  instant: false,
  automaticMiss: false,
  opensAt: room.opensAt,
  endsAt: room.endsAt,
  finishedAt: null,
  guestJoined: true,
  teacherJoined: false,
  guestJoinedAt: room.opensAt,
  teacherJoinedAt: null,
  guestFirstAt: null,
  teacherFirstAt: null,
  note: null,
  reviewer: null,
};
const response = (items: unknown[]) => ({ data: { actorId, items, hasMore: false }, error: null });
beforeEach(() => {
  mock.mockReset();
});
it("lets a waiting customer stay, then request a review and track the same ticket", async () => {
  let filed = false;
  mock.mockImplementation(async (_name, args) => {
    if (args._action === "request") filed = true;
    return response(filed ? [{ ...item, note: "내부 처리 사유" }] : []);
  });
  const user = userEvent.setup();
  render(<TimeProtection actorId={actorId} room={room} offline={false} />);
  await user.click(screen.getByRole("button", { name: "시간 보호" }));
  await user.click(await screen.findByRole("button", { name: "계속 기다리기" }));
  expect(filed).toBe(false);
  await user.click(screen.getByRole("button", { name: "시간 보호" }));
  expect(await screen.findByRole("button", { name: "보호 요청 접수" })).toBeDisabled();
  await user.selectOptions(screen.getByRole("combobox"), "late");
  await user.click(screen.getByRole("button", { name: "대체 시간 협의" }));
  expect(screen.getByText(/자동으로 변경되지는/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "환불 검토" }));
  await user.click(screen.getByRole("button", { name: "환불 검토 요청 접수" }));
  expect(await screen.findByText(/접수 번호 D99D49DD/)).toBeVisible();
  expect(mock).toHaveBeenCalledWith("consult_time_protection", {
    _actor: actorId,
    _action: "request",
    _booking: bookingId,
    _issue: "late",
    _remedy: "refund",
  });
  expect(screen.queryByText(/내부 처리 사유/)).toBeNull();
  expect(screen.queryByRole("button", { name: "환불 검토 요청 접수" })).toBeNull();
});
it("shows the teacher's one-time explanation and no customer actions", async () => {
  let sent = false;
  mock.mockImplementation(async (_name, args) => {
    if (args._action === "respond") sent = true;
    return response([{ ...item, responded: sent, response: sent ? "delayed" : null }]);
  });
  const user = userEvent.setup();
  render(<TimeProtection actorId={actorId} room={{ ...room, role: "teacher" }} offline={false} />);
  await user.click(screen.getByRole("button", { name: /시간 보호/ }));
  await user.selectOptions(await screen.findByRole("combobox"), "delayed");
  await user.click(screen.getByRole("button", { name: "운영팀에 전달" }));
  expect(await screen.findByText(/전달한 상황 · 입장이 늦었어요/)).toBeVisible();
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(mock).toHaveBeenCalledWith("consult_time_protection", {
    _actor: actorId,
    _action: "respond",
    _booking: bookingId,
    _case: item.id,
    _issue: "delayed",
  });
});
it("requires admin acknowledgment, expected amount and a reason before approval", async () => {
  let approved = false;
  mock.mockImplementation(async (_name, args) => {
    if (args._action === "approve") {
      approved = true;
      return response([{ ...review, status: "pending" }]);
    }
    return response(approved ? [] : [review]);
  });
  const user = userEvent.setup();
  render(<TimeProtectionReview actorId={actorId} />);
  expect(mock).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: /시간 보호 요청/ }));
  await user.click(await screen.findByRole("button", { name: "처리 내용 확인" }));
  await user.selectOptions(screen.getByRole("combobox"), "approve");
  const button = screen.getByRole("button", { name: "전액 환불 승인 · 송금 대기로" });
  expect(button).toBeDisabled();
  await user.type(screen.getByRole("textbox"), "미입장 사실 확인");
  expect(button).toBeDisabled();
  await user.click(screen.getByRole("checkbox"));
  await user.click(button);
  expect(await screen.findByText(/전액 환불을 승인했어요/)).toBeVisible();
  expect(mock).toHaveBeenCalledWith("consult_time_protection", {
    _actor: actorId,
    _booking: bookingId,
    _case: item.id,
    _action: "approve",
    _note: "미입장 사실 확인",
    _amount: 30000,
    _issue: null,
    _remedy: "refund",
    _ack: true,
  });
});
it("rejects another booking or account and offers a safe retry when the network fails", async () => {
  mock.mockResolvedValueOnce(response([{ ...item, bookingId: actorId }]));
  await expect(myTimeCase(actorId, bookingId)).rejects.toThrow(/계정/);
  mock.mockResolvedValueOnce({
    data: { ...response([item]).data, actorId: bookingId },
    error: null,
  });
  await expect(myTimeCase(actorId, bookingId)).rejects.toThrow(/계정/);
  mock.mockRejectedValue(new Error("secret"));
  const user = userEvent.setup();
  render(<TimeProtection actorId={actorId} room={room} offline={false} />);
  await user.click(screen.getByRole("button", { name: "시간 보호" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("처리 상태를 확인할 수 없어요.");
  expect(screen.queryByText("secret")).toBeNull();
  mock.mockResolvedValue(response([item]));
  await user.click(screen.getByRole("button", { name: "새로고침" }));
  await waitFor(() => expect(screen.getByText(/접수 번호 D99D49DD/)).toBeVisible());
});
