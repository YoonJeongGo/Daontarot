import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "jest-axe";
import type { QwfDashboard, QwfItem } from "@/lib/question-workflows";
const m = vi.hoisted(() => ({
  user: { id: "12345678-1234-4000-8000-123456789abc" } as { id: string } | null,
  admin: false,
  dashboard: vi.fn(),
  create: vi.fn(),
  action: vi.fn(),
  audit: vi.fn(),
  policy: vi.fn(),
  issue: vi.fn(),
  inspect: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: m.user, loading: false }) }));
vi.mock("@/hooks/use-admin-access", () => ({
  useAdminAccess: () => ({ isAdmin: m.admin, userId: m.user?.id, loading: false }),
}));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => <header /> }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => <footer /> }));
vi.mock("@/lib/question-workflows.functions", () => ({
  qwfDashboardFn: m.dashboard,
  qwfCreateFn: m.create,
  qwfActionFn: m.action,
  qwfAdminDashboardFn: m.audit,
  qwfPolicyFn: m.policy,
  qwfIssueFn: m.issue,
  qwfInspectFn: m.inspect,
}));
import { AdminQuestionRequestsPage, QuestionRequestsPage } from "./question-workflows-view";
const A = "12345678-1234-4000-8000-123456789abc",
  C = "12345678-1234-4000-8000-123456789abd",
  T = "12345678-1234-4000-8000-123456789abe";
