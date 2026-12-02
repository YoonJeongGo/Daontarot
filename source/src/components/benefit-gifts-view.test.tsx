import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "jest-axe";
import type { GiftDashboard, GiftItem } from "@/lib/benefit-gifts";
const mocks = vi.hoisted(() => ({
  user: { id: "owner-a" } as { id: string } | null,
  admin: false,
  dashboard: vi.fn(),
  send: vi.fn(),
  respond: vi.fn(),
  audit: vi.fn(),
  search: {} as Record<string, unknown>,
  navigate: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  useSearch: () => mocks.search,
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
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: mocks.user, loading: false }) }));
vi.mock("@/hooks/use-admin-access", () => ({
  useAdminAccess: () => ({ isAdmin: mocks.admin, userId: mocks.user?.id, loading: false }),
}));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => <header /> }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => <footer /> }));
vi.mock("@/lib/benefit-gifts.functions", () => ({
  giftDashboardFn: mocks.dashboard,
  giftSendFn: mocks.send,
  giftRespondFn: mocks.respond,
  giftAdminDashboardFn: mocks.audit,
}));
import { GiftAdminPage, GiftsPage } from "./benefit-gifts-view";
const couponId = "10000000-0000-4000-8000-000000000001",
  recipientId = "10000000-0000-4000-8000-000000000002";
