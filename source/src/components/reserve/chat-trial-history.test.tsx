import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ChatTrialHistory } from "./chat-trial-history";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
const member = "10000000-0000-4000-8000-000000000001";
const other = "10000000-0000-4000-8000-000000000002";
const counselor = "20000000-0000-4000-8000-000000000001";
const row = {
  id: "30000000-0000-4000-8000-000000000001",
  counselorId: counselor,
  counselorName: "시험 상담사",
  date: "2099-02-02",
  time: "11:00",
  party: 2,
  total: 6000,
  revision: 3,
  active: true,
  canReschedule: true,
};
const ok = (data: unknown) => ({ data, error: null });
const show = () =>
  fireEvent.click(screen.getByRole("button", { name: "15분 채팅 체험 예약 내역" }));
const retry = () =>
  fireEvent.click(screen.getByRole("button", { name: "체험 예약 내역 다시 조회" }));
const writes = () => rpc.mock.calls.filter(([name]) => name === "change_chat_trial");
beforeEach(() => rpc.mockReset());

it("separates loading, failed or malformed reads and a successful empty history and refreshes on a newly created trial", async () => {
  let reject!: () => void;
  rpc
    .mockImplementationOnce(
      () =>
        new Promise((_resolve, fail) => {
          reject = () => fail(new Error("network"));
        }),
    )
    .mockResolvedValueOnce(ok(null))
    .mockResolvedValueOnce(ok([]))
    .mockResolvedValueOnce(ok([row]));
  render(<ChatTrialHistory userId={member} />);
  expect(rpc).not.toHaveBeenCalled();
  show();
  expect(screen.getByText("체험 예약 내역을 불러오는 중입니다.")).toBeVisible();
  expect(screen.queryByText("조회된 15분 체험 예약이 없습니다.")).not.toBeInTheDocument();
  await waitFor(() =>
    expect(rpc).toHaveBeenCalledExactlyOnceWith("list_chat_trials", {
      _actor: member,
      _counselor_id: null,
    }),
  );
  await act(async () => reject());
  expect(await screen.findByRole("alert")).toHaveTextContent("불러오지 못했습니다");
  retry();
  await waitFor(() => expect(rpc).toHaveBeenCalledTimes(2));
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(screen.queryByText("조회된 15분 체험 예약이 없습니다.")).not.toBeInTheDocument();
  retry();
  expect(await screen.findByText("조회된 15분 체험 예약이 없습니다.")).toBeVisible();
  act(() => {
    window.dispatchEvent(new Event("daon:chat-trials-changed"));
  });
  expect(await screen.findByText("시험 상담사 · 2099-02-02 11:00")).toBeVisible();
});

it("moves only the selected customer trial to a chosen 15-minute slot and retains confirmation when the history refresh fails", async () => {
  const changed = {
    ...row,
    id: "30000000-0000-4000-8000-000000000002",
    time: "13:00",
    revision: 6,
  };
  let reads = 0;
  rpc.mockImplementation(async (name: string) => {
    if (name === "get_available_booking_slots") return ok([{ time: "14:00:00", available: true }]);
    if (name === "change_chat_trial") return ok(changed.id);
    reads++;
    if (reads === 2) return { data: null, error: { message: "temporary" } };
    return ok([
      row,
      reads === 1 ? changed : { ...changed, date: "2099-02-03", time: "14:00", revision: 7 },
    ]);
  });
  render(<ChatTrialHistory userId={member} />);
  show();
  const second = within((await screen.findAllByRole("listitem"))[1]);
  fireEvent.click(second.getByRole("button", { name: "일정 변경" }));
  fireEvent.click(await second.findByRole("button", { name: "14:00" }));
  fireEvent.change(second.getByLabelText("체험 예약일"), { target: { value: "2099-02-03" } });
  expect(second.getByRole("button", { name: "선택한 일정으로 변경" })).toBeDisabled();
  fireEvent.click(await second.findByRole("button", { name: "14:00" }));
  fireEvent.click(second.getByRole("button", { name: "선택한 일정으로 변경" }));
  expect(await screen.findByText("체험 예약 일정을 변경했습니다.")).toBeVisible();
  expect(await screen.findByRole("alert")).toHaveTextContent("내역을 불러오지 못했습니다");
  expect(writes()).toEqual([
    [
      "change_chat_trial",
      {
        _actor: member,
        _id: changed.id,
        _revision: 6,
        _date: "2099-02-03",
        _time: "14:00",
        _cancel: false,
      },
    ],
  ]);
  retry();
  expect(await screen.findByText("시험 상담사 · 2099-02-03 14:00")).toBeVisible();
  expect(writes()).toHaveLength(1);
});

