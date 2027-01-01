import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { Question, QuestionDetail } from "@/lib/questions";
const mocks = vi.hoisted(() => ({
  user: { id: "owner-a" } as { id: string } | null,
  authError: null as string | null,
  retryConnection: vi.fn(),
  get: vi.fn(),
  save: vi.fn(),
  list: vi.fn(),
  answer: vi.fn(),
  counselors: vi.fn(),
  admin: false,
  verified: true,
  reports: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  useBlocker: vi.fn(),
  Link: ({
    to,
    search,
    children,
  }: {
    to: string;
    search?: Record<string, string>;
    children: ReactNode;
  }) => <a href={to + (search ? `?${new URLSearchParams(search)}` : "")}>{children}</a>,
}));
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({
    user: mocks.user,
    loading: false,
    error: mocks.authError,
    retryConnection: mocks.retryConnection,
  }),
}));
vi.mock("@/hooks/use-admin-access", () => ({
  useAdminAccess: () => ({
    userId: mocks.user?.id,
    isAdmin: mocks.admin,
    sessionVerified: mocks.verified,
    signedIn: !!mocks.user,
    loading: false,
  }),
}));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => <header /> }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => <footer /> }));
vi.mock("@/lib/catalog.functions", () => ({ getCounselorProfileFn: vi.fn() }));
vi.mock("@/lib/community.functions", () => ({ getTarotistReviewsFn: vi.fn() }));
vi.mock("@/lib/question-comments.functions", () => ({
  getQuestionCommentsFn: vi
    .fn()
    .mockResolvedValue({ items: [], total: 0, page: 1, size: 20, canWrite: false, closed: false }),
  getSignedQuestionCommentsFn: vi
    .fn()
    .mockResolvedValue({ items: [], total: 0, page: 1, size: 20, canWrite: false, closed: false }),
  saveQuestionCommentFn: vi.fn(),
  reactQuestionCommentFn: vi.fn(),
}));
vi.mock("@/lib/questions.functions", () => ({
  questionLeadersFn: vi.fn(),
  listQuestionsFn: mocks.list,
  listSignedQuestionsFn: mocks.list,
  getQuestionFn: mocks.get,
  getSignedQuestionFn: mocks.get,
  listQuestionCounselorsFn: mocks.counselors,
  saveQuestionFn: mocks.save,
  answerQuestionFn: mocks.answer,
  setQuestionStatusFn: vi.fn(),
  reactQuestionFn: vi.fn(),
  reportQuestionFn: vi.fn(),
  listQuestionReportsFn: mocks.reports,
  inspectQuestionFn: vi.fn(),
  moderateQuestionFn: vi.fn(),
}));
import { QuestionsListPage } from "./questions-view";
import { QuestionWritePage } from "./question-editor";
import { QuestionDetailPage, ChoiceResults } from "./question-detail";
import { QuestionAdminPage } from "./question-reports";
const question: Question = {
  id: "question-a",
  title: "합성 고민 제목",
  body: "합성 고민 본문",
  kind: "text",
  options: [],
  visibility: "public",
  recipientId: null,
  anonymous: true,
  authorLabel: "익명",
  status: "open",
  hidden: false,
  revision: 1,
  createdAt: "2026-10-27T00:00:00Z",
  isOwner: true,
  answerCount: 0,
  reactionCount: 0,
  liked: false,
  canEdit: true,
};
const detail: QuestionDetail = {
  question,
  answers: [],
  choices: [],
  hasAnswered: false,
  canAnswer: false,
};
beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  mocks.user = { id: "owner-a" };
  mocks.authError = null;
  mocks.admin = false;
  mocks.verified = true;
  mocks.get.mockResolvedValue(detail);
  mocks.list.mockResolvedValue({ items: [], total: 0, page: 1, size: 20 });
  mocks.counselors.mockResolvedValue([
    { id: "counselor-a", name: "합성 상담사", specialty: "타로" },
  ]);
  mocks.save.mockRejectedValue(new Error("저장하지 못했어요."));
});
describe("Q&A customer flows", () => {
  it("retries unverified private questions and writing without reading the former user's list or losing the requested destination", async () => {
    mocks.authError = "계정 연결 실패";
    const filters = {
      query: "진로",
      kind: "all" as const,
      access: "all" as const,
      scope: "mine" as const,
      sort: "recent" as const,
      page: 2,
    };
    const view = render(<QuestionsListPage filters={filters} onFilter={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "로그인 연결 다시 확인" }));
    expect(mocks.retryConnection).toHaveBeenCalledOnce();
    expect(mocks.list).not.toHaveBeenCalled();
    expect(screen.queryByRole("link", { name: "로그인" })).toBeNull();
    view.rerender(<QuestionWritePage />);
    expect(screen.getByRole("button", { name: "로그인 연결 다시 확인" })).toBeVisible();
    expect(mocks.counselors).not.toHaveBeenCalled();
    mocks.user = null;
    mocks.authError = null;
    view.rerender(<QuestionsListPage filters={filters} onFilter={vi.fn()} />);
    const login = screen.getByRole("link", { name: "로그인" });
    const dest = new URL(login.getAttribute("href")!, "https://local.invalid").searchParams.get(
      "redirectTo",
    );
    expect(new URL(dest!, "https://local.invalid").searchParams.get("scope")).toBe("mine");
    expect(new URL(dest!, "https://local.invalid").searchParams.get("page")).toBe("2");
  });
  it("preserves search, filters and page on the row link and explicit detail return", async () => {
    const filters = {
      query: "진로",
      kind: "text" as const,
      access: "public" as const,
      scope: "all" as const,
      sort: "popular" as const,
      page: 3,
    };
    mocks.list.mockResolvedValue({ items: [question], total: 41, page: 3, size: 20 });
    const view = render(<QuestionsListPage filters={filters} onFilter={vi.fn()} />);
    const row = await screen.findByTestId("qna-question-row");
    const detailHref = within(row)
      .getByRole("link", { name: question.title })
      .getAttribute("href")!;
    expect(new URL(detailHref, "https://local.invalid").searchParams.get("page")).toBe("3");
    view.unmount();
    const detailUrl = new URL(detailHref, "https://local.invalid");
    render(
      <QuestionDetailPage
        questionId={question.id}
        listSearch={Object.fromEntries(detailUrl.searchParams)}
      />,
    );
    await screen.findByTestId("qna-question-body");
    expect(screen.getByTestId("question-list-return")).toHaveAttribute(
      "href",
      "/questions" + detailUrl.search,
    );
    expect(screen.getByRole("link", { name: "모든 질문" })).toHaveAttribute("href", "/questions");
  });

  it("preserves the validated detail destination through login and defaults a direct visit", async () => {
    mocks.user = null;
    const search = {
      query: "진로",
      kind: "text",
      access: "public",
      scope: "all",
      sort: "popular",
      page: 3,
    };
    const view = render(<QuestionDetailPage questionId={question.id} listSearch={search} />);
    await screen.findByTestId("qna-question-body");
    const comments = screen.getByRole("region", { name: "질문 일반 댓글" });
    await within(comments).findByText("아직 댓글이 없어요.");
    const logins = screen.getAllByRole("link", { name: "로그인" });
    expect(logins).toHaveLength(2);
    expect(within(comments).getByRole("link", { name: "로그인" })).toBeInTheDocument();
    for (const link of logins) {
      const login = new URL(link.getAttribute("href")!, "https://local.invalid");
      const destination = new URL(login.searchParams.get("redirectTo")!, "https://local.invalid");
      expect(destination.pathname).toBe(`/questions/${question.id}`);
      expect(destination.searchParams.get("query")).toBe("진로");
      expect(destination.searchParams.get("kind")).toBe("text");
      expect(destination.searchParams.get("access")).toBe("public");
      expect(destination.searchParams.get("sort")).toBe("popular");
      expect(destination.searchParams.get("page")).toBe("3");
    }
    expect(logins[0].getAttribute("href")).toBe(logins[1].getAttribute("href"));
    view.rerender(<QuestionDetailPage questionId={question.id} />);
    expect(screen.getByTestId("question-list-return")).toHaveAttribute("href", "/questions");
    for (const link of screen.getAllByRole("link", { name: "로그인" })) {
      const login = new URL(link.getAttribute("href")!, "https://local.invalid");
      expect(login.searchParams.get("redirectTo")).toBe(`/questions/${question.id}`);
    }
  });

  it("clears only the search term, retains filters and restores input after back navigation", async () => {
    const filters = {
      query: "진로",
      kind: "text" as const,
      access: "public" as const,
      scope: "all" as const,
      sort: "popular" as const,
      page: 3,
    };
    mocks.list.mockResolvedValue({ items: [], total: 0, page: 3, size: 20 });
    const onFilter = vi.fn();
    const view = render(<QuestionsListPage filters={filters} onFilter={onFilter} />);
    fireEvent.change(screen.getByLabelText("질문 검색"), { target: { value: "입력 중" } });
    fireEvent.click(screen.getByRole("button", { name: "지우기" }));
    expect(onFilter).toHaveBeenLastCalledWith({ ...filters, query: "", page: 1 });
    expect(screen.getByLabelText("질문 검색")).toHaveValue("");
    expect(screen.getByLabelText("질문 검색")).toHaveFocus();
    view.rerender(
      <QuestionsListPage filters={{ ...filters, query: "", page: 1 }} onFilter={onFilter} />,
    );
    expect(screen.queryByRole("button", { name: "지우기" })).not.toBeInTheDocument();
    view.rerender(<QuestionsListPage filters={filters} onFilter={onFilter} />);
    await waitFor(() => expect(screen.getByLabelText("질문 검색")).toHaveValue("진로"));
  });
  it("distinguishes a defined access denial from an unknown transport failure", async () => {
    mocks.get.mockRejectedValue(new Error("질문이 없거나 열람 권한이 없습니다."));
    const view = render(<QuestionDetailPage questionId="question-a" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("열람 권한이 없습니다");
    expect(screen.queryByTestId("qna-question-body")).not.toBeInTheDocument();
    view.unmount();
    mocks.get.mockRejectedValue(new Error("raw database endpoint password invalid"));
    render(<QuestionDetailPage questionId="question-a" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("질문을 불러오지 못했어요");
    expect(screen.queryByText(/raw database/)).not.toBeInTheDocument();
  });
  it("requires login for writing and private lists without sending protected requests", async () => {
    mocks.user = null;
    render(<QuestionWritePage />);
    expect(screen.getByRole("link", { name: /로그인/ })).toHaveAttribute(
      "href",
      "/login?redirectTo=%2Fquestions%2Fwrite",
    );
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("requires disclosure confirmation and keeps failed input and unchanged retry ID", async () => {
    render(<QuestionWritePage />);
    fireEvent.change(screen.getByLabelText("제목"), { target: { value: "지킬 제목" } });
    fireEvent.change(screen.getByLabelText("질문 내용"), { target: { value: "지킬 본문" } });
    expect(screen.getByRole("button", { name: "질문 올리기" })).toBeDisabled();
    fireEvent.click(screen.getByLabelText("확인했어요"));
    fireEvent.submit(screen.getByLabelText("제목").closest("form")!);
    await screen.findByRole("alert");
    expect(screen.getByLabelText("질문 내용")).toHaveValue("지킬 본문");
    fireEvent.submit(screen.getByLabelText("제목").closest("form")!);
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(2));
    expect(mocks.save.mock.calls[0][0].data.requestId).toBe(
      mocks.save.mock.calls[1][0].data.requestId,
    );
    expect(mocks.save.mock.calls[0][0].data).not.toHaveProperty("price");
  });
  it("offers only explicit private recipient selection and resets publication consent", async () => {
    render(<QuestionWritePage />);
    fireEvent.click(screen.getByLabelText("확인했어요"));
    fireEvent.change(screen.getByLabelText("공개 범위"), { target: { value: "private" } });
    expect(screen.getByLabelText("확인했어요")).not.toBeChecked();
    await screen.findByRole("option", { name: "합성 상담사 · 타로" });
    expect(screen.getByLabelText("받는 상담사")).toHaveValue("");
    expect(screen.getByText(/나와 지정한 상담사만/)).toBeVisible();
  });
  it("retains edited question input after background failure, then masks it on account change", async () => {
    const view = render(<QuestionDetailPage questionId="question-a" />);
    await screen.findByRole("button", { name: "수정" });
    fireEvent.click(screen.getByRole("button", { name: "수정" }));
    fireEvent.change(screen.getByLabelText("질문 내용"), { target: { value: "미저장 질문 수정" } });
    mocks.get.mockRejectedValueOnce(new Error("read failed"));
    fireEvent(window, new Event("focus"));
    await screen.findByRole("alert");
    expect(screen.getByLabelText("질문 내용")).toHaveValue("미저장 질문 수정");
    mocks.user = { id: "owner-b" };
    mocks.get.mockResolvedValue({
      ...detail,
      question: { ...question, isOwner: false, canEdit: false },
    });
    view.rerender(<QuestionDetailPage questionId="question-a" />);
    expect(screen.queryByDisplayValue("미저장 질문 수정")).not.toBeInTheDocument();
    await screen.findByText(question.body);
  });
  it("preserves answer draft across refresh and leaves sending to server permission flags", async () => {
    mocks.get.mockResolvedValue({
      ...detail,
      question: { ...question, isOwner: false, canEdit: false },
      canAnswer: true,
    });
    render(<QuestionDetailPage questionId="question-a" />);
    await screen.findByLabelText("답변");
    fireEvent.change(screen.getByLabelText("답변"), { target: { value: "작성 중인 답변" } });
    mocks.get.mockRejectedValueOnce(new Error("read failed"));
    fireEvent(window, new Event("focus"));
    await screen.findByRole("alert");
    expect(screen.queryByLabelText("답변")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "다시 불러오기" }));
    await screen.findByLabelText("답변");
    expect(screen.getByLabelText("답변")).toHaveValue("작성 중인 답변");
    mocks.get.mockResolvedValue(detail);
    fireEvent(window, new Event("daon:community-changed"));
    await waitFor(() => expect(screen.queryByLabelText("답변")).not.toBeInTheDocument());
    expect(mocks.answer).not.toHaveBeenCalled();
  });
  it("renders actual zero/nonzero aggregate numbers without default fabricated respondents", () => {
    render(
      <ChoiceResults
        detail={{
          ...detail,
          question: { ...question, answerCount: 2 },
          choices: [
            { index: 0, label: "대화", count: 1 },
            { index: 1, label: "기다림", count: 1 },
          ],
        }}
      />,
    );
    expect(screen.getAllByText("50% · 1명")).toHaveLength(2);
    expect(screen.getByRole("progressbar", { name: "대화" })).toHaveAttribute("value", "1");
  });
  it("keeps filter updates URL-ready and unverified administrator out of protected data", async () => {
    const changed = vi.fn();
    const view = render(
      <QuestionsListPage
        filters={{ query: "", kind: "all", access: "all", scope: "all", sort: "recent", page: 1 }}
        onFilter={changed}
      />,
    );
    await screen.findByText("아직 올라온 질문이 없어요.");
    fireEvent.change(screen.getByLabelText("질문 유형"), { target: { value: "choice" } });
    expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "choice", page: 1 }));
    view.unmount();
    mocks.admin = true;
    mocks.verified = false;
    render(<QuestionAdminPage />);
    expect(screen.getByRole("alert")).toHaveTextContent("관리자 권한");
    expect(mocks.reports).not.toHaveBeenCalled();
  });
});