const item: GiftItem = {
  id: "10000000-0000-4000-8000-000000000003",
  couponId,
  title: "시험 선물",
  policyVersion: 3,
  senderAlias: "시험 회원 aaaaaaaa",
  recipientAlias: "시험 회원 bbbbbbbb",
  direction: "received",
  status: "pending",
  revision: 4,
  couponStatus: "available",
  expiresAt: "2030-01-01T00:00:00Z",
  createdAt: "2026-10-29T00:00:00Z",
  updatedAt: "2026-10-29T00:00:00Z",
  events: [{ id: 1, action: "sent", createdAt: "2026-10-29T00:00:00Z" }],
};
const data: GiftDashboard = {
  testMode: true,
  items: [],
  recipients: [{ id: recipientId, alias: "시험 회원 bbbbbbbb" }],
  sendableCoupons: [
    { id: couponId, title: "시험 선물", revision: 2, expiresAt: item.expiresAt, policyVersion: 3 },
  ],
  scope: "received",
  page: 1,
  total: 0,
  size: 10,
};
beforeEach(() => {
  mocks.search = {};
  vi.clearAllMocks();
  sessionStorage.clear();
  mocks.user = { id: "owner-a" };
  mocks.admin = false;
  mocks.dashboard.mockResolvedValue(data);
  mocks.send.mockResolvedValue({ id: item.id });
  mocks.respond.mockResolvedValue({ id: item.id });
  mocks.audit.mockResolvedValue({ testMode: true, items: [], page: 1, total: 0, size: 20 });
});
describe("gift customer and administrator flows", () => {
  it("preserves failed send selections, retries same request and prevents double submission", async () => {
    mocks.send.mockRejectedValueOnce(new Error("보내지 못했어요."));
    const view = render(<GiftsPage />);
    fireEvent.change(await screen.findByLabelText("보낼 쿠폰"), { target: { value: couponId } });
    fireEvent.change(screen.getByLabelText("받을 회원"), { target: { value: recipientId } });
    const button = screen.getByRole("button", { name: "선물 보내기" });
    fireEvent.click(button);
    await screen.findByRole("alert");
    expect(screen.getByLabelText("보낼 쿠폰")).toHaveValue(couponId);
    expect(screen.getByLabelText("받을 회원")).toHaveValue(recipientId);
    let finish!: (value: unknown) => void;
    mocks.send.mockImplementationOnce(
      () =>
        new Promise((r) => {
          finish = r;
        }),
    );
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(2));
    expect(button).toBeDisabled();
    expect(mocks.send.mock.calls[1][0].data).toEqual({
      couponId,
      recipientId,
      expectedRevision: 2,
      expectedActorId: "owner-a",
      requestId: mocks.send.mock.calls[0][0].data.requestId,
    });
    await act(async () => {
      finish({ id: item.id });
    });
    expect(screen.getByLabelText("보낼 쿠폰")).toHaveValue("");
    expect(screen.getByLabelText("받을 회원")).toHaveValue("");
    expect((await axe(view.container)).violations).toEqual([]);
  });
  it.each([
    ["accept", "선물 받기", "received"],
    ["decline", "수령 거절", "received"],
    ["cancel", "보내기 취소", "sent"],
  ] as const)("sends %s with the current gift revision", async (action, label, direction) => {
    mocks.dashboard.mockResolvedValue({ ...data, items: [{ ...item, direction }], total: 1 });
    render(<GiftsPage />);
    fireEvent.click(await screen.findByRole("button", { name: label }));
    await waitFor(() => expect(mocks.respond).toHaveBeenCalledTimes(1));
    expect(mocks.respond.mock.calls[0][0].data).toEqual({
      id: item.id,
      action,
      expectedRevision: 4,
      expectedActorId: "owner-a",
      requestId: expect.any(String),
    });
  });
  it("masks prior account gifts and ignores stale completion after account switch", async () => {
    let finish!: (value: GiftDashboard) => void;
    mocks.dashboard.mockImplementationOnce(
      () =>
        new Promise((r) => {
          finish = r;
        }),
    );
    const view = render(<GiftsPage />);
    await waitFor(() => expect(mocks.dashboard).toHaveBeenCalledTimes(1));
    mocks.user = { id: "owner-b" };
    mocks.dashboard.mockResolvedValue({ ...data, sendableCoupons: [] });
    view.rerender(<GiftsPage />);
    await screen.findByText("보낼 수 있는 쿠폰이 없어요.");
    await act(async () => {
      finish({ ...data, items: [{ ...item, title: "OLD-OWNER-PRIVATE" }] });
    });
    expect(screen.queryByText("OLD-OWNER-PRIVATE")).not.toBeInTheDocument();
  });
  it("restores the sent page for reauthentication and recovers an empty page separately from a read failure", async () => {
    mocks.search = { scope: "sent", page: 2 };
    mocks.dashboard
      .mockRejectedValueOnce(new Error("다시 로그인해 주세요."))
      .mockResolvedValueOnce({ ...data, scope: "sent", page: 2 });
    render(<GiftsPage />);
    expect(await screen.findByRole("link", { name: "로그인" })).toHaveAttribute(
      "href",
      "/login?redirectTo=%2Fgifts%3Fscope%3Dsent%26page%3D2&reauth=1",
    );
    expect(screen.queryByText("아직 선물이 없어요.")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "다시 불러오기" }));
    fireEvent.click(await screen.findByRole("button", { name: "첫 페이지로" }));
    expect(mocks.navigate).toHaveBeenLastCalledWith({ to: "/gifts", search: { scope: "sent" } });
    expect(mocks.dashboard).toHaveBeenLastCalledWith({
      data: { scope: "sent", page: 2, expectedActorId: "owner-a" },
    });
  });
  it("takes an accepted incoming gift to the coupon wallet", async () => {
    mocks.dashboard.mockResolvedValue({
      ...data,
      items: [{ ...item, status: "accepted" }],
      total: 1,
    });
    render(<GiftsPage />);
    expect(await screen.findByRole("link", { name: "내 쿠폰함 보기" })).toHaveAttribute(
      "href",
      "/benefits?view=coupons",
    );
    fireEvent.click(screen.getByRole("button", { name: "보낸 선물" }));
    expect(mocks.navigate).toHaveBeenLastCalledWith({ to: "/gifts", search: { scope: "sent" } });
  });
  it("denies signed-out private loads and non-admin audits, with exact audit identities for admins", async () => {
    mocks.user = null;
    const view = render(<GiftsPage />);
    expect(screen.getByRole("link", { name: "로그인 후 확인" })).toBeVisible();
    expect(mocks.dashboard).not.toHaveBeenCalled();
    mocks.user = { id: "customer" };
    view.rerender(<GiftAdminPage />);
    expect(screen.getByRole("alert")).toHaveTextContent("접근 권한");
    expect(mocks.audit).not.toHaveBeenCalled();
    mocks.admin = true;
    mocks.audit.mockResolvedValue({
      testMode: true,
      items: [
        {
          id: 1,
          giftId: item.id,
          couponId,
          senderId: "sender-owner",
          recipientId: "recipient-owner",
          actorId: "accepting-owner",
          action: "accepted",
          status: "accepted",
          createdAt: item.createdAt,
          policyVersion: 3,
          title: "시험 선물",
        },
      ],
      page: 1,
      total: 1,
      size: 20,
    });
    view.rerender(<GiftAdminPage />);
    expect(await screen.findByText("accepting-owner")).toBeVisible();
    expect(screen.getByText("sender-owner / recipient-owner")).toBeVisible();
    expect(screen.getByText(item.id + " / " + couponId)).toBeVisible();
    expect((await axe(view.container)).violations).toEqual([]);
  });
});