it("shows counselor-owned rows, requires cancellation confirmation and checks its receipt without writing twice", async () => {
  let finish!: (v: unknown) => void;
  rpc.mockImplementation((name: string) =>
    name === "list_chat_trials"
      ? Promise.resolve(ok([row]))
      : new Promise((resolve) => {
          finish = resolve;
        }),
  );
  render(<ChatTrialHistory userId={other} counselorId={counselor} />);
  show();
  const listItem = within(await screen.findByRole("listitem"));
  expect(rpc).toHaveBeenCalledExactlyOnceWith("list_chat_trials", {
    _actor: other,
    _counselor_id: counselor,
  });
  expect(listItem.queryByRole("button", { name: "일정 변경" })).not.toBeInTheDocument();
  fireEvent.click(listItem.getByRole("button", { name: "예약 취소" }));
  fireEvent.click(listItem.getByRole("button", { name: "닫기" }));
  expect(writes()).toHaveLength(0);
  fireEvent.click(listItem.getByRole("button", { name: "예약 취소" }));
  const button = listItem.getByRole("button", { name: "체험 예약 취소 확인" });
  fireEvent.click(button);
  fireEvent.click(button);
  expect(writes()).toEqual([
    [
      "change_chat_trial",
      { _actor: other, _id: row.id, _revision: 3, _date: null, _time: null, _cancel: true },
    ],
  ]);
  await act(async () => finish(ok("30000000-0000-4000-8000-000000000099")));
  expect(await screen.findByRole("alert")).toHaveTextContent("변경 결과를 확인하지 못했습니다");
  expect(screen.queryByText("체험 예약을 취소했습니다.")).not.toBeInTheDocument();
  expect(button).toBeDisabled();
  rpc.mockResolvedValue(ok([{ ...row, active: false, revision: 4 }]));
  retry();
  expect(await screen.findByText(/취소됨/)).toBeVisible();
  expect(writes()).toHaveLength(1);
});

it("drops late history content after switching customers and rejects rows outside the counselor scope", async () => {
  let finish!: (v: unknown) => void;
  rpc
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValue(ok([{ ...row, counselorId: "20000000-0000-4000-8000-000000000099" }]));
  const view = render(<ChatTrialHistory userId={member} />);
  show();
  await waitFor(() => expect(rpc).toHaveBeenCalledTimes(1));
  view.rerender(<ChatTrialHistory userId={other} counselorId={counselor} />);
  expect(screen.getByRole("button", { name: "15분 채팅 체험 예약 내역" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await act(async () => finish(ok([row])));
  expect(screen.queryByRole("listitem")).not.toBeInTheDocument();
  show();
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(screen.queryByRole("listitem")).not.toBeInTheDocument();
  expect(writes()).toHaveLength(0);
});

it("keeps an unavailable offer cancellable and reports its acknowledged cancellation when a later read fails", async () => {
  rpc
    .mockResolvedValueOnce(ok([{ ...row, canReschedule: false }]))
    .mockResolvedValueOnce(ok(row.id))
    .mockRejectedValueOnce(new Error("offline"));
  render(<ChatTrialHistory userId={member} />);
  show();
  expect(await screen.findByRole("listitem")).toBeVisible();
  expect(screen.queryByRole("button", { name: "일정 변경" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "예약 취소" }));
  fireEvent.click(screen.getByRole("button", { name: "체험 예약 취소 확인" }));
  expect(await screen.findByText("체험 예약을 취소했습니다.")).toBeVisible();
  expect(await screen.findByRole("alert")).toHaveTextContent("내역을 불러오지 못했습니다");
  expect(
    screen.queryByText("예약 변경 결과를 확인하지 못했습니다.", { exact: false }),
  ).not.toBeInTheDocument();
  expect(writes()).toHaveLength(1);
});
