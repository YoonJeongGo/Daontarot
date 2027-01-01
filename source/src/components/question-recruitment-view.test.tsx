import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { axe } from "jest-axe";
import type { QwrOptions, QwrPublic } from "@/lib/question-recruitment";
const m = vi.hoisted(() => ({
  create: vi.fn(),
  action: vi.fn(),
  edit: vi.fn(),
  list: vi.fn(),
  options: vi.fn(),
  get: vi.fn(),
  user: { id: "12345678-1234-4000-8000-123456789abc" } as { id: string } | null,
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
  useBlocker: () => ({}),
}));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: m.user, loading: false }) }));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/components/question-connections", () => ({
  QuestionCounselorPreview: () => <button>상담사 소개·후기 보기</button>,
}));
vi.mock("@/lib/question-recruitment.functions", () => ({
  qwrCreateFn: m.create,
  qwrActionFn: m.action,
  qwrEditFn: m.edit,
  qwrListFn: m.list,
  qwrSignedListFn: m.list,
  qwrOptionsFn: m.options,
  qwrGetFn: m.get,
  qwrSignedGetFn: m.get,
}));
import { QuestionRequestHub } from "./question-recruitment-view";
import { CreateRequest } from "./question-request-create";
import { PublicRequest } from "./question-request-detail";
import { readQwrSearch } from "@/lib/question-recruitment";
const A = "12345678-1234-4000-8000-123456789abc",
  T = "12345678-1234-4000-8000-123456789abd",
  C = "12345678-1234-4000-8000-123456789abe";
