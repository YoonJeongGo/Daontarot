import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { alertError, type CounselorSubscription } from "@/lib/counselor-subscriptions";
const mocks = vi.hoisted(() => ({
  owner: "10000000-0000-4000-8000-000000000001" as string | null,
  list: vi.fn(),
  set: vi.fn(),
  get: vi.fn(),
  management: vi.fn(),
  save: vi.fn(),
  publish: vi.fn(),
  audit: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({ user: mocks.owner ? { id: mocks.owner } : null, loading: false }),
}));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/lib/counselor-subscriptions.functions", () => ({
  subscriptionListFn: mocks.list,
  subscriptionSetFn: mocks.set,
  alertGetFn: mocks.get,
  alertManagementFn: mocks.management,
  alertSaveFn: mocks.save,
  alertPublishFn: mocks.publish,
  alertAuditFn: mocks.audit,
}));
import {
  CounselorSubscriptionActions,
  CounselorAlertsPage,
  CounselorEventPage,
  SubscriptionsPage,
} from "./counselor-subscriptions";
const counselorId = "20000000-0000-4000-8000-000000000001",
  eventId = "30000000-0000-4000-8000-000000000001",
  owner = "10000000-0000-4000-8000-000000000001";
const item = (active = true): CounselorSubscription => ({
  counselorId,
  counselorName: "합성 선생님",
  available: true,
  kind: "return",
  active,
  revision: 1,
});
beforeEach(() => {
  vi.clearAllMocks();
  mocks.owner = owner;
  mocks.list.mockResolvedValue({ actorId: owner, items: [], events: [] });
  mocks.set.mockResolvedValue({ actorId: owner });
});
describe("explicit subscription UI and current publication checks", () => {
  it("keeps the existing explicit return subscription while the public detail owns the interval display", async () => {
    mocks.list.mockResolvedValue({
      actorId: owner,
      items: [item(false)],
      events: [
        {
          id: eventId,
          kind: "return",
          startsAt: "2026-11-06T00:00:00Z",
          endsAt: "2026-11-06T01:00:00Z",
          isTest: true,
        },
      ],
    });
    const path = `/counselors/${counselorId}?query=서울&page=3&sort=reviews`;
    const view = render(
      <CounselorSubscriptionActions
        counselorId={counselorId}
        returnPath={path}
        id="interest-alerts"
        hideReturnEvents
      />,
    );
    await screen.findByTestId(`subscription-${counselorId}-return`);
    expect(screen.queryByTestId("counselor-upcoming-alert")).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "관심 알림" }).id).toBe("interest-alerts");
    expect(mocks.set).not.toHaveBeenCalled();
    mocks.owner = null;
    view.rerender(
      <CounselorSubscriptionActions
        counselorId={counselorId}
        returnPath={path}
        id="interest-alerts"
        hideReturnEvents
      />,
    );
    expect(screen.getByRole("link", { name: "로그인" })).toHaveAttribute(
      "href",
      `/login?redirectTo=${encodeURIComponent(path)}`,
    );
    expect(mocks.set).not.toHaveBeenCalled();
  });
  it("asks for login and never silently treats a favorite as consent", async () => {
    mocks.owner = null;
    render(<CounselorSubscriptionActions counselorId={counselorId} />);
    expect(screen.getByRole("link", { name: "로그인" })).toHaveAttribute(
      "href",
      `/login?redirectTo=${encodeURIComponent(`/counselors/${counselorId}`)}`,
    );
    expect(screen.queryByRole("button", { name: "알림 신청" })).not.toBeInTheDocument();
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.set).not.toHaveBeenCalled();
  });
  it("uses explicit click, preserves unconfirmed state and saves only one concurrent request", async () => {
    let finish!: (value: { actorId: string }) => void;
    mocks.set.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    render(<CounselorSubscriptionActions counselorId={counselorId} />);
    const row = await screen.findByTestId(`subscription-${counselorId}-return`);
    const button = row.querySelector("button")!;
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(mocks.set).toHaveBeenCalledTimes(1));
    expect(row).toHaveTextContent("신청 안 함");
    expect(button).toBeDisabled();
    expect(mocks.set.mock.calls[0][0].data).toMatchObject({
      counselorId,
      kind: "return",
      active: true,
      revision: 0,
    });
    expect(mocks.set.mock.calls[0][0].data).not.toHaveProperty("ownerId");
    mocks.list.mockResolvedValue({ actorId: owner, items: [item()], events: [] });
    await act(async () => finish({ actorId: owner }));
    await waitFor(() =>
      expect(screen.getByTestId(`subscription-${counselorId}-return`)).toHaveTextContent("신청 중"),
    );
    expect(screen.getByText(/시험 일정과 시험 재고의 재개 소식을 받아요/)).toBeInTheDocument();
  });
  it("allows an existing subscription to be revoked after the counselor is hidden", async () => {
    mocks.list.mockResolvedValue({
      actorId: owner,
      items: [{ ...item(), counselorName: null, available: false }],
      events: [],
    });
    render(<SubscriptionsPage />);
    expect(await screen.findByText("현재 볼 수 없는 선생님")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "알림 해제" }));
    await waitFor(() => expect(mocks.set).toHaveBeenCalledTimes(1));
    expect(mocks.set.mock.calls[0][0].data.active).toBe(false);
  });
  it("masks old account data immediately and ignores a delayed old subscription response", async () => {
    let finish!: (value: unknown) => void;
    mocks.list.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const view = render(<SubscriptionsPage />);
    await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(1));
    mocks.owner = "10000000-0000-4000-8000-000000000002";
    mocks.list.mockResolvedValue({ actorId: mocks.owner, items: [], events: [] });
    view.rerender(<SubscriptionsPage />);
    expect(await screen.findByText("신청한 관심 알림이 없어요.")).toBeInTheDocument();
    await act(async () => finish({ actorId: owner, items: [item()], events: [] }));
    expect(screen.queryByText("합성 선생님")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "알림 해제" })).not.toBeInTheDocument();
  });
  it("does not display a withdrawn target or a generic fabricated sales link", async () => {
    mocks.get.mockRejectedValue(new Error(alertError("ALERT_UNAVAILABLE")));
    render(<CounselorEventPage eventId={eventId} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("지금 볼 수 없는 알림이에요.");
    expect(screen.queryByTestId("counselor-event-detail")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "예약 시간 보기" })).not.toBeInTheDocument();
  });
  it("removes previously loaded event details when the current publication read is rejected", async () => {
    mocks.get.mockResolvedValue({
      actorId: owner,
      event: {
        id: eventId,
        counselorId,
        counselorName: "합성 선생님",
        kind: "return",
        title: "공개된 합성 휴가",
        startsAt: "2099-01-01T00:00:00Z",
        endsAt: "2099-01-01T01:00:00Z",
        isTest: true,
        published: true,
        revision: 2,
        dispatchedAt: null,
        phase: "scheduled",
      },
    });
    render(<CounselorEventPage eventId={eventId} />);
    expect(await screen.findByTestId("counselor-event-detail")).toHaveTextContent(
      "공개된 합성 휴가",
    );
    expect(screen.getByRole("link", { name: "예약 시간 보기" })).toBeInTheDocument();
    mocks.get.mockRejectedValue(new Error(alertError("ALERT_UNAVAILABLE")));
    fireEvent(window, new Event("focus"));
    expect(await screen.findByRole("alert")).toHaveTextContent("지금 볼 수 없는 알림이에요.");
    expect(screen.queryByText("공개된 합성 휴가")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "예약 시간 보기" })).not.toBeInTheDocument();
  });
  it("preserves the manager permission notice without offering a private editor", async () => {
    mocks.management.mockRejectedValue(new Error(alertError("ALERT_FORBIDDEN")));
    render(<CounselorAlertsPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent("이 작업을 할 권한이 없어요.");
    expect(screen.queryByTestId("alert-editor")).not.toBeInTheDocument();
  });
  it("hides unconfirmed authority, discards drafts on a confirmed denial and keeps mutations idle", async () => {
    const data = {
      actorId: owner,
      isAdmin: false,
      counselors: [{ id: counselorId, name: "합성 선생님", active: true }],
      items: [],
      runs: [],
    };
    mocks.management.mockResolvedValue(data);
    render(<CounselorAlertsPage />);
    fireEvent.change(await screen.findByLabelText("제목"), {
      target: { value: "비공개 휴가 초안" },
    });
    mocks.management.mockResolvedValueOnce({ actorId: owner, items: [], runs: [] });
    fireEvent(window, new Event("focus"));
    await screen.findByRole("alert");
    expect(screen.queryByTestId("alert-editor")).not.toBeInTheDocument();
    fireEvent(window, new Event("focus"));
    expect(await screen.findByLabelText("제목")).toHaveValue("비공개 휴가 초안");
    mocks.management.mockRejectedValueOnce(new Error(alertError("ALERT_FORBIDDEN")));
    fireEvent(window, new Event("focus"));
    expect(await screen.findByRole("alert")).toHaveTextContent("권한");
    expect(screen.queryByTestId("alert-editor")).not.toBeInTheDocument();
    fireEvent(window, new Event("focus"));
    expect(await screen.findByLabelText("제목")).toHaveValue("");
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("keeps the vacation draft through a pending permission read, a canceled switch and a changed revision", async () => {
    const event = {
      id: eventId,
      counselorId,
      counselorName: "합성 선생님",
      kind: "return",
      title: "기존 휴가",
      startsAt: "2099-01-01T00:00:00Z",
      endsAt: "2099-01-02T00:00:00Z",
      isTest: true,
      published: false,
      revision: 2,
      dispatchedAt: null,
      phase: "unpublished",
    };
    const data = {
      actorId: owner,
      isAdmin: false,
      counselors: [{ id: counselorId, name: "합성 선생님", active: true }],
      items: [event],
      runs: [],
    };
    mocks.management.mockResolvedValue(data);
    render(<CounselorAlertsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "수정" }));
    fireEvent.change(screen.getByLabelText("제목"), { target: { value: "내 임시 제목" } });
    fireEvent.change(screen.getByLabelText("종료"), { target: { value: "2099-01-04T14:00" } });
    let finish!: (v: unknown) => void;
    mocks.management.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(finish).toBeDefined());
    expect(screen.queryByTestId("alert-editor")).not.toBeInTheDocument();
    await act(async () => finish(data));
    expect(await screen.findByLabelText("제목")).toHaveValue("내 임시 제목");
    expect(screen.getByLabelText("종료")).toHaveValue("2099-01-04T14:00");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    try {
      fireEvent.click(screen.getByRole("button", { name: "새 일정" }));
      expect(confirm).toHaveBeenCalledOnce();
      expect(screen.getByLabelText("제목")).toHaveValue("내 임시 제목");
      const current = { ...event, title: "다른 창 수정", revision: 3 };
      mocks.management.mockResolvedValue({ ...data, items: [current] });
      fireEvent(window, new Event("focus"));
      const reload = await screen.findByRole("button", { name: "최신 일정 불러오기" });
      expect(screen.getByLabelText("제목")).toHaveValue("내 임시 제목");
      expect(screen.getByRole("button", { name: "일정 저장" })).toBeDisabled();
      confirm.mockReturnValue(true);
      fireEvent.click(reload);
      expect(screen.getByLabelText("제목")).toHaveValue("다른 창 수정");
      expect(mocks.save).not.toHaveBeenCalled();
      expect(mocks.publish).not.toHaveBeenCalled();
    } finally {
      confirm.mockRestore();
    }
  });
  it("does not show private Korean transport or database error details", async () => {
    mocks.list.mockRejectedValue(new Error("DB 오류: 비공개 제목 synthetic-secret-token"));
    render(<SubscriptionsPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "알림 정보를 불러오지 못했어요. 다시 시도해 주세요.",
    );
    expect(document.body).not.toHaveTextContent("synthetic-secret-token");
    expect(screen.queryByRole("button", { name: "알림 해제" })).not.toBeInTheDocument();
  });
});
