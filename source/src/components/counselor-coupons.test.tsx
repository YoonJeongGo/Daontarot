import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { beforeEach, describe, it, expect, vi } from "vitest";
const mock = vi.hoisted(() => ({
  owner: null as string | null,
  loading: false,
  admin: false,
  list: vi.fn(),
  wallet: vi.fn(),
  dashboard: vi.fn(),
  exchange: vi.fn(),
  create: vi.fn(),
  action: vi.fn(),
  adminRead: vi.fn(),
  offerCreate: vi.fn(),
  offerPublish: vi.fn(),
  location: { pathname: "", searchStr: "" },
}));
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({ user: mock.owner ? { id: mock.owner } : null, loading: mock.loading }),
}));
vi.mock("@/hooks/use-admin-access", () => ({
  useAdminAccess: () => ({ userId: mock.owner, isAdmin: mock.admin, loading: mock.loading }),
}));
vi.mock("./site-header", () => ({ SiteHeader: () => null }));
vi.mock("./site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  useRouterState: ({
    select,
  }: {
    select: (state: { location: typeof mock.location }) => unknown;
  }) => select({ location: mock.location }),
  Link: ({
    to,
    search,
    children,
  }: {
    to: string;
    search?: Record<string, string>;
    children: import("react").ReactNode;
  }) => <a href={to + (search ? "?" + new URLSearchParams(search) : "")}>{children}</a>,
}));
vi.mock("@/lib/benefits.functions", () => ({
  benefitDashboardFn: mock.wallet,
  benefitExchangeFn: mock.exchange,
}));
vi.mock("@/lib/counselor-coupons.functions", () => ({
  counselorCouponListFn: mock.list,
  counselorCouponAdminFn: mock.adminRead,
  counselorCouponCreateFn: mock.offerCreate,
  counselorCouponPublishFn: mock.offerPublish,
  couponQuoteDashboardFn: mock.dashboard,
  couponQuoteCreateFn: mock.create,
  couponQuoteActionFn: mock.action,
}));
import {
  CounselorCouponOffers,
  CouponQuotesPage,
  AdminCounselorCouponsPage,
} from "./counselor-coupons";
const id = "10000000-0000-4000-8000-000000000001",
  counselor = "20000000-0000-4000-8000-000000000001",
  coupon = "30000000-0000-4000-8000-000000000001";
