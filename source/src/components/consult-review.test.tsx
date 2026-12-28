import { fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ConsultReview } from "./consult-review";
import { getMyMiss, discipline, decideMiss, type MissReview } from "@/lib/consult-moderation";
const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
const actor = "10000000-0000-4000-8000-000000000001";
const teacher = "20000000-0000-4000-8000-000000000002";
const owner = "10000000-0000-4000-8000-000000000003";
const guest = "10000000-0000-4000-8000-000000000004";
const now = "2026-12-25T01:00:00.000Z";
const row: MissReview = {
  id: "30000000-0000-4000-8000-000000000005",
  bookingId: "30000000-0000-4000-8000-000000000006",
  counselorId: teacher,
  ownerId: owner,
  counselorName: "테스트",
  customerId: guest,
  customerName: "손님",
  amount: 30000,
  kind: "teacher_absent",
  status: "open",
  guestJoined: true,
  teacherJoined: false,
  occurredAt: now,
  reason: null,
  reviewerId: null,
  reviewedAt: null,
  requestedAt: now,
  acceptedAt: now,
  reportedAt: now,
  depositor: "입금테스트",
  history: [],
};
const response = (items: unknown[], actorId = actor) => ({
  data: { actorId, items, hasMore: false },
  error: null,
});
const submit = (name: string) => screen.getByRole("button", { name });
beforeEach(() => {
  rpc.mockReset();
});
it("never offers to refund an unpaid timeout and does not issue a sanction on close", async () => {
  const expired = {
    ...row,
    kind: "unanswered",
    amount: 0,
    guestJoined: false,
    acceptedAt: null,
    bookingId: null,
    reportedAt: null,
    depositor: null,
  };
  rpc
    .mockResolvedValueOnce(response([expired]))
    .mockResolvedValueOnce(response([{ ...expired, status: "closed" }]))
    .mockResolvedValue(response([]));
  render(<ConsultReview actor={actor} />);
  await screen.findByText(/결제 없이 종료/);
  expect(screen.queryByRole("button", { name: "전액 환불 승인" })).toBeNull();
  fireEvent.click(submit("검토 종료"));
  const modal = within(screen.getByRole("dialog"));
  fireEvent.change(modal.getByRole("textbox"), { target: { value: "대기 기한 만료 확인" } });
  expect(submit("검토 종료 확정")).toBeDisabled();
  fireEvent.click(modal.getByRole("checkbox"));
  fireEvent.click(submit("검토 종료 확정"));
  await screen.findByText("검토를 종료했어요.");
  expect(rpc.mock.calls.some(([name]) => name.includes("discipline"))).toBe(false);
  expect(rpc).toHaveBeenCalledWith(
    "consult_misses",
    expect.objectContaining({ _request: row.id, _action: "close", _expected_amount: null }),
  );
});
it("makes receipt confirmation explicit and only records the expected pending refund", async () => {
  rpc
    .mockResolvedValueOnce(response([row]))
    .mockResolvedValueOnce(response([{ ...row, status: "refund_pending" }]))
    .mockResolvedValue(response([]));
  render(<ConsultReview actor={actor} />);
  fireEvent.click(await screen.findByRole("button", { name: "전액 환불 승인" }));
  const modal = within(screen.getByRole("dialog"));
  expect(modal.getByText(/자동으로 이체되지/)).toBeInTheDocument();
  fireEvent.click(modal.getByRole("checkbox"));
  fireEvent.change(modal.getByRole("textbox"), {
    target: { value: "실제 입금과 접속 기록을 대조했습니다" },
  });
  expect(submit("전액 환불 승인 확정")).toBeDisabled();
  fireEvent.click(modal.getByRole("checkbox"));
  fireEvent.click(submit("전액 환불 승인 확정"));
  await screen.findByText(/송금 대기에서 직접/);
  expect(rpc).toHaveBeenCalledWith(
    "consult_misses",
    expect.objectContaining({
      _actor: actor,
      _action: "approve_refund",
      _booking: row.bookingId,
      _expected_amount: 30000,
      _acknowledge: true,
    }),
  );
  expect(rpc.mock.calls.some(([, args]) => args._action === "record_refund")).toBe(false);
});
it("rejects unconfirmed, premature and wrong-amount payment writes", async () => {
  await expect(
    decideMiss(actor, row, "approve_refund", "검토 사유입니다", false),
  ).rejects.toThrow();
  await expect(decideMiss(actor, row, "record_refund", "검토 사유입니다", true)).rejects.toThrow();
  expect(rpc).not.toHaveBeenCalled();
  rpc.mockResolvedValueOnce(response([{ ...row, amount: 500, status: "refund_pending" }]));
  await expect(decideMiss(actor, row, "approve_refund", "수취 확인했습니다", true)).rejects.toThrow(
    /변경/,
  );
});
it("suppresses staff details, stale identities and unrelated bookings on the participant path", async () => {
  rpc
    .mockResolvedValueOnce(response([{ ...row, reason: "비공개 메모" }], guest))
    .mockResolvedValueOnce(response([row], owner))
    .mockResolvedValueOnce(response([{ ...row, bookingId: teacher }], guest));
  const result = await getMyMiss(guest, row.bookingId!);
  expect(result).not.toHaveProperty("reason");
  expect(result).not.toHaveProperty("depositor");
  expect(result).not.toHaveProperty("history");
  await expect(getMyMiss(guest, row.bookingId!)).rejects.toThrow(/권한/);
  await expect(getMyMiss(guest, row.bookingId!)).rejects.toThrow(/권한/);
});
it("prevents a sanction acknowledgement from a different teacher owner", async () => {
  rpc.mockResolvedValue({
    data: {
      actorId: actor,
      counselorId: teacher,
      ownerId: guest,
      revision: 0,
      events: [],
      activeUntil: null,
      inquiryBlocks: [],
      inquiryBlockCount: 0,
    },
    error: null,
  });
  await expect(
    discipline(actor, { kind: "teacher", id: teacher, ownerId: owner, label: "테스트" }),
  ).rejects.toThrow(/변경/);
});
it("keeps a personal block distinct from a platform action and validates the chosen duration", async () => {
  const rec = {
    actorId: actor,
    customerId: guest,
    label: "민들레",
    revision: 0,
    events: [],
    activeUntil: null,
    sources: [
      {
        channel: "booking",
        category: "other",
        note: "상담사 차단 메모",
        counselorId: teacher,
        name: "서하",
        updatedAt: now,
      },
    ],
  };
  const current = {
    ...rec,
    revision: 1,
    events: [
      {
        action: "suspend",
        createdAt: now,
        id: row.id,
        until: now,
        reason: "운영자 확인 후 정지",
        actorId: actor,
      },
    ],
    activeUntil: now,
  };
  rpc
    .mockResolvedValueOnce(response([]))
    .mockResolvedValueOnce(
      response([
        {
          id: guest,
          label: "민들레",
          ownerId: guest,
          activeUntil: null,
          bookingBlocks: 1,
          inquiryBlocks: 0,
        },
      ]),
    )
    .mockResolvedValueOnce({ data: rec, error: null })
    .mockResolvedValue({ data: current, error: null });
  render(<ConsultReview actor={actor} />);
  await screen.findByText(/해당 상태의 상담이 없어요/);
  fireEvent.click(submit("고객 차단·제재"));
  fireEvent.click(await screen.findByRole("button", { name: /민들레/ }));
  await screen.findByText("상담사 차단 메모");
  expect(rpc.mock.calls.some(([, args]) => args._action === "suspend")).toBe(false);
  fireEvent.click(submit("신규 실시간 신청 정지"));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByRole("textbox")).toHaveValue("");
  fireEvent.change(dialog.getByRole("spinbutton"), { target: { value: "31" } });
  fireEvent.change(dialog.getByRole("textbox"), { target: { value: "운영자 확인 후 정지" } });
  fireEvent.click(dialog.getByRole("checkbox"));
  expect(submit("기간 정지 확정")).toBeDisabled();
  fireEvent.change(dialog.getByRole("spinbutton"), { target: { value: "3" } });
  fireEvent.click(dialog.getByRole("checkbox"));
  fireEvent.click(submit("기간 정지 확정"));
  await waitFor(() => expect(submit("정지 해제")).toBeInTheDocument());
  expect(rpc).toHaveBeenCalledWith(
    "customer_discipline",
    expect.objectContaining({
      _customer: guest,
      _expected: 0,
      _days: 3,
      _nonce: expect.any(String),
      _action: "suspend",
    }),
  );
});
