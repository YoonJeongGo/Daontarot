import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InviteDashboard } from "@/lib/event-invites";
const mock = vi.hoisted(() => ({
  owner: null as string | null,
  loading: false,
  admin: false,
  dashboard: vi.fn(),
  visit: vi.fn(),
  login: vi.fn(),
  issue: vi.fn(),
  join: vi.fn(),
  cancel: vi.fn(),
  revoke: vi.fn(),
  adminGet: vi.fn(),
  adminCancel: vi.fn(),
  adminRevoke: vi.fn(),
  list: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({ user: mock.owner ? { id: mock.owner } : null, loading: mock.loading }),
}));
vi.mock("@/hooks/use-admin-access", () => ({
  useAdminAccess: () => ({ userId: mock.owner, isAdmin: mock.admin, loading: mock.loading }),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    search,
    children,
  }: {
    to: string;
    search: Record<string, string>;
    children: import("react").ReactNode;
  }) => <a href={to + "?" + new URLSearchParams(search)}>{children}</a>,
}));
vi.mock("./site-header", () => ({ SiteHeader: () => null }));
vi.mock("./site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/lib/site-events.functions", () => ({ siteEventAdminListFn: mock.list }));
vi.mock("@/lib/event-invites.functions", () => ({
  eventInviteDashboardFn: mock.dashboard,
  eventInviteVisitFn: mock.visit,
  eventInviteLoginFn: mock.login,
  eventInviteIssueFn: mock.issue,
  eventInviteJoinFn: mock.join,
  eventInviteCancelFn: mock.cancel,
  eventInviteRevokeFn: mock.revoke,
  eventInviteAdminFn: mock.adminGet,
  eventInviteAdminCancelFn: mock.adminCancel,
  eventInviteAdminRevokeFn: mock.adminRevoke,
}));
import { EventInvitePanel, AdminEventInvitesPage } from "./event-invites";
const eventId = "10000000-0000-4000-8000-000000000001",
  ownerA = "10000000-0000-4000-8000-000000000002",
  ownerB = "10000000-0000-4000-8000-000000000003",
  code = "a".repeat(32);
