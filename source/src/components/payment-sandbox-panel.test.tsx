import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  status: vi.fn(),
  create: vi.fn(),
  reconcile: vi.fn(),
  simulate: vi.fn(),
  cancel: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@/lib/payment-sandbox.functions", () => ({
  sandboxStatusFn: mocks.status,
  sandboxCreateOrderFn: mocks.create,
  sandboxReconcileFn: mocks.reconcile,
  sandboxSimulateFn: mocks.simulate,
  sandboxCancelFn: mocks.cancel,
}));
import { PaymentSandboxPanel } from "./payment-sandbox-panel";
const order = {
  order_id: "tst_60000000-0000-4000-8000-000000000001",
  booking_id: "30000000-0000-4000-8000-000000000001",
  environment: "provider_test",
  provider: "toss",
  expected_amount: 50000,
  currency: "KRW",
  issue_state: "issued",
  provider_status: "WAITING_FOR_DEPOSIT",
  balance_amount: 50000,
  account_label: "X-TEST",
  exception_code: null,
  last_received_at: null,
  last_verified_at: null,
  last_processed_at: null,
  last_checked_at: null,
  last_error_code: null,
  booking_status: "pending_payment",
  payment_status: "unpaid",
  confirmation_basis: "unverified_legacy",
  history: [],
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.create.mockResolvedValue({ orderId: order.order_id });
  mocks.reconcile.mockResolvedValue({ changed: false });
  mocks.simulate.mockResolvedValue({ simulated: true, providerVerified: false });
  mocks.cancel.mockReset().mockResolvedValue({ state: "succeeded" });
});
it("fails closed when isolation configuration is unavailable", async () => {
  mocks.status.mockResolvedValue({
    enabled: false,
    mode: null,
    reason: "격리 설정 필요: synthetic-private-config-detail",
    orders: [order],
  });
  render(<PaymentSandboxPanel admin />);
  expect(
    await screen.findByText("테스트 결제를 사용할 수 없어요. 테스트 환경 설정을 확인해 주세요."),
  ).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /테스트 계좌 발급/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "이 테스트 결제 취소" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "선택한 모의 이벤트 실행" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "이 주문 재조회·대조" })).not.toBeInTheDocument();
  expect(screen.queryByText(/synthetic-private-config-detail/)).not.toBeInTheDocument();
  expect(screen.queryByText(order.order_id)).not.toBeInTheDocument();
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.cancel).not.toHaveBeenCalled();
  expect(mocks.simulate).not.toHaveBeenCalled();
  expect(mocks.reconcile).not.toHaveBeenCalled();
});
it("provider mode instructs the official manual step and never offers a local deposit button", async () => {
  mocks.status.mockResolvedValue({
    enabled: true,
    mode: "provider_test",
    reason: null,
    orders: [order],
  });
  render(<PaymentSandboxPanel bookingId={order.booking_id} admin />);
  expect(await screen.findByText("WAITING_FOR_DEPOSIT")).toBeInTheDocument();
  expect(
    screen.getByText(/위 금액은 입금 사실이나 은행 잔액을 증명하지 않습니다/),
  ).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "토스 개발자센터" })).toHaveAttribute(
    "href",
    "https://developers.tosspayments.com/",
  );
  expect(screen.queryByRole("button", { name: "선택한 모의 이벤트 실행" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "이 주문 재조회·대조" }));
  await waitFor(() =>
    expect(mocks.reconcile).toHaveBeenCalledWith({ data: { orderId: order.order_id } }),
  );
  expect(mocks.simulate).not.toHaveBeenCalled();
});
it("a pending cancellation survives reload and uses the persisted request ID and amount", async () => {
  const pending = {
    request_id: "70000000-0000-4000-8000-000000000001",
    amount: 10000,
    state: "uncertain",
  };
  mocks.status.mockResolvedValue({
    enabled: true,
    mode: "provider_test",
    reason: null,
    orders: [
      {
        ...order,
        provider_status: "PARTIAL_CANCELED",
        refund_status: "PENDING",
        pending_cancellation: pending,
      },
    ],
  });
  render(<PaymentSandboxPanel admin />);
  fireEvent.click(await screen.findByRole("button", { name: "같은 테스트 취소 요청 재시도" }));
  await waitFor(() =>
    expect(mocks.cancel).toHaveBeenCalledWith({
      data: { orderId: order.order_id, requestId: pending.request_id, amount: 10000 },
    }),
  );
  expect(await screen.findByText("PENDING")).toBeInTheDocument();
  expect(screen.getByText(/테스트 상태는 실제 환불 송금의 증거가 아닙니다/)).toBeInTheDocument();
});
it("double clicks send one cancellation; an uncertain response retries the same request without a new ID", async () => {
  mocks.status.mockResolvedValue({
    enabled: true,
    mode: "provider_test",
    reason: null,
    orders: [order],
  });
  let finish!: (result: { state: string }) => void;
  mocks.cancel.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  render(<PaymentSandboxPanel admin />);
  const button = await screen.findByRole("button", { name: "이 테스트 결제 취소" });
  fireEvent.click(button);
  fireEvent.click(button);
  expect(mocks.cancel).toHaveBeenCalledTimes(1);
  const first = mocks.cancel.mock.calls[0][0];
  finish({ state: "uncertain" });
  expect(await screen.findByRole("alert")).toHaveTextContent("취소 결과 미확정");
  fireEvent.click(await screen.findByRole("button", { name: "같은 테스트 취소 요청 재시도" }));
  await waitFor(() => expect(mocks.cancel).toHaveBeenCalledTimes(2));
  expect(mocks.cancel.mock.calls[1][0]).toEqual(first);
});
it("missing synthetic refund configuration stays blocked without claiming cancellation success or blocking issuance", async () => {
  mocks.status.mockResolvedValue({
    enabled: true,
    mode: "provider_test",
    reason: null,
    orders: [order],
  });
  mocks.cancel.mockResolvedValue({
    state: "blocked",
    reason: "verified_synthetic_refund_destination_required",
  });
  render(<PaymentSandboxPanel bookingId={order.booking_id} admin />);
  fireEvent.click(await screen.findByRole("button", { name: "이 테스트 결제 취소" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "테스트 환불 계좌가 설정되지 않았어요. 관리자에게 테스트 환경 설정을 요청해 주세요.",
  );
  expect(screen.queryByText(/테스트 취소 응답을 확인했습니다/)).not.toBeInTheDocument();
  expect(
    screen.queryByText(/verified_synthetic_refund_destination_required/),
  ).not.toBeInTheDocument();
  expect(mocks.cancel).toHaveBeenCalledTimes(1);
  expect(await screen.findByText("WAITING_FOR_DEPOSIT")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "테스트 계좌 발급 / 기존 주문 복구" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "이 주문 재조회·대조" })).toBeEnabled();
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.simulate).not.toHaveBeenCalled();
});
it("a transport error remains an error and ordinary customers cannot see provider cancellation controls", async () => {
  mocks.status.mockResolvedValue({
    enabled: true,
    mode: "provider_test",
    reason: null,
    orders: [order],
  });
  const view = render(<PaymentSandboxPanel />);
  await screen.findByText("WAITING_FOR_DEPOSIT");
  expect(screen.queryByRole("button", { name: "이 테스트 결제 취소" })).not.toBeInTheDocument();
  view.rerender(<PaymentSandboxPanel admin />);
  mocks.cancel.mockRejectedValueOnce(new Error("synthetic transport failure"));
  fireEvent.click(screen.getByRole("button", { name: "이 테스트 결제 취소" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("처리를 완료하지 못했습니다");
  expect(screen.queryByText(/테스트 취소 응답을 확인했습니다/)).not.toBeInTheDocument();
});
it("a simulation failure stays an error and does not fabricate payment success", async () => {
  mocks.status.mockResolvedValue({
    enabled: true,
    mode: "simulation",
    reason: null,
    orders: [{ ...order, environment: "simulation", provider: "simulator" }],
  });
  mocks.simulate.mockRejectedValueOnce(new Error("provider_failure"));
  render(<PaymentSandboxPanel admin />);
  fireEvent.click(await screen.findByRole("button", { name: "선택한 모의 이벤트 실행" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("처리를 완료하지 못했습니다");
  expect(screen.getByText("WAITING_FOR_DEPOSIT")).toBeInTheDocument();
});
