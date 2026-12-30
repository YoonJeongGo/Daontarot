import { fireEvent, screen, render, within, waitFor } from "@testing-library/react";
import { it, expect, vi, beforeEach } from "vitest";
import { CashReview } from "./cash-review";
import { readCredits, matchReceipt } from "@/lib/bank-statement";
const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
const actor = "10000000-0000-4000-8000-000000000001";
const booking = "20000000-0000-4000-8000-000000000001";
const item = {
  id: booking,
  price: 30000,
  teacher: "예시 선생님",
  depositor: "입금예시",
  reportedAt: "2026-12-30T12:00:00Z",
  instant: true,
  flagged: false,
  slot: "2026-12-30T12:05:00Z",
  claimedAt: null,
  mine: false,
  receiptHint: null,
  payoutHint: null,
  refundedAt: null,
  step: "verify",
};
const evidence = "거래번호,입금자명,입금액\nBANK-001,입금예시,30000";
beforeEach(() => {
  rpc.mockReset();
  window.history.replaceState(null, "", "/admin");
});
it("대조 파일의 금액·이름·거래 중복과 여러 예약에 같은 입금이 대응하는 상황을 구분한다", () => {
  const rows = readCredits(evidence);
  expect(matchReceipt(rows, [item], item)).toEqual(rows[0]);
  expect(matchReceipt(rows, [item, item], item)).toBe("ambiguous");
  expect(matchReceipt(rows, [item], { ...item, price: 50000 })).toBeNull();
  expect(matchReceipt(readCredits(evidence + "\nBANK-002,입금예시,30000"), [item], item)).toBe(
    "ambiguous",
  );
  for (const text of [
    evidence + "\nBANK-001,입금예시,30000",
    evidence.replace("30000", "-30000"),
    evidence.replace("입금액", "출금액"),
    evidence.replace("30000", ""),
  ])
    expect(() => readCredits(text)).toThrow();
});
async function open(row = item) {
  const change = vi.fn();
  rpc.mockResolvedValue({ data: { actorId: actor, items: [row] }, error: null });
  render(<CashReview actor={actor} onChange={change} />);
  fireEvent.click(await screen.findByRole("button", { name: /송금 대기 .*보기/ }));
  return change;
}
it("실거래 금액 일치, 거래번호, 대조 동의가 모두 필요하다", async () => {
  const changed = await open();
  fireEvent.click(screen.getByRole("button", { name: "입금 대조 후 확정" }));
  const dialog = within(screen.getByRole("dialog")),
    confirm = dialog.getByRole("button", { name: "입금 대조 후 확정" });
  expect(confirm).toBeDisabled();
  fireEvent.change(dialog.getByLabelText("입금 거래번호"), { target: { value: "BANK-0123" } });
  fireEvent.click(dialog.getByRole("checkbox"));
  const amount = dialog.getByLabelText(/실제 입금액/);
  fireEvent.change(amount, { target: { value: "-30000" } });
  expect(confirm).toBeDisabled();
  fireEvent.change(amount, { target: { value: "30000" } });
  expect(confirm).toBeEnabled();
  rpc.mockResolvedValueOnce({ data: null, error: { message: "DUPLICATE_REFERENCE" } });
  fireEvent.click(confirm);
  expect(await dialog.findByRole("alert")).toHaveTextContent(/이미 사용한 거래번호/);
  expect(changed).not.toHaveBeenCalled();
  rpc.mockResolvedValueOnce({
    data: { actorId: actor, bookingId: booking, action: "verify", duplicate: false },
    error: null,
  });
  fireEvent.click(confirm);
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  expect(rpc).toHaveBeenCalledWith("review_cash_booking", {
    _actor: actor,
    _booking: booking,
    _action: "verify",
    _amount: 30000,
    _reference: "BANK-0123",
    _acknowledge: true,
  });
});
it("다른 운영자가 송금 중인 예약에는 중복 이체 동작을 노출하지 않는다", async () => {
  await open({ ...item, step: "payout" });
  expect(screen.getByText(/다른 관리자가 송금/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "송금 완료 기록" })).toBeNull();
});
it("담당 지정과 송금 완료를 구분하고 출금 증빙 없이 완료할 수 없다", async () => {
  await open({ ...item, step: "payout", mine: true });
  fireEvent.click(screen.getByRole("button", { name: "송금 완료 기록" }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.click(dialog.getByRole("checkbox"));
  fireEvent.change(dialog.getByLabelText(/실제 송금액/), { target: { value: "30000" } });
  expect(dialog.getByRole("button", { name: "송금 완료 기록" })).toBeDisabled();
  fireEvent.change(dialog.getByLabelText("출금 거래번호"), { target: { value: "OUT-123" } });
  expect(dialog.getByRole("button", { name: "송금 완료 기록" })).toBeEnabled();
});
it("파일의 단일 일치 후보와 다른 거래번호로는 확정되지 않는다", async () => {
  await open();
  fireEvent.change(screen.getByLabelText("입금 내역 파일"), {
    target: { files: [{ size: 100, text: async () => evidence }] },
  });
  await screen.findByText(/이름·금액 일치 후보/);
  fireEvent.click(screen.getByRole("button", { name: "입금 대조 후 확정" }));
  const dialog = within(screen.getByRole("dialog")),
    confirm = dialog.getByRole("button", { name: "입금 대조 후 확정" });
  fireEvent.click(dialog.getByRole("checkbox"));
  fireEvent.change(dialog.getByLabelText(/실제 입금액/), { target: { value: "30000" } });
  const reference = dialog.getByLabelText("입금 거래번호");
  fireEvent.change(reference, { target: { value: "BANK-999" } });
  expect(confirm).toBeDisabled();
  fireEvent.change(reference, { target: { value: "bank-001" } });
  expect(confirm).toBeEnabled();
});