const offer = {
  policyId: id,
  counselorId: counselor,
  counselorName: "합성 상담사",
  title: "합성 시험 쿠폰",
  productCode: "booking_30",
  referencePrice: 10000,
  discountAmount: 100,
  trialPrice: 9900,
  couponCost: 1,
  totalStock: 2,
  stockRemaining: 2,
  perUserLimit: 1,
  validDays: 1,
  startsAt: "2026-01-01T00:00:00Z",
  endsAt: "2027-01-01T00:00:00Z",
  published: true,
  revision: 2,
  testMode: true,
  available: true,
};
beforeEach(() => {
  vi.clearAllMocks();
  mock.owner = null;
  mock.loading = false;
  mock.admin = false;
  mock.location = { pathname: `/counselors/${counselor}`, searchStr: "" };
  mock.list.mockResolvedValue({ items: [offer] });
  mock.wallet.mockResolvedValue({
    coupons: [
      { id: coupon, policyId: id, targeted: true, status: "available", title: offer.title },
    ],
  });
  mock.dashboard.mockResolvedValue({ offers: [offer], quotes: [] });
});
describe("counselor coupon workflow UI", () => {
  it("waits for Auth and preserves the counselor target in guest login", async () => {
    mock.loading = true;
    const view = render(<CounselorCouponOffers counselorId={counselor} />);
    await screen.findByText(offer.title);
    expect(screen.queryByText("로그인하고 쿠폰 받기")).not.toBeInTheDocument();
    mock.loading = false;
    view.rerender(<CounselorCouponOffers counselorId={counselor} />);
    const href = screen.getByRole("link", { name: "로그인하고 쿠폰 받기" }).getAttribute("href")!;
    expect(new URL(href, "https://local.invalid").searchParams.get("redirectTo")).toBe(
      "/counselors/" + counselor,
    );
  });
  it("preserves the same counselor's query, page, sort and coupon filter when entering login", async () => {
    mock.location.searchStr = "?query=%EC%97%B0%EC%95%A0&page=3&sort=reviews&coupons=true";
    const view = render(<CounselorCouponOffers counselorId={counselor} />);
    const link = await screen.findByRole("link", { name: "로그인하고 쿠폰 받기" });
    expect(
      new URL(link.getAttribute("href")!, "https://local.invalid").searchParams.get("redirectTo"),
    ).toBe(`/counselors/${counselor}${mock.location.searchStr}`);
    // A browser history change must update the login destination without
    // issuing a coupon, submitting a quote or changing the chosen counselor.
    mock.location.searchStr = "?query=%EC%A7%84%EB%A1%9C&page=2&sort=price_asc&coupons=true";
    view.rerender(<CounselorCouponOffers counselorId={counselor} />);
    expect(
      new URL(link.getAttribute("href")!, "https://local.invalid").searchParams.get("redirectTo"),
    ).toBe(`/counselors/${counselor}${mock.location.searchStr}`);
    expect(mock.exchange).not.toHaveBeenCalled();
    expect(mock.create).not.toHaveBeenCalled();
  });
  it.each([
    { pathname: "/login", searchStr: "?redirectTo=https://evil.invalid" },
    { pathname: "/counselors/20000000-0000-4000-8000-000000000099", searchStr: "?page=9" },
    { pathname: `/counselors/${counselor}`, searchStr: "?query=%0d%0aLocation:evil" },
  ])("does not use another or unsafe location for the coupon's counselor: %j", async (location) => {
    mock.location = location;
    render(<CounselorCouponOffers counselorId={counselor} />);
    const link = await screen.findByRole("link", { name: "로그인하고 쿠폰 받기" });
    expect(
      new URL(link.getAttribute("href")!, "https://local.invalid").searchParams.get("redirectTo"),
    ).toBe(`/counselors/${counselor}`);
  });
  it("keeps failed claims separate from successful possession", async () => {
    mock.owner = id;
    mock.exchange.mockRejectedValue(Error("교환에 필요한 포인트가 부족해요."));
    render(<CounselorCouponOffers counselorId={counselor} />);
    fireEvent.click(await screen.findByRole("button", { name: "쿠폰 받기 · 1 P" }));
    await screen.findByRole("alert");
    expect(screen.queryByText("내 쿠폰에 보관했습니다.")).not.toBeInTheDocument();
    expect(mock.exchange.mock.calls[0][0].data).toMatchObject({ policyId: id });
  });
  it("requests only the owned coupon and single target product without client price fields", async () => {
    mock.owner = id;
    mock.create.mockResolvedValue({ id: "quote" });
    render(<CouponQuotesPage />);
    fireEvent.change(await screen.findByRole("combobox", { name: "보유 쿠폰" }), {
      target: { value: coupon },
    });
    fireEvent.click(screen.getByRole("button", { name: "견적 확인" }));
    await waitFor(() => expect(mock.create).toHaveBeenCalledOnce());
    const data = mock.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      couponId: coupon,
      counselorId: counselor,
      productCode: "booking_30",
      quantity: 1,
    });
    expect(Object.keys(data).sort()).toEqual(
      ["counselorId", "couponId", "productCode", "quantity", "requestId"].sort(),
    );
  });
  it("does not request private administration for unprivileged users", () => {
    mock.owner = id;
    render(<AdminCounselorCouponsPage />);
    expect(screen.getByRole("alert")).toHaveTextContent("관리자만");
    expect(mock.adminRead).not.toHaveBeenCalled();
  });
});