const search = { phase: "ongoing" as const, query: "별빛", page: 2 };
const data: InviteDashboard = {
  rule: {
    version: "event-invite-local-v1",
    trialOnly: true,
    rewardAmount: 0,
    qualification: "explicit-participation",
    cancellation: "terminal",
    attribution: "first-explicit-participation",
  },
  eventAvailable: true,
  publicationRevision: 1,
  ownCode: null,
  participation: null,
  incoming: { available: true, self: false, loginObserved: true },
  history: [],
  serverNow: "2026-10-30T00:00:00Z",
};
beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  mock.owner = null;
  mock.loading = false;
  mock.admin = false;
  mock.dashboard.mockResolvedValue(data);
  mock.visit.mockResolvedValue({ available: true, rule: data.rule, publicationRevision: 1 });
  mock.login.mockResolvedValue(data);
  mock.issue.mockResolvedValue(data);
  mock.join.mockResolvedValue(data);
});
describe("event invite account-scoped participation UI", () => {
  it("records an anonymous visit but never joins, and keeps a validated local login destination", async () => {
    render(<EventInvitePanel eventId={eventId} search={search} code={code} />);
    await waitFor(() => expect(mock.visit).toHaveBeenCalledTimes(1));
    const link = screen.getByRole("link", { name: "로그인하고 참여" });
    const destination = new URL(
      link.getAttribute("href")!,
      "https://local.invalid",
    ).searchParams.get("redirectTo")!;
    expect(destination).toContain(`/events/${eventId}?phase=ongoing`);
    expect(destination).toContain(`invite=${code}`);
    expect(mock.login).not.toHaveBeenCalled();
    expect(mock.join).not.toHaveBeenCalled();
  });
  it("waits for Auth initialization instead of sending a guest visit or exposing a login link", () => {
    mock.loading = true;
    render(<EventInvitePanel eventId={eventId} search={search} code={code} />);
    expect(screen.getByRole("status")).toHaveTextContent("로그인 상태 확인");
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(mock.visit).not.toHaveBeenCalled();
  });
  it("requires explicit agreement and sends rule/publication revision without owner or reward", async () => {
    mock.owner = ownerB;
    render(<EventInvitePanel eventId={eventId} search={search} code={code} />);
    const button = await screen.findByRole("button", { name: "참여하기" });
    expect(button).toBeDisabled();
    expect(mock.join).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(button);
    await waitFor(() => expect(mock.join).toHaveBeenCalledTimes(1));
    expect(mock.join.mock.calls[0][0].data).toEqual({
      eventId,
      code,
      ruleVersion: "event-invite-local-v1",
      publicationRevision: 1,
      requestId: expect.any(String),
    });
  });
  it("drops stale account responses and masks codes immediately after switching accounts", async () => {
    mock.owner = ownerA;
    let finish!: (v: InviteDashboard) => void;
    mock.dashboard.mockImplementationOnce(
      () =>
        new Promise<InviteDashboard>((resolve) => {
          finish = resolve;
        }),
    );
    const view = render(<EventInvitePanel eventId={eventId} search={search} />);
    await waitFor(() => expect(mock.dashboard).toHaveBeenCalledTimes(1));
    mock.owner = ownerB;
    view.rerender(<EventInvitePanel eventId={eventId} search={search} />);
    await screen.findByRole("button", { name: "초대 코드 만들기" });
    finish({
      ...data,
      ownCode: {
        id: eventId,
        code,
        state: "active",
        revision: 1,
        createdAt: data.serverNow,
        revokedAt: null,
        visits: 0,
        logins: 0,
        joined: 0,
        qualified: 0,
        cancelled: 0,
      },
    });
    await waitFor(() => expect(screen.queryByLabelText("내 초대 코드")).not.toBeInTheDocument());
  });
  it("non-admin cannot load management records through the UI", () => {
    mock.owner = ownerA;
    render(<AdminEventInvitesPage />);
    expect(screen.getByText("관리자만 이용할 수 있습니다.")).toBeInTheDocument();
    expect(mock.adminGet).not.toHaveBeenCalled();
    expect(mock.list).not.toHaveBeenCalled();
  });
  it("rechecks an active owned code and copies only event ID and intentional invite code", async () => {
    mock.owner = ownerA;
    const own = {
      ...data,
      ownCode: {
        id: eventId,
        code,
        state: "active" as const,
        revision: 1,
        createdAt: data.serverNow,
        revokedAt: null,
        visits: 0,
        logins: 0,
        joined: 0,
        qualified: 0,
        cancelled: 0,
      },
    };
    const copy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: copy },
    });
    mock.dashboard.mockResolvedValue(own);
    render(<EventInvitePanel eventId={eventId} search={{ ...search, query: "session=secret" }} />);
    fireEvent.click(await screen.findByRole("button", { name: "초대 주소 복사" }));
    await screen.findByText("링크를 복사했어요.");
    expect(mock.dashboard).toHaveBeenCalledTimes(2);
    expect(mock.dashboard).toHaveBeenLastCalledWith({ data: { eventId, code: null } });
    expect(copy).toHaveBeenCalledExactlyOnceWith(
      `${window.location.origin}/events/${eventId}?invite=${code}`,
    );
    expect(mock.join).not.toHaveBeenCalled();
    expect(mock.issue).not.toHaveBeenCalled();
    expect(mock.visit).not.toHaveBeenCalled();
    expect(mock.login).not.toHaveBeenCalled();
  });
  it.each(["revoked", "unavailable"])(
    "refuses a still-open invite when the recheck is %s",
    async (state) => {
      mock.owner = ownerA;
      const own = {
        ...data,
        ownCode: {
          id: eventId,
          code,
          state: "active" as const,
          revision: 1,
          createdAt: data.serverNow,
          revokedAt: null,
          visits: 0,
          logins: 0,
          joined: 0,
          qualified: 0,
          cancelled: 0,
        },
      };
      const copy = vi.fn();
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: copy },
      });
      mock.dashboard.mockResolvedValueOnce(own).mockResolvedValueOnce({
        ...own,
        eventAvailable: state !== "unavailable",
        ownCode: { ...own.ownCode, state: state === "revoked" ? "revoked" : "active" },
      });
      render(<EventInvitePanel eventId={eventId} search={search} />);
      fireEvent.click(await screen.findByRole("button", { name: "초대 주소 복사" }));
      await screen.findByText("지금은 공유할 수 없어요.");
      expect(copy).not.toHaveBeenCalled();
      expect(screen.queryByLabelText("초대 주소")).not.toBeInTheDocument();
      expect(mock.join).not.toHaveBeenCalled();
    },
  );
});
