import { useState, type ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  paymentHistoryDefaults,
  type PaymentHistoryQuery,
  type PaymentHistoryResult,
} from "@/lib/payment-history";
const mock = vi.hoisted(() => ({
  owner: "a" as string | null,
  loading: false,
  read: vi.fn(),
  onQuery: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({ user: mock.owner ? { id: mock.owner } : null, loading: mock.loading }),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/payment-history.functions", () => ({ paymentHistoryFn: mock.read }));
vi.mock("./site-header", () => ({ SiteHeader: () => null }));
vi.mock("./site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    params,
    search,
    children,
  }: {
    to: string;
    params?: Record<string, string>;
    search?: Record<string, string>;
    children: ReactNode;
  }) => (
    <a
      href={
        to.replace("$bookingId", params?.bookingId ?? "") +
        (search ? "?" + new URLSearchParams(search) : "")
      }
    >
      {children}
    </a>
  ),
}));
import { PaymentHistoryPage } from "./payment-history";
const id = "20000000-0000-4000-8000-000000000001";
const response = (actorId = mock.owner ?? "a", page = 1): PaymentHistoryResult => ({
  actorId,
  page,
  size: 10,
  total: 16,
  items: [
    {
      id,
      created_at: "2026-11-02T00:00:00Z",
      booking_date: "2026-11-10",
      booking_time: "10:00:00",
      party_size: 3,
      duration_min: 30,
      status: "confirmed",
      price: 10000,
      payment_status: "paid",
      paid_at: null,
      cancelled_at: null,
      refund_amount: 5000,
      refunded_at: null,
      payment_environment: "live",
      confirmation_basis: "unverified_legacy",
      counselorName: `${actorId}의 상담사`,
    },
  ],
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function Routed({ initial = paymentHistoryDefaults }: { initial?: PaymentHistoryQuery }) {
  const [query, setQuery] = useState(initial);
  return (
    <PaymentHistoryPage
      query={query}
      onQuery={(next) => {
        mock.onQuery(next);
        setQuery(next);
      }}
    />
  );
}
beforeEach(() => {
  vi.clearAllMocks();
  mock.owner = "a";
  mock.loading = false;
  mock.read.mockImplementation(async ({ data }: { data: PaymentHistoryQuery }) =>
    response(mock.owner ?? "a", data.page),
  );
});
describe("personal payment history read UI with mocked caller responses", () => {
  it("shows a guest login wall preserving list filters and never requests private data", () => {
    mock.owner = null;
    render(<Routed initial={{ ...paymentHistoryDefaults, page: 2, status: "paid" }} />);
    expect(screen.getByRole("link", { name: "로그인" })).toHaveAttribute(
      "href",
      "/login?redirectTo=%2Fpayments%2Fhistory%3Fstatus%3Dpaid%26page%3D2",
    );
    expect(mock.read).not.toHaveBeenCalled();
  });
  it("waits for auth and discards previously shown rows during revalidation", async () => {
    const view = render(<Routed />);
    await screen.findByText("a의 상담사");
    mock.loading = true;
    view.rerender(<Routed />);
    expect(screen.queryByText("a의 상담사")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("로그인 상태");
  });
  it("shows recorded payment and uncertain refund facts without claiming verified live payment", async () => {
    render(<Routed />);
    await screen.findByText("a의 상담사");
    expect(screen.getByText("결제 확인 근거 미확인")).toBeVisible();
    expect(screen.getByText("3명 · 30분")).toBeVisible();
    expect(screen.getByText("10,000원")).toBeVisible();
    expect(screen.getByText("환불 금액 기록 · 완료 미확인 · 5,000원")).toBeVisible();
    expect(screen.queryByText("환불 완료 기록")).not.toBeInTheDocument();
    expect(screen.queryByText("실거래 검증")).not.toBeInTheDocument();
  });
  it("keeps filters for next page and detail, resetting page only when applying changed filters", async () => {
    render(<Routed initial={{ ...paymentHistoryDefaults, environment: "live" }} />);
    await screen.findByText("a의 상담사");
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    await waitFor(() =>
      expect(mock.read).toHaveBeenLastCalledWith({
        data: { ...paymentHistoryDefaults, environment: "live", page: 2 },
      }),
    );
    await screen.findByText("a의 상담사");
    const detail = new URL(
      screen.getByRole("link", { name: "예약 상세" }).getAttribute("href")!,
      "https://local.invalid",
    );
    expect(detail.searchParams.get("historyReturn")).toBe(
      "/payments/history?environment=live&page=2",
    );
    fireEvent.change(screen.getByRole("combobox", { name: "상태" }), {
      target: { value: "cancelled" },
    });
    fireEvent.click(screen.getByRole("button", { name: "조회" }));
    await waitFor(() =>
      expect(mock.read).toHaveBeenLastCalledWith({
        data: { ...paymentHistoryDefaults, environment: "live", status: "cancelled", page: 1 },
      }),
    );
  });
  it("keeps invalid date input visible and does not perform an invalid request", async () => {
    render(<Routed />);
    await screen.findByText("a의 상담사");
    fireEvent.change(screen.getByLabelText("시작일"), { target: { value: "2026-11-03" } });
    fireEvent.change(screen.getByLabelText("종료일"), { target: { value: "2026-11-02" } });
    fireEvent.click(screen.getByRole("button", { name: "조회" }));
    expect(screen.getByRole("alert")).toHaveTextContent("시작일");
    expect(mock.read).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("시작일")).toHaveValue("2026-11-03");
  });
  it("offers explicit first page recovery for an empty excessive page", async () => {
    mock.read.mockImplementation(async ({ data }: { data: PaymentHistoryQuery }) => ({
      ...response("a", data.page),
      total: 0,
      items: [],
    }));
    render(<Routed initial={{ ...paymentHistoryDefaults, page: 10 }} />);
    await screen.findByText("이 페이지에는 내역이 없어요.");
    fireEvent.click(screen.getByRole("button", { name: "첫 페이지로" }));
    await screen.findByText("조건에 맞는 내역이 없어요.");
    expect(mock.onQuery).toHaveBeenLastCalledWith(paymentHistoryDefaults);
  });
  it("provides an explicit sanitized retry after a failed read", async () => {
    mock.read.mockRejectedValueOnce(new Error("private payment key"));
    render(<Routed />);
    expect(await screen.findByRole("alert")).not.toHaveTextContent("private payment key");
    fireEvent.click(screen.getByRole("button", { name: "다시 불러오기" }));
    await screen.findByText("a의 상담사");
    expect(mock.read).toHaveBeenCalledTimes(2);
  });
  it("masks a loaded old owner immediately and ignores their delayed response after switching accounts", async () => {
    const old = deferred<PaymentHistoryResult>();
    mock.read.mockReturnValueOnce(old.promise);
    const view = render(<Routed />);
    await waitFor(() => expect(mock.read).toHaveBeenCalledTimes(1));
    mock.owner = "b";
    view.rerender(<Routed />);
    await screen.findByText("b의 상담사");
    await act(async () => old.resolve(response("a")));
    expect(screen.queryByText("a의 상담사")).not.toBeInTheDocument();
    mock.owner = null;
    view.rerender(<Routed />);
    expect(screen.queryByText("b의 상담사")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "로그인" })).toBeVisible();
  });
  it("rejects a reply belonging to another actor instead of displaying their rows", async () => {
    mock.read.mockResolvedValue(response("other"));
    render(<Routed />);
    await screen.findByRole("alert");
    expect(screen.queryByText("other의 상담사")).not.toBeInTheDocument();
  });
  it("ignores an old-filter response when a new filter is submitted", async () => {
    const old = deferred<PaymentHistoryResult>();
    mock.read.mockReturnValueOnce(old.promise);
    render(<Routed />);
    await waitFor(() => expect(mock.read).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByRole("combobox", { name: "상태" }), {
      target: { value: "refunded" },
    });
    mock.read.mockResolvedValue({ ...response(), items: [], total: 0 });
    fireEvent.click(screen.getByRole("button", { name: "조회" }));
    await screen.findByText("조건에 맞는 내역이 없어요.");
    await act(async () => old.resolve(response()));
    expect(screen.queryByText("a의 상담사")).not.toBeInTheDocument();
  });
});
