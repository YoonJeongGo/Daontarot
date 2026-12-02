import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "jest-axe";
import type { BenefitDashboard, BenefitPolicy } from "@/lib/benefits";
import { benefitNotice } from "@/lib/benefits";
const mocks = vi.hoisted(() => ({
  user: { id: "owner-a" } as { id: string } | null,
  admin: false,
  dashboard: vi.fn(),
  points: vi.fn(),
  attend: vi.fn(),
  exchange: vi.fn(),
  usage: vi.fn(),
  applyPass: vi.fn(),
  coupon: vi.fn(),
  adminDashboard: vi.fn(),
  create: vi.fn(),
  select: vi.fn(),
  navigate: vi.fn(),
  loading: false,
  error: null as string | null,
}));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
  Link: ({
    to,
    search,
    children,
    ...props
  }: {
    to: string;
    search?: Record<string, string>;
    children: ReactNode;
  }) => (
    <a href={to + (search ? "?" + new URLSearchParams(search).toString() : "")} {...props}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({ user: mocks.user, loading: mocks.loading, error: mocks.error }),
}));
vi.mock("@/hooks/use-admin-access", () => ({
  useAdminAccess: () => ({ isAdmin: mocks.admin, userId: mocks.user?.id, loading: false }),
}));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => <header /> }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => <footer /> }));
vi.mock("@/lib/benefits.functions", () => ({
  benefitDashboardFn: mocks.dashboard,
  benefitPointHistoryFn: mocks.points,
  benefitAttendFn: mocks.attend,
  benefitExchangeFn: mocks.exchange,
  trialConsultPassUsageFn: mocks.usage,
  applyTrialConsultPassFn: mocks.applyPass,
  benefitCouponActionFn: mocks.coupon,
  benefitAdminDashboardFn: mocks.adminDashboard,
  benefitCreatePolicyFn: mocks.create,
  benefitSelectPolicyFn: mocks.select,
}));
import { BenefitAdminPage, BenefitsPage } from "./benefits-center";
import { TrialPassBookings } from "./trial-pass-bookings";
const id = "10000000-0000-4000-8000-000000000001";
const policy: BenefitPolicy = {
  id,
  version: 1,
  title: "시험 쿠폰",
  attendancePoints: 100,
  couponCost: 40,
  totalStock: 5,
  perUserLimit: 2,
  validDays: 7,
  createdAt: "2026-10-29T00:00:00Z",
};
const dashboard: BenefitDashboard = {
  available: true,
  testMode: true,
  policy,
  balance: 100,
  attendedToday: false,
  day: "2026-10-29",
  coupons: [],
  events: [],
  total: 0,
  page: 1,
  size: 20,
  stockRemaining: 5,
  myPolicyIssued: 0,
};
beforeEach(() => {
  mocks.loading = false;
  mocks.error = null;
  vi.clearAllMocks();
  sessionStorage.clear();
  mocks.user = { id: "owner-a" };
  mocks.admin = false;
  mocks.dashboard.mockResolvedValue(dashboard);
  mocks.attend.mockResolvedValue({});
  mocks.exchange.mockResolvedValue({});
  mocks.coupon.mockResolvedValue({});
  mocks.create.mockResolvedValue(policy);
  mocks.select.mockResolvedValue({});
  mocks.adminDashboard.mockResolvedValue({
    available: true,
    testMode: true,
    activePolicyId: null,
    revision: 3,
    policies: [policy],
    events: [],
    total: 0,
    page: 1,
    size: 20,
    participants: 2,
  });
});
describe("benefit customer and admin flow", () => {
  it("loads an exchanged pass on demand and shows the refreshed booking after use", async () => {
    const booking = { bookingId: "booking-a", date: "2026-12-02", time: "10:00" };
    mocks.usage
      .mockResolvedValueOnce({ eligible: [booking], history: [] })
      .mockResolvedValueOnce({ eligible: [], history: [{ ...booking, returnedAt: null }] });
    mocks.applyPass.mockResolvedValueOnce({});
    render(<TrialPassBookings actorId="owner-a" passId={id} />);
    expect(mocks.usage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "교환한 상담권 보기" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "2026-12-02 10:00 시험 예약에 사용" }),
    );
    expect(await screen.findByText("시험 예약에 사용 중")).toBeVisible();
    expect(mocks.applyPass).toHaveBeenCalledWith({
      data: {
        id,
        bookingId: "booking-a",
        expectedActorId: "owner-a",
        requestId: expect.any(String),
      },
    });
    expect(mocks.usage).toHaveBeenCalledTimes(2);
  });

  it("offers a retry after a read error and shows empty eligibility only after success", async () => {
    mocks.usage.mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce({
      eligible: [],
      history: [],
    });
    render(<TrialPassBookings actorId="owner-a" passId={id} />);
    fireEvent.click(screen.getByRole("button", { name: "교환한 상담권 보기" }));
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(screen.queryByText("상담권을 사용할 수 있는 시험 예약이 없어요.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "다시 불러오기" }));
    expect(await screen.findByText("상담권을 사용할 수 있는 시험 예약이 없어요.")).toBeVisible();
    expect(mocks.applyPass).not.toHaveBeenCalled();
  });

  it("waits for a matching caller before showing point history after a bearer mismatch", async () => {
    mocks.points
      .mockRejectedValueOnce(new Error(benefitNotice("BENEFIT_ACTOR_CHANGED")))
      .mockResolvedValueOnce({
        available: true,
        balance: 53,
        total: 0,
        events: [],
        size: 20,
        page: 1,
      });
    render(<BenefitsPage pointPage={1} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("계정이 변경됐어요");
    expect(screen.queryByText("시험 포인트 잔액")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "다시 불러오기" }));
    expect(await screen.findByText("53 P")).toBeVisible();
    expect(mocks.points.mock.calls.map(([request]) => request)).toEqual(
      [1, 2].map(() => ({ data: { page: 1, expectedActorId: "owner-a" } })),
    );
  });
  it("preserves the requested private history page through login and refresh without coupon actions", async () => {
    mocks.user = null;
    const view = render(<BenefitsPage pointPage={2} />);
    await waitFor(() =>
      expect(mocks.navigate).toHaveBeenCalledWith({
        to: "/login",
        search: { redirectTo: "/benefits?view=points&page=2" },
        replace: true,
      }),
    );
    expect(mocks.points).not.toHaveBeenCalled();
    mocks.user = { id: "owner-a" };
    const points = {
      available: true,
      balance: 174,
      total: 21,
      size: 20,
      page: 2,
      events: [
        {
          id: 5,
          kind: "attendance",
          points: 7,
          balanceAfter: 7,
          createdAt: policy.createdAt,
          policyVersion: 1,
        },
      ],
    };
    mocks.points.mockResolvedValue(points);
    view.rerender(<BenefitsPage pointPage={2} />);
    expect(await screen.findByText("174 P")).toBeVisible();
    expect(screen.getByText("+7 P")).toBeVisible();
    expect(screen.queryByRole("button", { name: "쿠폰 교환" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "새로고침" }));
    await waitFor(() => expect(mocks.points).toHaveBeenCalledTimes(2));
    expect(mocks.points).toHaveBeenLastCalledWith({
      data: { page: 2, expectedActorId: "owner-a" },
    });
    fireEvent.click(screen.getByRole("button", { name: "이전" }));
    expect(mocks.navigate).toHaveBeenLastCalledWith({
      to: "/benefits",
      search: { view: "points", page: undefined },
    });
    expect(mocks.dashboard).not.toHaveBeenCalled();
  });
  it("masks another account's delayed balance and recovers from an out-of-range page", async () => {
    let release!: (value: unknown) => void;
    mocks.points.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const view = render(<BenefitsPage pointPage={8} />);
    await waitFor(() => expect(mocks.points).toHaveBeenCalled());
    mocks.user = { id: "owner-b" };
    mocks.points.mockResolvedValue({
      available: true,
      balance: 4,
      total: 0,
      events: [],
      size: 20,
      page: 8,
    });
    view.rerender(<BenefitsPage pointPage={8} />);
    expect(await screen.findByText("4 P")).toBeVisible();
    await act(async () =>
      release({ available: true, balance: 91234, total: 0, events: [], size: 20, page: 8 }),
    );
    expect(screen.queryByText("91,234 P")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "첫 페이지로" }));
    expect(mocks.navigate).toHaveBeenLastCalledWith({
      to: "/benefits",
      search: { view: "points", page: undefined },
    });
    mocks.points.mockRejectedValueOnce(new Error("다시 로그인해 주세요."));
    fireEvent.click(screen.getByRole("button", { name: "새로고침" }));
    expect(await screen.findByRole("link", { name: "로그인" })).toHaveAttribute(
      "href",
      "/login?redirectTo=%2Fbenefits%3Fview%3Dpoints%26page%3D8",
    );
    expect(screen.queryByText("4 P")).not.toBeInTheDocument();
  });
  it("preserves access errors, hides failed lists, and retries without issuing benefits", async () => {
    mocks.dashboard.mockRejectedValueOnce(new Error(benefitNotice("SUPPORT_FORBIDDEN")));
    const view = render(<BenefitsPage couponView />);
    expect(await screen.findByRole("alert")).toHaveTextContent("접근 권한이 없어요.");
    expect(screen.queryByText("보유한 쿠폰이 없어요.")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "다시 불러오기" }));
    await screen.findByText("보유한 쿠폰이 없어요.");
    expect(mocks.attend).not.toHaveBeenCalled();
    expect(mocks.exchange).not.toHaveBeenCalled();
    expect(mocks.coupon).not.toHaveBeenCalled();
    view.unmount();

    mocks.dashboard.mockRejectedValueOnce(new Error("private database detail"));
    render(<BenefitsPage couponView />);
    expect(await screen.findByRole("alert")).toHaveTextContent("혜택을 불러오지 못했어요.");
    expect(
      screen.queryByText(/private database detail|보유한 쿠폰이 없어요/),
    ).not.toBeInTheDocument();
  });
  it("shows a paused policy independently from an eligible empty wallet", async () => {
    mocks.dashboard.mockResolvedValue({ ...dashboard, policy: null });
    const view = render(<BenefitsPage couponView />);
    expect(await screen.findByText("보유한 쿠폰이 없어요.")).toBeVisible();
    expect(screen.getByText("새로운 적립과 교환이 잠시 중지됐어요.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "출석하기" })).not.toBeInTheDocument();
    view.unmount();

    mocks.dashboard.mockResolvedValue({ available: false, testMode: true });
    render(<BenefitsPage couponView />);
    expect(await screen.findByText("지금은 혜택을 이용할 수 없어요.")).toBeVisible();
    expect(screen.queryByText("보유한 쿠폰이 없어요.")).not.toBeInTheDocument();
    expect(screen.queryByText("새로운 적립과 교환이 잠시 중지됐어요.")).not.toBeInTheDocument();
  });
  it("keeps the wallet destination on session-expiry login and clears a late previous-account error", async () => {
    mocks.dashboard.mockRejectedValueOnce(new Error("다시 로그인해 주세요."));
    const view = render(<BenefitsPage couponView />);
    expect(await screen.findByRole("alert")).toHaveTextContent("다시 로그인해 주세요.");
    expect(screen.getByRole("link", { name: "로그인" })).toHaveAttribute(
      "href",
      "/login?redirectTo=%2Fbenefits%3Fview%3Dcoupons",
    );
    let reject!: (error: Error) => void;
    mocks.dashboard.mockImplementationOnce(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    );
    fireEvent.click(screen.getByRole("button", { name: "다시 불러오기" }));
    await waitFor(() => expect(mocks.dashboard).toHaveBeenCalledTimes(2));
    mocks.user = { id: "owner-b" };
    mocks.dashboard.mockResolvedValue(dashboard);
    view.rerender(<BenefitsPage couponView />);
    await screen.findByText("보유한 쿠폰이 없어요.");
    await act(async () => {
      reject(new Error("접근 권한이 없어요."));
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText("보유한 쿠폰이 없어요.")).toBeVisible();
  });
  it("removes a loaded private wallet while Auth rechecks and ignores its late error after logout", async () => {
    mocks.dashboard.mockResolvedValue({
      ...dashboard,
      coupons: [
        {
          id,
          title: "FIRST-ACCOUNT-COUPON",
          policyVersion: 1,
          cost: 40,
          status: "available",
          revision: 1,
          expiresAt: "2030-01-01T00:00:00Z",
          issuedAt: "2026-10-29T00:00:00Z",
        },
      ],
    });
    const view = render(<BenefitsPage couponView />);
    await screen.findByText("FIRST-ACCOUNT-COUPON");
    mocks.loading = true;
    view.rerender(<BenefitsPage couponView />);
    expect(screen.queryByText("FIRST-ACCOUNT-COUPON")).not.toBeInTheDocument();
    expect(mocks.navigate).not.toHaveBeenCalled();
    let reject!: (error: Error) => void;
    mocks.dashboard.mockImplementationOnce(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    );
    mocks.loading = false;
    view.rerender(<BenefitsPage couponView />);
    await waitFor(() => expect(mocks.dashboard).toHaveBeenCalledTimes(2));
    mocks.user = null;
    view.rerender(<BenefitsPage couponView />);
    await act(async () => {
      reject(new Error("다시 로그인해 주세요."));
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText("FIRST-ACCOUNT-COUPON")).not.toBeInTheDocument();
    expect(mocks.navigate).toHaveBeenCalledTimes(1);
  });
  it("waits for Auth and redirects coupon entry once without loading private coupons", async () => {
    mocks.user = null;
    mocks.loading = true;
    const view = render(<BenefitsPage couponView />);
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.dashboard).not.toHaveBeenCalled();
    mocks.loading = false;
    view.rerender(<BenefitsPage couponView />);
    await waitFor(() =>
      expect(mocks.navigate).toHaveBeenCalledWith({
        to: "/login",
        search: { redirectTo: "/benefits?view=coupons" },
        replace: true,
      }),
    );
    view.rerender(<BenefitsPage couponView />);
    expect(mocks.navigate).toHaveBeenCalledTimes(1);
    expect(mocks.dashboard).not.toHaveBeenCalled();
  });
  it("keeps Auth errors on screen and focuses existing owned coupons after a valid session", async () => {
    mocks.user = null;
    mocks.error = "lookup failed";
    const view = render(<BenefitsPage couponView />);
    expect(screen.getByRole("alert")).toHaveTextContent("계정을 확인하지 못했습니다");
    expect(mocks.navigate).not.toHaveBeenCalled();
    mocks.user = { id: "owner-a" };
    mocks.error = null;
    view.rerender(<BenefitsPage couponView />);
    await waitFor(() => expect(screen.getByRole("heading", { name: "내 쿠폰" })).toHaveFocus());
    expect(screen.getByRole("heading", { name: "쿠폰함" })).toBeInTheDocument();
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "출석하기" })).not.toBeInTheDocument();
  });
  it("blocks pending gift use and hides point-return for accepted gifts", async () => {
    const common = {
      title: "선물 시험",
      policyVersion: 1,
      cost: 40,
      status: "available" as const,
      revision: 2,
      expiresAt: "2030-01-01T00:00:00Z",
      issuedAt: "2026-10-29T00:00:00Z",
    };
    mocks.dashboard.mockResolvedValue({
      ...dashboard,
      coupons: [
        { ...common, id: "pending", giftPending: true, canReturn: false },
        { ...common, id: "accepted", giftReceived: true, canReturn: false },
      ],
    });
    render(<BenefitsPage />);
    const pending = within(await screen.findByTestId("benefit-coupon-pending"));
    expect(pending.queryByRole("button", { name: "시험 사용" })).not.toBeInTheDocument();
    expect(pending.queryByRole("button", { name: /교환 취소/ })).not.toBeInTheDocument();
    const accepted = within(screen.getByTestId("benefit-coupon-accepted"));
    expect(accepted.getByRole("button", { name: "시험 사용" })).toBeEnabled();
    expect(accepted.queryByRole("button", { name: /교환 취소/ })).not.toBeInTheDocument();
  });
  it("exposes real actions and state, labels test benefits, and sends no client balance or price", async () => {
    const view = render(<BenefitsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "출석하기" }));
    await waitFor(() => expect(mocks.attend).toHaveBeenCalledTimes(1));
    expect(Object.keys(mocks.attend.mock.calls[0][0].data)).toEqual(["requestId"]);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "쿠폰 교환" })).not.toBeDisabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "쿠폰 교환" }));
    await waitFor(() => expect(mocks.exchange).toHaveBeenCalledTimes(1));
    expect(mocks.exchange.mock.calls[0][0].data).toEqual({
      policyId: id,
      requestId: expect.any(String),
    });
    expect(screen.getByText(/시험 혜택 · 실제 결제/)).toBeVisible();
    expect((await axe(view.container)).violations).toEqual([]);
  });
  it("reuses failed mutation request IDs and blocks duplicate submissions while pending", async () => {
    mocks.attend.mockRejectedValueOnce(new Error("다시 시도해 주세요."));
    render(<BenefitsPage />);
    const button = await screen.findByRole("button", { name: "출석하기" });
    fireEvent.click(button);
    await screen.findByRole("alert");
    let finish!: (x: unknown) => void;
    mocks.attend.mockImplementationOnce(
      () =>
        new Promise((r) => {
          finish = r;
        }),
    );
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(mocks.attend).toHaveBeenCalledTimes(2));
    expect(mocks.attend.mock.calls[0][0].data.requestId).toBe(
      mocks.attend.mock.calls[1][0].data.requestId,
    );
    expect(button).toBeDisabled();
    await act(async () => {
      finish({});
    });
  });
  it("masks prior-account coupons immediately and ignores stale requests after account switching", async () => {
    let finish!: (value: BenefitDashboard) => void;
    mocks.dashboard.mockImplementationOnce(
      () =>
        new Promise((r) => {
          finish = r;
        }),
    );
    const view = render(<BenefitsPage />);
    await waitFor(() => expect(mocks.dashboard).toHaveBeenCalledTimes(1));
    mocks.user = { id: "owner-b" };
    mocks.dashboard.mockResolvedValue({ ...dashboard, balance: 0 });
    view.rerender(<BenefitsPage />);
    await screen.findByText("0 P");
    await act(async () => {
      finish({ ...dashboard, policy: { ...policy, title: "OLD-OWNER-PRIVATE" } });
    });
    expect(screen.queryByText(/OLD-OWNER-PRIVATE/)).not.toBeInTheDocument();
    expect(screen.getByText("0 P")).toBeVisible();
  });
  it("preserves a rejected policy form and uses the read revision for policy selection", async () => {
    mocks.admin = true;
    mocks.create.mockRejectedValueOnce(new Error("저장에 실패했어요."));
    render(<BenefitAdminPage />);
    fireEvent.change(await screen.findByLabelText("혜택 이름"), {
      target: { value: "보존할 정책" },
    });
    for (const [label, value] of [
      ["출석 포인트", "100"],
      ["쿠폰 교환 포인트", "40"],
      ["총 발급 한도", "5"],
      ["1인 발급 한도", "2"],
      ["유효기간(일)", "7"],
    ])
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    fireEvent.click(screen.getByRole("button", { name: "정책 저장" }));
    await screen.findByRole("alert");
    expect(screen.getByLabelText("혜택 이름")).toHaveValue("보존할 정책");
    fireEvent.click(screen.getByRole("button", { name: "정책 저장" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(2));
    expect(mocks.create.mock.calls[0][0].data.requestId).toBe(
      mocks.create.mock.calls[1][0].data.requestId,
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "이 정책 시작" })).not.toBeDisabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "이 정책 시작" }));
    await waitFor(() => expect(mocks.select).toHaveBeenCalledTimes(1));
    expect(mocks.select.mock.calls[0][0].data).toMatchObject({ policyId: id, expectedRevision: 3 });
  });
  it("does not request private state for signed-out users or admin data for a non-admin", () => {
    mocks.user = null;
    const view = render(<BenefitsPage />);
    expect(screen.getByRole("link", { name: "로그인 후 확인" })).toBeVisible();
    expect(mocks.dashboard).not.toHaveBeenCalled();
    mocks.user = { id: "customer" };
    view.rerender(<BenefitAdminPage />);
    expect(screen.getByRole("alert")).toHaveTextContent("접근 권한");
    expect(mocks.adminDashboard).not.toHaveBeenCalled();
  });
});