const options: QwrOptions = {
  actorId: A,
  kind: "customer",
  enabled: true,
  tickets: [
    {
      id: T,
      state: "available",
      revision: 1,
      policyId: T,
      title: "시험 모집권",
      version: 1,
      scope: "public",
      targetCount: 2,
      deadlineMinutes: 60,
    },
  ],
  counselors: [],
  myCounselors: [],
};
const item: QwrPublic = {
  id: T,
  title: "공개 모집 질문",
  body: "공개 내용",
  kind: "choice",
  options: ["하나", "둘"],
  visibility: "public",
  hidden: false,
  status: "accepted",
  revision: 3,
  deadlineAt: "2099-01-01T00:00:00Z",
  deadlinePassed: false,
  closedReason: null,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  targetCount: 2,
  participantCount: 2,
  answerCount: 1,
  ownerAlias: "질문자",
  policyVersion: 1,
  isOwner: false,
  joined: true,
  myAnswer: false,
  canJoin: false,
  canAnswer: true,
  canEdit: false,
  choiceCounts: [1, 0],
  answers: [
    {
      body: "첫 답변",
      choice: 0,
      createdAt: "2026-01-01T01:00:00Z",
      counselor: { id: C, name: "상담사 A", specialty: "타로" },
    },
  ],
};
beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  m.user = { id: A };
  m.options.mockResolvedValue(options);
  m.list.mockResolvedValue({ actorId: A, items: [], total: 0, page: 1, size: 20 });
  m.get.mockResolvedValue({ actorId: A, item });
  m.create.mockResolvedValue({ actorId: A, item });
  m.action.mockResolvedValue({ actorId: A, item });
});
describe("recruitment user paths", () => {
  it("retains the editor's original revision across a background refresh and preserves a rejected draft", async () => {
    const editable = {
      ...item,
      isOwner: true,
      canEdit: true,
      canAnswer: false,
      participantCount: 0,
      answerCount: 0,
    };
    m.edit.mockRejectedValue(new Error("내용이 변경됐어요. 새로고침 후 확인해 주세요."));
    const { rerender } = render(
      <PublicRequest item={editable} owner={A} enabled counselors={[]} reload={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "질문 수정" }));
    fireEvent.change(screen.getByLabelText("수정 제목"), { target: { value: "내 수정 초안" } });
    rerender(
      <PublicRequest
        item={{ ...editable, revision: 4, title: "다른 저장 내용" }}
        owner={A}
        enabled
        counselors={[]}
        reload={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "수정 저장" }));
    await waitFor(() =>
      expect(m.edit).toHaveBeenCalledWith({
        data: expect.objectContaining({ expectedRevision: 3, title: "내 수정 초안" }),
      }),
    );
    await screen.findByRole("alert");
    expect(screen.getByLabelText("수정 제목")).toHaveValue("내 수정 초안");
  });
  it("requires explicit visibility and public acknowledgement, submits a real request and clears only on success", async () => {
    const done = vi.fn();
    render(<CreateRequest owner={A} options={options} onCreated={done} />);
    expect(screen.getByRole("combobox", { name: "의뢰 방식" })).toHaveValue("");
    fireEvent.change(screen.getByRole("combobox", { name: "의뢰 방식" }), {
      target: { value: "public" },
    });
    fireEvent.change(screen.getByRole("combobox", { name: "이용권" }), { target: { value: T } });
    fireEvent.change(screen.getByLabelText("제목"), { target: { value: "새 모집" } });
    fireEvent.change(screen.getByLabelText("질문 내용"), {
      target: { value: "함께 답변해주세요" },
    });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "의뢰 보내기" }));
    await waitFor(() => expect(m.create).toHaveBeenCalledOnce());
    expect(m.create.mock.calls[0][0].data).toMatchObject({
      ticketId: T,
      title: "새 모집",
      kind: "text",
      options: [],
    });
    expect(m.create.mock.calls[0][0].data).not.toHaveProperty("targetCount");
    await waitFor(() => expect(done).toHaveBeenCalledWith(T));
  });
  it("keeps the answer after an error and retries the same unchanged request identity", async () => {
    m.action.mockRejectedValueOnce(
      new Error("현재 상태에서는 처리할 수 없어요. 새로고침해 주세요."),
    );
    render(<PublicRequest item={item} owner={A} enabled counselors={[]} reload={vi.fn()} />);
    fireEvent.change(screen.getByRole("combobox", { name: "답변 선택" }), {
      target: { value: "1" },
    });
    fireEvent.change(screen.getByLabelText("답변 내용"), { target: { value: "남길 답변" } });
    fireEvent.click(screen.getByRole("button", { name: "답변 보내기" }));
    await screen.findByRole("alert");
    expect(screen.getByLabelText("답변 내용")).toHaveValue("남길 답변");
    fireEvent.click(screen.getByRole("button", { name: "답변 보내기" }));
    await waitFor(() => expect(m.action).toHaveBeenCalledTimes(2));
    expect(m.action.mock.calls[0][0].data.requestId).toBe(m.action.mock.calls[1][0].data.requestId);
  });
  it("shows actual vote ratios and counselor destination; locks edit after participation", async () => {
    const { container } = render(
      <PublicRequest item={item} owner={A} enabled counselors={[]} reload={vi.fn()} />,
    );
    expect(screen.getByText("하나 · 1명 (100%)")).toBeVisible();
    expect(screen.getByText("둘 · 0명 (0%)")).toBeVisible();
    expect(screen.getByRole("link", { name: "상담사 A · 타로" })).toHaveAttribute(
      "href",
      "/counselors/" + C,
    );
    expect(screen.queryByRole("button", { name: "질문 수정" })).not.toBeInTheDocument();
    expect((await axe(container)).violations).toEqual([]);
  });
  it("uses only the owner profile choices supplied by the server for participation", async () => {
    render(
      <PublicRequest
        item={{ ...item, canJoin: true, canAnswer: false, joined: false, participantCount: 1 }}
        owner={A}
        enabled
        counselors={[{ id: C, alias: "내 상담사" }]}
        reload={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByRole("combobox", { name: "참여할 상담사" }), {
      target: { value: C },
    });
    fireEvent.click(screen.getByRole("button", { name: "참여 수락" }));
    await waitFor(() =>
      expect(m.action).toHaveBeenCalledWith({
        data: expect.objectContaining({ counselorId: C, action: "join", expectedRevision: 3 }),
      }),
    );
  });
  it("keeps URL filters, clamps actual page and masks another account response", async () => {
    const changed = vi.fn();
    m.list.mockResolvedValue({ actorId: A, items: [], total: 0, page: 1, size: 20 });
    const { rerender } = render(
      <QuestionRequestHub
        state={readQwrSearch({ scope: "mine", kind: "choice", status: "closed", page: 9 })}
        onChange={changed}
      />,
    );
    await waitFor(() =>
      expect(changed).toHaveBeenCalledWith(
        expect.objectContaining({ scope: "mine", kind: "choice", status: "closed", page: 1 }),
        true,
      ),
    );
    m.list.mockResolvedValue({ actorId: "different", items: [item], total: 1, page: 1, size: 20 });
    rerender(<QuestionRequestHub state={readQwrSearch({ scope: "public" })} onChange={changed} />);
    await waitFor(() => expect(m.list).toHaveBeenCalledTimes(2));
    expect(screen.queryByText("공개 모집 질문")).not.toBeInTheDocument();
  });
});