const item: QwfItem = {
  id: T,
  ownerId: A,
  counselorId: C,
  counselorUserId: C,
  ownerAlias: "회원 A",
  counselorAlias: "상담사 A",
  title: "나의 비공개 질문",
  body: "보호되는 본문",
  kind: "text",
  options: [],
  status: "requested",
  revision: 1,
  deadlineAt: "2030-01-01T01:00:00Z",
  closedReason: null,
  ticketId: T,
  policyId: T,
  policyVersion: 1,
  createdAt: "2030-01-01T00:00:00Z",
  updatedAt: "2030-01-01T00:00:00Z",
  answer: null,
  events: [],
};
const data: QwfDashboard = {
  actorId: A,
  enabled: true,
  kind: "customer",
  items: [],
  tickets: [
    {
      id: T,
      policyId: T,
      policyVersion: 1,
      title: "명시 시험권",
      deadlineMinutes: 60,
      state: "available",
      revision: 1,
    },
  ],
  counselors: [{ id: C, alias: "상담사 A" }],
  page: 1,
  size: 20,
  total: 0,
};
beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  m.user = { id: A };
  m.admin = false;
  m.dashboard.mockResolvedValue(data);
  m.create.mockResolvedValue({ actorId: A, item });
  m.action.mockResolvedValue({ actorId: A, item });
  m.audit.mockResolvedValue({
    actorId: A,
    enabled: true,
    policies: [{ id: T, title: "시험 정책", version: 1, deadlineMinutes: 60 }],
    participants: [{ id: A, alias: "회원 A" }],
    items: [item],
    events: [],
    page: 1,
    size: 20,
    total: 1,
  });
  m.policy.mockResolvedValue({ id: T });
  m.issue.mockResolvedValue({ id: T });
  m.inspect.mockResolvedValue({ actorId: A, item });
});
describe("designated question customer, counselor and administrator screens", () => {
  it("preserves the exact permission notice on the customer reader", async () => {
    m.dashboard.mockRejectedValue(new Error("이 요청에 접근할 권한이 없어요."));
    render(<QuestionRequestsPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent("이 요청에 접근할 권한이 없어요.");
    expect(screen.queryByText("글을 불러오지 못했습니다.")).not.toBeInTheDocument();
  });
  it("does not expose a raw server error through the administrator reader", async () => {
    m.admin = true;
    m.audit.mockRejectedValue(
      new Error("QWF_FORBIDDEN private body secret 이 요청에 접근할 권한이 없어요."),
    );
    render(<AdminQuestionRequestsPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent("질문 의뢰를 불러오지 못했어요.");
    expect(screen.queryByText(/private body secret/)).not.toBeInTheDocument();
  });
  it("preserves failed drafts, reuses retry id, locks pending inputs and clears only on success", async () => {
    m.create.mockRejectedValueOnce(new Error("저장 실패"));
    const view = render(<QuestionRequestsPage />);
    fireEvent.change(await screen.findByRole("combobox", { name: "이용권" }), {
      target: { value: T },
    });
    fireEvent.change(screen.getByRole("combobox", { name: "상담사" }), { target: { value: C } });
    fireEvent.change(screen.getByLabelText("제목"), { target: { value: "나의 질문" } });
    fireEvent.change(screen.getByLabelText("질문"), { target: { value: "질문 초안" } });
    const send = screen.getByRole("button", { name: "의뢰 보내기" });
    fireEvent.click(send);
    await screen.findByRole("alert");
    expect(screen.getByLabelText("질문")).toHaveValue("질문 초안");
    let finish!: (r: unknown) => void;
    m.create.mockImplementationOnce(
      () =>
        new Promise((r) => {
          finish = r;
        }),
    );
    fireEvent.click(send);
    fireEvent.click(send);
    await waitFor(() => expect(m.create).toHaveBeenCalledTimes(2));
    expect(m.create.mock.calls[0][0].data.requestId).toBe(m.create.mock.calls[1][0].data.requestId);
    expect(screen.getByLabelText("질문")).toBeDisabled();
    await act(async () => {
      finish({ actorId: A, item });
    });
    expect(screen.getByLabelText("질문")).toHaveValue("");
    expect((await axe(view.container)).violations).toEqual([]);
  });
  it("lets assigned counselors accept and answer with current revision while preserving failed answer", async () => {
    m.user = { id: C };
    m.dashboard.mockResolvedValue({
      ...data,
      actorId: C,
      kind: "counselor",
      items: [item],
      tickets: [],
      total: 1,
    });
    const view = render(<QuestionRequestsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "의뢰 수락" }));
    await waitFor(() =>
      expect(m.action).toHaveBeenCalledWith({
        data: expect.objectContaining({ id: T, action: "accept", expectedRevision: 1 }),
      }),
    );
    m.dashboard.mockResolvedValue({
      ...data,
      actorId: C,
      kind: "counselor",
      items: [{ ...item, status: "accepted", revision: 2 }],
      tickets: [],
      total: 1,
    });
    fireEvent.click(screen.getByRole("button", { name: "새로고침" }));
    fireEvent.change(await screen.findByLabelText("답변 내용"), {
      target: { value: "상담 답변 초안" },
    });
    m.action.mockRejectedValueOnce(new Error("답변 전송 실패"));
    fireEvent.click(screen.getByRole("button", { name: "답변 보내기" }));
    await screen.findByRole("alert");
    expect(screen.getByLabelText("답변 내용")).toHaveValue("상담 답변 초안");
    expect(m.action.mock.calls.at(-1)?.[0].data).toMatchObject({
      action: "answer",
      expectedRevision: 2,
      body: "상담 답변 초안",
      choice: null,
    });
    expect((await axe(view.container)).violations).toEqual([]);
  });
  it("renders saved choice answers and closed history without offering another consumption", async () => {
    m.dashboard.mockResolvedValue({
      ...data,
      items: [
        {
          ...item,
          status: "closed",
          kind: "choice",
          options: ["첫 선택", "둘째 선택"],
          answer: { body: "설명", choice: 1, createdAt: item.createdAt },
          events: [{ id: 1, kind: "consume", createdAt: item.createdAt }],
        },
      ],
      total: 1,
    });
    render(<QuestionRequestsPage />);
    expect(await screen.findByText("설명")).toBeVisible();
    expect(screen.getAllByText("둘째 선택")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "의뢰 마감" })).not.toBeInTheDocument();
  });
  it("hides mismatched and late prior account responses on account changes", async () => {
    let finish!: (v: QwfDashboard) => void;
    m.dashboard.mockImplementationOnce(
      () =>
        new Promise((r) => {
          finish = r;
        }),
    );
    const view = render(<QuestionRequestsPage />);
    await waitFor(() => expect(m.dashboard).toHaveBeenCalledOnce());
    m.user = { id: C };
    m.dashboard.mockResolvedValue({ ...data, actorId: C, items: [] });
    view.rerender(<QuestionRequestsPage />);
    await screen.findByText("의뢰가 없어요.");
    await act(async () => {
      finish({ ...data, items: [item] });
    });
    expect(screen.queryByText(item.body)).not.toBeInTheDocument();
    m.dashboard.mockResolvedValue({ ...data, items: [item] });
    fireEvent.click(screen.getByRole("button", { name: "새로고침" }));
    await waitFor(() => expect(m.dashboard).toHaveBeenCalledTimes(3));
    expect(screen.queryByText(item.body)).not.toBeInTheDocument();
  });
  it("requires admin access, explicit policy inputs, issue selection and a reason before body inspection", async () => {
    const denied = render(<AdminQuestionRequestsPage />);
    expect(screen.getByRole("alert")).toHaveTextContent("접근 권한");
    expect(m.audit).not.toHaveBeenCalled();
    denied.unmount();
    m.admin = true;
    const view = render(<AdminQuestionRequestsPage />);
    await screen.findByText("시험 정책");
    expect(screen.getByLabelText("답변 기한(분)")).toHaveValue(null);
    fireEvent.change(screen.getByLabelText("정책 이름"), { target: { value: "새 시험 정책" } });
    fireEvent.change(screen.getByLabelText("답변 기한(분)"), { target: { value: "60" } });
    fireEvent.click(screen.getByRole("button", { name: "정책 만들기" }));
    await waitFor(() => expect(m.policy).toHaveBeenCalledOnce());
    fireEvent.change(screen.getByRole("combobox", { name: "받을 회원" }), { target: { value: A } });
    fireEvent.change(screen.getByRole("combobox", { name: "발급 정책" }), { target: { value: T } });
    fireEvent.click(screen.getByRole("button", { name: "이용권 1장 발급" }));
    await waitFor(() => expect(m.issue).toHaveBeenCalledOnce());
    expect(screen.queryByText(item.body)).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox", { name: "조회할 의뢰" }), {
      target: { value: T },
    });
    const inspect = screen.getByRole("button", { name: "사유 남기고 열람" });
    expect(inspect).toBeDisabled();
    fireEvent.change(screen.getByLabelText("조회·처리 사유"), {
      target: { value: "고객 문의 확인" },
    });
    fireEvent.click(inspect);
    expect(await screen.findByText(item.body)).toBeVisible();
    expect(m.inspect.mock.calls[0][0].data).toMatchObject({ id: T, reason: "고객 문의 확인" });
    expect((await axe(view.container)).violations).toEqual([]);
  });
});
