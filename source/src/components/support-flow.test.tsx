import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  user: { id: "customer-a" } as { id: string } | null,
  admin: false,
  createSupportTicketFn: vi.fn(),
  getSupportSettingsFn: vi.fn(),
  listSupportTicketsFn: vi.fn(),
  listAdminSupportTicketsFn: vi.fn(),
  getSupportTicketFn: vi.fn(),
  sendSupportMessageFn: vi.fn(),
  setSupportTicketStatusFn: vi.fn(),
  listSupportDocumentsFn: vi.fn(),
  listCounselorSupportDocumentsFn: vi.fn(),
  setSupportDocumentAudienceFn: vi.fn(),
  listAdminSupportDocumentsFn: vi.fn(),
  getAdminSupportDocumentFn: vi.fn(),
  saveSupportDocumentFn: vi.fn(),
  publishSupportDocumentFn: vi.fn(),
  saveSupportSettingsFn: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  useBlocker: vi.fn(),
  Link: ({
    to,
    params,
    search,
    children,
    ...props
  }: {
    to: string;
    params?: { ticketId?: string };
    search?: { redirectTo?: string; purpose?: string };
    children: ReactNode;
  }) => (
    <a
      {...props}
      href={to.replace("$ticketId", params?.ticketId ?? "")}
      data-redirect={search?.redirectTo}
      data-purpose={search?.purpose}
    >
      {children}
    </a>
  ),
}));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: mocks.user, loading: false }) }));
vi.mock("@/hooks/use-admin-access", () => ({
  useAdminAccess: () => ({ loading: false, isAdmin: mocks.admin, userId: mocks.user?.id }),
}));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/lib/support.functions", () => mocks);
import { SupportHome, SupportTicketPage, AdminSupport } from "./support-center";
import {
  SupportDocumentEditor,
  SupportPublicDocuments,
  AdminSupportContent,
} from "./support-content";
import type { SupportDocumentDetail } from "@/lib/support-types";
const id = "12345678-1234-4000-8000-123456789abc";
const empty = { items: [], total: 0, page: 1, size: 20, canManage: false };
const detail = {
  ticket: {
    id,
    topic: "account",
    subject: "내 비공개 문의",
    status: "open",
    revision: 1,
    createdAt: "2026-10-27T01:00:00Z",
    updatedAt: "2026-10-27T01:00:00Z",
  },
  messages: [
    {
      id: "1",
      authorRole: "customer",
      body: "<img src=x onerror=alert(1)>",
      createdAt: "2026-10-27T01:00:00Z",
    },
  ],
  messageTotal: 1,
  page: 1,
  size: 50,
  canManage: false,
  events: [],
};
const document: SupportDocumentDetail = {
  document: {
    id,
    kind: "policy",
    category: "terms",
    title: "합성 정책",
    body: "합성 검증 본문",
    version: "1",
    revision: 3,
    publicationRevision: 4,
    publishedRevision: null,
    publishedAt: null,
    recordedAt: "2026-10-27T01:00:00Z",
    hasUnpublishedChanges: true,
  },
  history: [
    {
      revision: 3,
      title: "합성 정책",
      body: "합성 검증 본문",
      version: "1",
      recordedAt: "2026-10-27T01:00:00Z",
    },
  ],
};
beforeEach(() => {
  Object.values(mocks).forEach((value) => {
    if (vi.isMockFunction(value)) value.mockReset();
  });
  mocks.user = { id: "customer-a" };
  mocks.admin = false;
  sessionStorage.clear();
  mocks.getSupportSettingsFn.mockResolvedValue({
    hours: null,
    introduction: null,
    timezone: "Asia/Seoul",
    revision: 0,
  });
  mocks.listSupportTicketsFn.mockResolvedValue(empty);
  mocks.listAdminSupportTicketsFn.mockResolvedValue(empty);
  mocks.listSupportDocumentsFn.mockResolvedValue(empty);
  mocks.listAdminSupportDocumentsFn.mockResolvedValue(empty);
  mocks.getSupportTicketFn.mockResolvedValue(detail);
});
afterEach(cleanup);
describe("support browser components with mocked application boundary", () => {
  it("lets a visitor read published topic guidance and carries the selected onboarding topic through login", async () => {
    mocks.user = null;
    mocks.listSupportDocumentsFn.mockResolvedValue({
      ...empty,
      total: 1,
      items: [{ id, title: "공개한 질문", body: "게시 중인 답변" }],
    });
    render(<SupportHome />);
    fireEvent.change(screen.getByTestId("support-topic"), { target: { value: "onboarding" } });
    fireEvent.click(screen.getByRole("button", { name: "입점 문의 도움말" }));
    fireEvent.click(await screen.findByText("공개한 질문"));
    expect(screen.getByText("게시 중인 답변")).toBeVisible();
    expect(mocks.listSupportDocumentsFn).toHaveBeenCalledExactlyOnceWith({
      data: { kind: "faq", purpose: "onboarding", query: "", page: 1 },
    });
    expect(screen.getByRole("link", { name: "입점 자주 묻는 질문 전체 보기" })).toHaveAttribute(
      "data-purpose",
      "onboarding",
    );
    expect(screen.getByRole("link", { name: "입점 신청서 열기" })).toHaveAttribute(
      "href",
      "/counselor-apply",
    );
    expect(screen.getByRole("link", { name: "로그인" })).toHaveAttribute(
      "data-redirect",
      "/support?topic=onboarding",
    );
    expect(mocks.listSupportTicketsFn).not.toHaveBeenCalled();
  });
  it("retries public FAQs without sending the drafted inquiry and clears old guidance when the topic changes", async () => {
    mocks.listSupportDocumentsFn
      .mockRejectedValueOnce(new Error("temporary"))
      .mockResolvedValue(empty);
    render(<SupportHome />);
    fireEvent.change(screen.getByTestId("support-subject"), {
      target: { value: "작성 중인 제목" },
    });
    fireEvent.change(screen.getByTestId("support-body"), {
      target: { value: "저장 전 문의 본문" },
    });
    fireEvent.click(screen.getByRole("button", { name: "예약 문의 도움말" }));
    const help = screen.getByRole("region", { name: "예약 관련 안내" });
    expect(await within(help).findByRole("alert")).toBeVisible();
    expect(within(help).queryByText("이 주제로 게시된 질문이 없습니다.")).not.toBeInTheDocument();
    fireEvent.click(within(help).getByRole("button", { name: "다시 불러오기" }));
    expect(await within(help).findByText("이 주제로 게시된 질문이 없습니다.")).toBeVisible();
    fireEvent.change(screen.getByTestId("support-topic"), { target: { value: "onboarding" } });
    expect(screen.queryByRole("region", { name: "예약 관련 안내" })).not.toBeInTheDocument();
    expect(screen.getByTestId("support-body")).toHaveValue("저장 전 문의 본문");
    expect(mocks.createSupportTicketFn).not.toHaveBeenCalled();
  });
  it("starts status editing at the saved state and requires an explicit change", async () => {
    mocks.getSupportTicketFn.mockResolvedValue({
      ...detail,
      canManage: true,
      ticket: { ...detail.ticket, status: "closed", revision: 7 },
    });
    render(<SupportTicketPage ticketId={id} />);
    await screen.findByTestId("support-status");
    expect(screen.getByTestId("support-status")).toHaveValue("closed");
    expect(screen.getByTestId("support-status-save")).toBeDisabled();
    fireEvent.submit(screen.getByTestId("support-status-save").closest("form")!);
    expect(mocks.setSupportTicketStatusFn).not.toHaveBeenCalled();
  });
  it("keeps a pending status choice tied to the revision that was shown when chosen", async () => {
    mocks.getSupportTicketFn.mockResolvedValue({ ...detail, canManage: true });
    render(<SupportTicketPage ticketId={id} />);
    await screen.findByTestId("support-status");
    fireEvent.change(screen.getByTestId("support-status"), { target: { value: "resolved" } });
    mocks.getSupportTicketFn.mockResolvedValue({
      ...detail,
      canManage: true,
      ticket: { ...detail.ticket, status: "closed", revision: 2 },
    });
    act(() => window.dispatchEvent(new Event("daon:community-changed")));
    await waitFor(() =>
      expect(screen.getByTestId("support-ticket-state")).toHaveTextContent("종료"),
    );
    expect(screen.getByTestId("support-status")).toHaveValue("resolved");
    expect(screen.getByTestId("support-status-save")).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("문의가 변경되었습니다.");
    fireEvent.submit(screen.getByTestId("support-status-save").closest("form")!);
    expect(mocks.setSupportTicketStatusFn).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "선택 초기화" }));
    expect(screen.getByTestId("support-status")).toHaveValue("closed");
    expect(screen.getByTestId("support-status-save")).toBeDisabled();
  });
  it("saves the explicitly chosen state and shows the authoritative state after reload", async () => {
    mocks.getSupportTicketFn.mockResolvedValue({ ...detail, canManage: true });
    mocks.setSupportTicketStatusFn.mockImplementation(async () => {
      mocks.getSupportTicketFn.mockResolvedValue({
        ...detail,
        canManage: true,
        ticket: { ...detail.ticket, status: "resolved", revision: 2 },
      });
      return { ticketId: id, status: "resolved", revision: 2 };
    });
    render(<SupportTicketPage ticketId={id} />);
    await screen.findByTestId("support-status");
    expect(screen.getByTestId("support-status")).toHaveValue("open");
    fireEvent.change(screen.getByTestId("support-message"), { target: { value: "작성 중 답변" } });
    fireEvent.change(screen.getByTestId("support-status"), { target: { value: "resolved" } });
    act(() => window.dispatchEvent(new Event("daon:community-changed")));
    await waitFor(() => expect(screen.getByTestId("support-status-save")).toBeEnabled());
    expect(screen.getByTestId("support-message")).toHaveValue("작성 중 답변");
    fireEvent.click(screen.getByTestId("support-status-save"));
    await waitFor(() =>
      expect(screen.getByTestId("support-ticket-state")).toHaveTextContent("해결"),
    );
    expect(mocks.setSupportTicketStatusFn).toHaveBeenCalledTimes(1);
    expect(mocks.setSupportTicketStatusFn.mock.calls[0][0].data).toMatchObject({
      ticketId: id,
      status: "resolved",
      expectedRevision: 1,
      requestId: expect.any(String),
    });
    expect(screen.getByTestId("support-status")).toHaveValue("resolved");
    expect(screen.getByTestId("support-status-save")).toBeDisabled();
    expect(screen.getByTestId("support-message")).toHaveValue("작성 중 답변");
  });
  it("keeps the same request for an unchanged failed status retry", async () => {
    mocks.getSupportTicketFn.mockResolvedValue({ ...detail, canManage: true });
    mocks.setSupportTicketStatusFn.mockRejectedValue(new Error("조회가 지연되고 있어요."));
    render(<SupportTicketPage ticketId={id} />);
    await screen.findByTestId("support-status");
    fireEvent.change(screen.getByTestId("support-status"), { target: { value: "resolved" } });
    fireEvent.click(screen.getByTestId("support-status-save"));
    await screen.findByText("조회가 지연되고 있어요.");
    expect(screen.getByTestId("support-status")).toHaveValue("resolved");
    fireEvent.click(screen.getByTestId("support-status-save"));
    await waitFor(() => expect(mocks.setSupportTicketStatusFn).toHaveBeenCalledTimes(2));
    expect(mocks.setSupportTicketStatusFn.mock.calls[1][0]).toEqual(
      mocks.setSupportTicketStatusFn.mock.calls[0][0],
    );
  });
  it("lets a rejected revision be reloaded without silently rebasing the pending choice", async () => {
    mocks.getSupportTicketFn.mockResolvedValue({ ...detail, canManage: true });
    mocks.setSupportTicketStatusFn.mockRejectedValue(new Error("다른 변경이 먼저 저장되었습니다."));
    render(<SupportTicketPage ticketId={id} />);
    await screen.findByTestId("support-status");
    fireEvent.change(screen.getByTestId("support-status"), { target: { value: "resolved" } });
    fireEvent.click(screen.getByTestId("support-status-save"));
    await screen.findByText("다른 변경이 먼저 저장되었습니다.");
    mocks.getSupportTicketFn.mockResolvedValue({
      ...detail,
      canManage: true,
      ticket: { ...detail.ticket, status: "closed", revision: 2 },
    });
    fireEvent.click(screen.getByRole("button", { name: "최신 상태 확인" }));
    await waitFor(() =>
      expect(screen.getByTestId("support-ticket-state")).toHaveTextContent("종료"),
    );
    expect(screen.getByTestId("support-status-save")).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "선택 초기화" }));
    fireEvent.change(screen.getByTestId("support-status"), { target: { value: "resolved" } });
    fireEvent.click(screen.getByTestId("support-status-save"));
    await waitFor(() => expect(mocks.setSupportTicketStatusFn).toHaveBeenCalledTimes(2));
    expect(mocks.setSupportTicketStatusFn.mock.calls[0][0].data.expectedRevision).toBe(1);
    expect(mocks.setSupportTicketStatusFn.mock.calls[1][0].data.expectedRevision).toBe(2);
    expect(mocks.setSupportTicketStatusFn.mock.calls[1][0].data.requestId).not.toBe(
      mocks.setSupportTicketStatusFn.mock.calls[0][0].data.requestId,
    );
  });
  it("removes status choices and ignores a late save after an account switch", async () => {
    let finish!: (value: unknown) => void;
    mocks.getSupportTicketFn.mockResolvedValue({ ...detail, canManage: true });
    mocks.setSupportTicketStatusFn.mockImplementation(
      () => new Promise((resolve) => (finish = resolve)),
    );
    const rendered = render(<SupportTicketPage ticketId={id} />);
    await screen.findByTestId("support-status");
    fireEvent.change(screen.getByTestId("support-status"), { target: { value: "resolved" } });
    fireEvent.click(screen.getByTestId("support-status-save"));
    await waitFor(() => expect(mocks.setSupportTicketStatusFn).toHaveBeenCalledTimes(1));
    mocks.user = { id: "other-owner" };
    mocks.getSupportTicketFn.mockResolvedValue({
      ...detail,
      canManage: true,
      ticket: { ...detail.ticket, status: "closed", revision: 4 },
    });
    rendered.rerender(<SupportTicketPage ticketId={id} />);
    await waitFor(() => expect(screen.getByTestId("support-status")).toHaveValue("closed"));
    await act(async () => finish({ ticketId: id, status: "resolved", revision: 2 }));
    expect(screen.getByTestId("support-status")).toHaveValue("closed");
    expect(screen.getByTestId("support-status-save")).toBeDisabled();
    expect(screen.queryByText("저장했습니다.")).not.toBeInTheDocument();
  });
  it("carries the onboarding topic through the login link and submits it with the existing API", async () => {
    mocks.user = null;
    const rendered = render(<SupportHome initialTopic="onboarding" />);
    expect(screen.getByRole("link", { name: "로그인" })).toHaveAttribute(
      "data-redirect",
      "/support?topic=onboarding",
    );
    expect(mocks.createSupportTicketFn).not.toHaveBeenCalled();
    mocks.user = { id: "customer-a" };
    mocks.createSupportTicketFn.mockResolvedValue({ ticketId: id, page: 1 });
    rendered.rerender(<SupportHome initialTopic="onboarding" />);
    expect(screen.getByLabelText("문의 주제")).toHaveValue("onboarding");
    fireEvent.change(screen.getByLabelText("문의 제목"), { target: { value: "입점 준비 문의" } });
    fireEvent.change(screen.getByLabelText("문의 내용"), { target: { value: "신청서 보완 방법" } });
    fireEvent.click(screen.getByTestId("support-submit"));
    await screen.findByText("접수한 문의 보기");
    expect(mocks.createSupportTicketFn).toHaveBeenCalledTimes(1);
    expect(mocks.createSupportTicketFn.mock.calls[0][0].data).toMatchObject({
      topic: "onboarding",
      subject: "입점 준비 문의",
      body: "신청서 보완 방법",
    });
    expect(screen.getByLabelText("문의 내용")).toHaveValue("");
  });

  it("does not overwrite an edited inquiry when the navigation hint changes", async () => {
    const rendered = render(<SupportHome initialTopic="onboarding" />);
    fireEvent.change(screen.getByLabelText("문의 주제"), { target: { value: "account" } });
    fireEvent.change(screen.getByLabelText("문의 제목"), { target: { value: "작성 중인 제목" } });
    fireEvent.change(screen.getByLabelText("문의 내용"), { target: { value: "작성 중인 내용" } });
    rendered.rerender(<SupportHome initialTopic="booking" />);
    expect(screen.getByLabelText("문의 주제")).toHaveValue("account");
    expect(screen.getByLabelText("문의 제목")).toHaveValue("작성 중인 제목");
    expect(screen.getByLabelText("문의 내용")).toHaveValue("작성 중인 내용");
    expect(mocks.createSupportTicketFn).not.toHaveBeenCalled();
    mocks.user = { id: "customer-b" };
    rendered.rerender(<SupportHome initialTopic="onboarding" />);
    expect(screen.getByLabelText("문의 주제")).toHaveValue("onboarding");
    expect(screen.getByLabelText("문의 제목")).toHaveValue("");
    expect(screen.getByLabelText("문의 내용")).toHaveValue("");
  });
  it("shows honest unset hours, preserves failed input, blocks double submit and retries same request UUID", async () => {
    let reject!: (error: Error) => void;
    mocks.createSupportTicketFn
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, rejectFn) => {
            reject = rejectFn;
          }),
      )
      .mockResolvedValue({ ticketId: id, page: 1 });
    render(<SupportHome />);
    fireEvent.click(screen.getByRole("button", { name: "운영시간 보기" }));
    expect(await screen.findByText("운영시간이 아직 등록되지 않았습니다.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "닫기" }));
    fireEvent.change(screen.getByLabelText("문의 제목"), { target: { value: "계정 확인" } });
    fireEvent.change(screen.getByLabelText("문의 내용"), { target: { value: "비공개 질문" } });
    const form = screen.getByTestId("support-submit").closest("form")!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    await waitFor(() => expect(mocks.createSupportTicketFn).toHaveBeenCalledTimes(1));
    await act(async () => reject(new Error("일시적인 오류입니다.")));
    expect(screen.getByLabelText("문의 내용")).toHaveValue("비공개 질문");
    expect(screen.getByRole("alert")).toHaveTextContent("일시적인 오류");
    fireEvent.submit(form);
    await screen.findByText("접수한 문의 보기");
    expect(mocks.createSupportTicketFn.mock.calls[1][0].data.requestId).toBe(
      mocks.createSupportTicketFn.mock.calls[0][0].data.requestId,
    );
    expect(screen.getByLabelText("문의 내용")).toHaveValue("");
  });
  it("reads published hours independently of an administrator's unsaved form and again after saving", async () => {
    mocks.admin = true;
    let published = { hours: "시험 오전", timezone: "Asia/Seoul", introduction: null, revision: 1 };
    mocks.getSupportSettingsFn.mockImplementation(async () => published);
    mocks.saveSupportSettingsFn.mockImplementation(async ({ data }) => {
      published = { ...published, hours: data.hours, revision: published.revision + 1 };
      return published;
    });
    const view = render(<AdminSupportContent />);
    const hours = await screen.findByRole("textbox", { name: "운영시간 안내" });
    fireEvent.change(hours, { target: { value: "시험 오후" } });
    const preview = screen.getByRole("button", { name: "고객 화면의 운영시간 확인" });
    fireEvent.click(preview);
    let panel = await screen.findByRole("dialog", { name: "고객센터 운영시간" });
    expect(await within(panel).findByText("시험 오전")).toBeVisible();
    expect(within(panel).queryByText("시험 오후")).not.toBeInTheDocument();
    expect(mocks.saveSupportSettingsFn).not.toHaveBeenCalled();
    fireEvent.click(within(panel).getByRole("button", { name: "닫기" }));
    expect(hours).toHaveValue("시험 오후");
    fireEvent.click(screen.getByRole("button", { name: "운영 안내 저장" }));
    await waitFor(() => expect(mocks.saveSupportSettingsFn).toHaveBeenCalledTimes(1));
    fireEvent.click(preview);
    panel = await screen.findByRole("dialog", { name: "고객센터 운영시간" });
    expect(await within(panel).findByText("시험 오후")).toBeVisible();
    expect(within(panel).getByText(/Asia\/Seoul/)).toBeVisible();
    view.unmount();

    mocks.admin = false;
    mocks.user = null;
    render(<SupportHome />);
    fireEvent.click(screen.getByRole("button", { name: "운영시간 보기" }));
    expect(await screen.findByText("시험 오후")).toBeVisible();
    expect(mocks.saveSupportSettingsFn).toHaveBeenCalledTimes(1);
  });
  it("re-reads guest hours on opening, distinguishes a failed read from an empty schedule and retries", async () => {
    mocks.user = null;
    const settings = {
      hours: "이전 운영시간",
      introduction: "시험 고객센터",
      timezone: "Asia/Seoul",
    };
    mocks.getSupportSettingsFn.mockResolvedValue(settings);
    render(<SupportHome />);
    await screen.findByText("시험 고객센터");
    mocks.getSupportSettingsFn.mockRejectedValueOnce(new Error("일시적인 오류입니다."));
    fireEvent.click(screen.getByRole("button", { name: "운영시간 보기" }));
    const panel = within(await screen.findByRole("dialog", { name: "고객센터 운영시간" }));
    expect(await panel.findByRole("alert")).toBeVisible();
    expect(panel.queryByText("이전 운영시간")).not.toBeInTheDocument();
    expect(panel.queryByText("운영시간이 아직 등록되지 않았습니다.")).not.toBeInTheDocument();
    mocks.getSupportSettingsFn.mockResolvedValue({ ...settings, hours: null });
    fireEvent.click(panel.getByRole("button", { name: "다시 불러오기" }));
    expect(await panel.findByText("운영시간이 아직 등록되지 않았습니다.")).toBeVisible();
  });
  it("opens the published hours for a guest and restores focus when the panel closes", async () => {
    mocks.user = null;
    mocks.getSupportSettingsFn.mockResolvedValue({
      hours: "합성 운영 안내",
      timezone: "Asia/Seoul",
    });
    render(<SupportHome />);
    const trigger = screen.getByRole("button", { name: "운영시간 보기" });
    trigger.focus();
    fireEvent.click(trigger);
    const panel = await screen.findByRole("dialog", { name: "고객센터 운영시간" });
    await waitFor(() => expect(panel).toHaveTextContent("합성 운영 안내"));
    expect(panel).toHaveTextContent("Asia/Seoul");
    fireEvent.keyDown(panel, { key: "Escape" });
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("masks previous account ticket data and discards late responses", async () => {
    let resolveOld!: (value: unknown) => void;
    mocks.listSupportTicketsFn
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOld = resolve;
          }),
      )
      .mockResolvedValue(empty);
    const rendered = render(<SupportHome />);
    await waitFor(() => expect(mocks.listSupportTicketsFn).toHaveBeenCalledTimes(1));
    mocks.user = { id: "customer-b" };
    rendered.rerender(<SupportHome />);
    await waitFor(() => expect(mocks.listSupportTicketsFn).toHaveBeenCalledTimes(2));
    await act(async () =>
      resolveOld({
        ...empty,
        items: [{ ...detail.ticket, subject: "A계정 비공개 제목" }],
        total: 1,
      }),
    );
    expect(screen.queryByText("A계정 비공개 제목")).not.toBeInTheDocument();
    mocks.user = null;
    rendered.rerender(<SupportHome />);
    expect(screen.getByText("로그인", { selector: "a" })).toBeInTheDocument();
    expect(screen.queryByLabelText("문의 내용")).not.toBeInTheDocument();
  });
  it("does not apply a late create result after an account switch", async () => {
    let resolveOld!: (value: unknown) => void;
    mocks.createSupportTicketFn.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve;
        }),
    );
    const rendered = render(<SupportHome />);
    fireEvent.change(screen.getByLabelText("문의 제목"), { target: { value: "A 제목" } });
    fireEvent.change(screen.getByLabelText("문의 내용"), { target: { value: "A 내용" } });
    fireEvent.click(screen.getByTestId("support-submit"));
    await waitFor(() => expect(mocks.createSupportTicketFn).toHaveBeenCalledTimes(1));
    mocks.user = { id: "customer-b" };
    rendered.rerender(<SupportHome />);
    await act(async () => resolveOld({ ticketId: id, page: 1 }));
    expect(screen.queryByText("접수한 문의 보기")).not.toBeInTheDocument();
    expect(screen.getByLabelText("문의 제목")).toHaveValue("");
  });
  it("renders hostile inquiry text inertly and keeps admin controls off customer detail", async () => {
    mocks.sendSupportMessageFn.mockResolvedValue({ ticketId: id, messageId: "2", page: 1 });
    const rendered = render(<SupportTicketPage ticketId={id} />);
    await screen.findByText("내 비공개 문의");
    expect(screen.getByTestId("support-message-body")).toHaveTextContent(
      "<img src=x onerror=alert(1)>",
    );
    expect(rendered.container.querySelector("img")).toBeNull();
    expect(screen.queryByTestId("support-status-save")).not.toBeInTheDocument();
    fireEvent.change(screen.getByTestId("support-message"), { target: { value: "추가 질문" } });
    fireEvent.click(screen.getByTestId("support-message-submit"));
    await waitFor(() => expect(mocks.sendSupportMessageFn).toHaveBeenCalledTimes(1));
    expect(mocks.sendSupportMessageFn.mock.calls[0][0].data).toMatchObject({
      ticketId: id,
      body: "추가 질문",
    });
    mocks.user = null;
    rendered.rerender(<SupportTicketPage ticketId={id} />);
    expect(screen.getByText("로그인", { selector: "a" })).toHaveAttribute(
      "data-redirect",
      `/support/${id}`,
    );
    expect(screen.queryByText("내 비공개 문의")).not.toBeInTheDocument();
  });
  it("requires explicit policy confirmation and sends publication concurrency revision", async () => {
    const saved = vi.fn();
    mocks.publishSupportDocumentFn.mockResolvedValue({
      documentId: id,
      published: true,
      revision: 3,
      publicationRevision: 5,
    });
    render(
      <SupportDocumentEditor ownerId="admin" kind="policy" detail={document} onSaved={saved} />,
    );
    expect(screen.getByTestId("support-content-publish")).toBeDisabled();
    fireEvent.click(screen.getByTestId("support-policy-confirm"));
    expect(screen.getByTestId("support-content-publish")).toBeEnabled();
    fireEvent.change(screen.getByTestId("support-content-body"), {
      target: { value: "미저장 수정" },
    });
    expect(screen.getByTestId("support-content-publish")).toBeDisabled();
    fireEvent.change(screen.getByTestId("support-content-body"), {
      target: { value: document.document.body },
    });
    fireEvent.click(screen.getByTestId("support-content-publish"));
    await waitFor(() => expect(saved).toHaveBeenCalledWith(id));
    expect(mocks.publishSupportDocumentFn.mock.calls[0][0].data).toMatchObject({
      expectedRevision: 3,
      expectedPublicationRevision: 4,
      policyConfirmed: true,
      publish: true,
    });
    expect(screen.getByText("보존된 버전 이력 (1)")).toBeInTheDocument();
  });
  it("FAQ searches through the application boundary, renders native accordions and empty states", async () => {
    mocks.listSupportDocumentsFn
      .mockResolvedValueOnce({
        ...empty,
        total: 1,
        items: [
          {
            ...document.document,
            kind: "faq",
            title: "계정 질문",
            body: "안전한 답변",
            publishedRevision: 3,
            publishedAt: "2026-10-27T01:00:00Z",
          },
        ],
      })
      .mockResolvedValue(empty);
    render(<SupportPublicDocuments kind="faq" />);
    const question = await screen.findByText("계정 질문");
    expect(question.tagName).toBe("SUMMARY");
    expect(question.closest("details")).not.toHaveAttribute("open");
    fireEvent.change(screen.getByTestId("support-document-search"), {
      target: { value: "없는 검색어" },
    });
    fireEvent.click(screen.getByText("검색", { selector: "button" }));
    await screen.findByText("검색 결과가 없습니다.");
    expect(mocks.listSupportDocumentsFn).toHaveBeenLastCalledWith({
      data: { kind: "faq", query: "없는 검색어", page: 1, purpose: "all" },
    });
  });
  it("ops/nonadmin accounts never load support management content", () => {
    render(
      <>
        <AdminSupport />
        <AdminSupportContent />
      </>,
    );
    expect(screen.getAllByRole("alert")).toHaveLength(2);
    expect(mocks.listAdminSupportTicketsFn).not.toHaveBeenCalled();
    expect(mocks.listAdminSupportDocumentsFn).not.toHaveBeenCalled();
    expect(mocks.getSupportSettingsFn).not.toHaveBeenCalled();
  });
});
