import type { ComponentType, ReactNode } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({
  owner: "a" as string | null,
  loading: false,
  historyReturn: "/payments/history?status=paid&page=2",
  inquiryRoom: undefined as string | undefined,
  read: vi.fn(),
  rpc: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({ user: mock.owner ? { id: mock.owner } : null, loading: mock.loading }),
}));
vi.mock("@/hooks/use-admin-access", () => ({ useAdminAccess: () => ({ isAdmin: false }) }));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: mock.rpc,
    from: (table: string) => {
      const owner = mock.owner;
      const q = { select: () => q, eq: () => q, maybeSingle: () => mock.read(table, owner) };
      return q;
    },
  },
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({
    options,
    useSearch: () => ({ historyReturn: mock.historyReturn, inquiryRoom: mock.inquiryRoom }),
  }),
  useParams: () => ({ bookingId: "20000000-0000-4000-8000-000000000001" }),
  Link: ({
    to,
    params,
    search,
    children,
    ...props
  }: {
    to: string;
    params?: Record<string, string>;
    search?: Record<string, string>;
    children: ReactNode;
  }) => (
    <a
      {...props}
      href={
        to.replace(/\$(\w+)/g, (_, key: string) => params?.[key] ?? `$${key}`) +
        (search ? "?" + new URLSearchParams(search) : "")
      }
    >
      {children}
    </a>
  ),
}));
import { Route } from "./booking.$bookingId";
const Page = Route.options.component as ComponentType;
function booking(owner: string) {
  return {
    id: "20000000-0000-4000-8000-000000000001",
    user_id: owner,
    booking_date: "2026-11-10",
    booking_time: "10:00:00",
    duration_min: 30,
    party_size: 3,
    price: 10000,
    status: "confirmed",
    memo: `${owner}의 비공개 메모`,
    paid_at: null,
    depositor_name: null,
    payment_method: "bank_transfer",
    payment_status: "paid",
    payment_environment: "live",
    confirmation_basis: "unverified_legacy",
    payment_method_detail: null,
    payment_receipt_url: null,
    refund_amount: null,
    refunded_at: null,
    payment_due_at: null,
    created_at: "2026-11-02T00:00:00Z",
    tarotist_id: "30000000-0000-4000-8000-000000000001",
    contact_phone: null,
  };
}
beforeEach(() => {
  vi.clearAllMocks();
  mock.owner = "a";
  mock.loading = false;
  mock.inquiryRoom = undefined;
  mock.historyReturn = "/payments/history?status=paid&page=2";
  mock.read.mockImplementation(async (table: string, owner: string) => ({
    error: null,
    data:
      table === "bookings"
        ? booking(owner)
        : table === "tarotists"
          ? { name: "상담사" }
          : { display_name: `${owner}의 이름`, phone: `${owner} 연락처` },
  }));
});
describe("booking detail history return and owner lifetime", () => {
  it("returns to the exact validated personal history and leaves existing transactions untouched", async () => {
    render(<Page />);
    await screen.findByText("a의 비공개 메모");
    expect(screen.getByRole("link", { name: "결제내역으로" })).toHaveAttribute(
      "href",
      mock.historyReturn,
    );
    expect(mock.rpc).not.toHaveBeenCalled();
    expect(screen.getByText("3명")).toBeVisible();
    expect(screen.getByText("30분")).toBeVisible();
    expect(screen.getByText("10,000원")).toBeVisible();
    expect(
      screen.queryByRole("link", { name: "같은 선생님에게 다시 예약" }),
    ).not.toBeInTheDocument();
  });
  it("prefills only the counselor when the owner rebooks a completed consultation", async () => {
    mock.read.mockImplementation(async (table: string) => ({
      error: null,
      data: table === "bookings" ? { ...booking("a"), status: "completed" } : null,
    }));
    render(<Page />);
    expect(await screen.findByRole("link", { name: "같은 선생님에게 다시 예약" })).toHaveAttribute(
      "href",
      "/consult?tarotistId=30000000-0000-4000-8000-000000000001",
    );
    expect(mock.rpc).not.toHaveBeenCalled();
  });
  it("takes a signed-in participant back to the same inquiry room without a booking write", async () => {
    mock.historyReturn = "";
    mock.inquiryRoom = "30000000-0000-4000-8000-000000000002";
    render(<Page />);
    await screen.findByText("a의 비공개 메모");
    expect(screen.getByRole("link", { name: "문의방으로 돌아가기" })).toHaveAttribute(
      "href",
      `/messages/${mock.inquiryRoom}`,
    );
    expect(mock.rpc).not.toHaveBeenCalled();
  });
  it("keeps the inquiry room through a guest detail's login without reading a booking", () => {
    mock.owner = null;
    mock.historyReturn = "";
    mock.inquiryRoom = "30000000-0000-4000-8000-000000000002";
    render(<Page />);
    const login = new URL(
      screen.getByRole("link", { name: "로그인하기" }).getAttribute("href")!,
      "https://local.invalid",
    );
    expect(login.searchParams.get("redirectTo")).toBe(
      `/booking/20000000-0000-4000-8000-000000000001?inquiryRoom=${mock.inquiryRoom}`,
    );
    expect(mock.read).not.toHaveBeenCalled();
  });
  it("takes a signed-in participant back to the same inquiry room without a booking write", async () => {
    mock.historyReturn = "";
    mock.inquiryRoom = "30000000-0000-4000-8000-000000000002";
    render(<Page />);
    await screen.findByText("a의 비공개 메모");
    expect(screen.getByRole("link", { name: "문의방으로 돌아가기" })).toHaveAttribute(
      "href",
      `/messages/${mock.inquiryRoom}`,
    );
    expect(mock.rpc).not.toHaveBeenCalled();
  });
  it("keeps the inquiry room through a guest detail's login without reading a booking", () => {
    mock.owner = null;
    mock.historyReturn = "";
    mock.inquiryRoom = "30000000-0000-4000-8000-000000000002";
    render(<Page />);
    const login = new URL(
      screen.getByRole("link", { name: "로그인하기" }).getAttribute("href")!,
      "https://local.invalid",
    );
    expect(login.searchParams.get("redirectTo")).toBe(
      `/booking/20000000-0000-4000-8000-000000000001?inquiryRoom=${mock.inquiryRoom}`,
    );
    expect(mock.read).not.toHaveBeenCalled();
  });
  it("keeps a guest detail's safe history return through login", () => {
    mock.owner = null;
    render(<Page />);
    const url = new URL(
      screen.getByRole("link", { name: "로그인하기" }).getAttribute("href")!,
      "https://local.invalid",
    );
    const returnUrl = new URL(url.searchParams.get("redirectTo")!, "https://local.invalid");
    expect(returnUrl.pathname).toBe("/booking/20000000-0000-4000-8000-000000000001");
    expect(returnUrl.searchParams.get("historyReturn")).toBe(mock.historyReturn);
    expect(mock.read).not.toHaveBeenCalled();
  });
  it.each([
    ["simulation", "simulator_verified", "모의 시험 기록"],
    ["provider_test", "provider_verified", "결제사 시험 기록"],
    ["live", "self_report", "입금 신고 · 확인 전"],
    ["live", "unverified_legacy", "결제 확인 근거 미확인"],
  ])(
    "keeps %s evidence visible beside the existing payment status",
    async (environment, basis, label) => {
      mock.read.mockResolvedValueOnce({
        data: { ...booking("a"), payment_environment: environment, confirmation_basis: basis },
        error: null,
      });
      render(<Page />);
      expect((await screen.findAllByText(label)).length).toBe(2);
      expect(mock.rpc).not.toHaveBeenCalled();
    },
  );
  it("immediately removes the loaded old owner's memo and profile when logged out or switched", async () => {
    const view = render(<Page />);
    await screen.findByText("a 연락처");
    mock.owner = "b";
    view.rerender(<Page />);
    expect(screen.queryByText("a의 비공개 메모")).not.toBeInTheDocument();
    expect(screen.queryByText("a 연락처")).not.toBeInTheDocument();
    await screen.findByText("b의 비공개 메모");
    mock.owner = null;
    view.rerender(<Page />);
    expect(screen.queryByText("b의 비공개 메모")).not.toBeInTheDocument();
  });
  it("discards a late booking read without fetching its old profile after account change", async () => {
    let resolve!: (value: unknown) => void;
    mock.read.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const view = render(<Page />);
    await waitFor(() => expect(mock.read).toHaveBeenCalledTimes(1));
    mock.owner = "b";
    view.rerender(<Page />);
    await screen.findByText("b의 비공개 메모");
    await act(async () => resolve({ data: booking("a"), error: null }));
    expect(screen.queryByText("a의 비공개 메모")).not.toBeInTheDocument();
    expect(
      mock.read.mock.calls.filter(([table, owner]) => table === "profiles" && owner === "a"),
    ).toHaveLength(0);
  });
  it("rejects a forged detail return and retains the existing reserve fallback", () => {
    const parse = Route.options.validateSearch as (raw: Record<string, unknown>) => unknown;
    expect(parse({ historyReturn: "https://outside.invalid" })).toEqual({
      historyReturn: undefined,
    });
  });
});
