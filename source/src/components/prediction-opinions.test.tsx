import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "jest-axe";
import type { PredictionOpinions as OpinionData } from "@/lib/prediction-opinions";
const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  publicGet: vi.fn(),
  save: vi.fn(),
  admin: vi.fn(),
  moderate: vi.fn(),
  audit: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    search,
    children,
  }: {
    to: string;
    search?: { redirectTo?: string };
    children: ReactNode;
  }) => (
    <a href={to + (search ? `?redirectTo=${encodeURIComponent(search.redirectTo ?? "")}` : "")}>
      {children}
    </a>
  ),
}));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => <header /> }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => <footer /> }));
vi.mock("@/lib/prediction-opinions.functions", () => ({
  opinionGetFn: mocks.get,
  opinionPublicGetFn: mocks.publicGet,
  opinionSaveFn: mocks.save,
  opinionAdminListFn: mocks.admin,
  opinionModerateFn: mocks.moderate,
  opinionAuditFn: mocks.audit,
}));
import { PredictionOpinions, PredictionOpinionModeration } from "./prediction-opinions";
const id = "10000000-0000-4000-8000-000000000001";
const data: OpinionData = {
  postId: id,
  optionsVersion: "trial-20261030-v1",
  opensAt: "2026-10-29T15:00:00Z",
  closesAt: "2026-11-28T15:00:00Z",
  serverNow: "2026-10-30T12:00:00Z",
  phase: "open",
  canWrite: true,
  canCancel: false,
  total: 0,
  counts: { matched: 0, partly: 0, different: 0, unclear: 0 },
  authorChoice: null,
  own: null,
};
beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  mocks.get.mockResolvedValue(data);
  mocks.publicGet.mockResolvedValue({ ...data, canWrite: false });
  mocks.save.mockResolvedValue({ id, revision: 1, cancelled: false });
  mocks.admin.mockResolvedValue({ items: [], total: 0, page: 1, size: 20 });
  mocks.audit.mockResolvedValue({ items: [] });
});
describe("prediction opinion actual actions", () => {
  it("hides an already open cancel portal and preserves selection while the parent verifies access", async () => {
    mocks.get.mockResolvedValue({
      ...data,
      canCancel: true,
      own: {
        id,
        choice: "different",
        revision: 1,
        cancelled: false,
        hidden: false,
        authorSelf: false,
        updatedAt: data.serverNow,
      },
    });
    const view = render(<PredictionOpinions owner="customer" postId={id} />);
    const radio = await screen.findByRole("radio", { name: "다르게 봐요" });
    fireEvent.click(screen.getByRole("button", { name: "의견 취소" }));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    view.rerender(<PredictionOpinions owner="customer" postId={id} suspended />);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(radio).toBeChecked();
    expect(radio).toBeDisabled();
    expect(screen.getByRole("button", { name: "의견 수정" })).toBeDisabled();
    fireEvent.submit(radio.closest("form")!);
    expect(mocks.save).not.toHaveBeenCalled();
    view.rerender(<PredictionOpinions owner="customer" postId={id} suspended={false} />);
    expect(radio).toBeChecked();
    expect(radio).not.toBeDisabled();
  });
  it("shows true zero and subjective counts separately from the author, and keeps login tied to the post", async () => {
    const view = render(<PredictionOpinions owner={null} postId={id} />);
    await screen.findByText("아직 이용자 의견이 없어요.");
    expect(screen.getByText("이용자 0명")).toBeInTheDocument();
    expect(screen.getByText("글쓴이 의견: 없음")).toBeInTheDocument();
    expect(screen.getByText(/사실 확인이나 적중률/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "로그인하고 의견 남기기" })).toHaveAttribute(
      "href",
      `/login?redirectTo=${encodeURIComponent(`/predictions?postId=${id}`)}`,
    );
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    expect((await axe(view.container)).violations).toEqual([]);
  });
  it("keeps the detail's selected list page, period and sort on guest login", async () => {
    const destination = `/predictions?period=future&sort=target&listPage=2&postId=${id}`;
    render(<PredictionOpinions owner={null} postId={id} loginReturn={destination} />);
    expect(await screen.findByRole("link", { name: "로그인하고 의견 남기기" })).toHaveAttribute(
      "href",
      `/login?redirectTo=${encodeURIComponent(destination)}`,
    );
  });
  it("submits a selected opinion, preserves it after failure and retries the same request", async () => {
    render(<PredictionOpinions owner="customer" postId={id} />);
    fireEvent.click(await screen.findByRole("radio", { name: "다르게 봐요" }));
    mocks.save.mockRejectedValueOnce(new Error("저장하지 못했어요."));
    fireEvent.click(screen.getByRole("button", { name: "의견 저장" }));
    await screen.findByRole("alert");
    expect(screen.getByRole("radio", { name: "다르게 봐요" })).toBeChecked();
    const first = mocks.save.mock.calls[0][0].data;
    mocks.get.mockResolvedValue({
      ...data,
      canCancel: true,
      total: 1,
      counts: { ...data.counts, different: 1 },
      own: {
        id,
        choice: "different",
        revision: 1,
        cancelled: false,
        hidden: false,
        authorSelf: false,
        updatedAt: data.serverNow,
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "의견 저장" }));
    await screen.findByText("내 의견: 다르게 봐요");
    expect(mocks.save.mock.calls[1][0].data).toEqual(first);
    expect(first).toMatchObject({
      postId: id,
      choice: "different",
      cancel: false,
      revision: 0,
      optionsVersion: data.optionsVersion,
    });
    fireEvent.click(screen.getByRole("button", { name: "의견 취소" }));
    expect(mocks.save).toHaveBeenCalledTimes(2);
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "취소하기" }),
    );
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(3));
    expect(mocks.save.mock.calls[2][0].data).toMatchObject({
      choice: null,
      cancel: true,
      revision: 1,
    });
  });
  it("keeps a local choice when another revision arrives and requires an explicit reload before overwriting", async () => {
    render(<PredictionOpinions owner="customer" postId={id} />);
    fireEvent.click(await screen.findByRole("radio", { name: "다르게 봐요" }));
    mocks.get.mockResolvedValue({
      ...data,
      own: {
        id,
        choice: "matched",
        revision: 1,
        cancelled: false,
        hidden: false,
        authorSelf: false,
        updatedAt: data.serverNow,
      },
    });
    fireEvent(window, new Event("focus"));
    await screen.findByText("다른 변경이 있어요. 최신 의견을 확인해 주세요.");
    expect(screen.getByRole("radio", { name: "다르게 봐요" })).toBeChecked();
    expect(screen.getByRole("button", { name: "의견 수정" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "최신 의견 불러오기" }));
    expect(screen.getByRole("radio", { name: "맞았다고 봐요" })).toBeChecked();
  });
  it("disables before opening and after closing, retains a hidden owner's state and permits only allowed cancellation", async () => {
    mocks.get.mockResolvedValue({ ...data, phase: "pending", canWrite: false });
    const view = render(<PredictionOpinions owner="customer" postId={id} />);
    await screen.findByText("대상 날짜가 끝나면 의견을 남길 수 있어요.");
    expect(screen.getByRole("button", { name: "의견 저장" })).toBeDisabled();
    mocks.get.mockResolvedValue({ ...data, phase: "closed", canWrite: false });
    fireEvent(window, new Event("focus"));
    await screen.findByText("의견 기간이 끝났어요.");
    expect(screen.getByRole("radio", { name: "맞았다고 봐요" })).toBeDisabled();
    view.unmount();
    mocks.get.mockResolvedValue({
      ...data,
      canWrite: false,
      canCancel: true,
      own: {
        id,
        choice: "different",
        revision: 2,
        hidden: true,
        cancelled: false,
        authorSelf: false,
        updatedAt: data.serverNow,
      },
    });
    render(<PredictionOpinions owner="customer" postId={id} />);
    await screen.findByText("내 의견: 다르게 봐요 · 숨김");
    expect(screen.getByRole("button", { name: "의견 수정" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "의견 취소" })).toBeEnabled();
  });
  it("discards the prior account's late private response", async () => {
    let finish!: (value: OpinionData) => void;
    mocks.get.mockImplementationOnce(
      () =>
        new Promise<OpinionData>((resolve) => {
          finish = resolve;
        }),
    );
    const view = render(<PredictionOpinions owner="first" postId={id} />);
    await waitFor(() => expect(mocks.get).toHaveBeenCalledOnce());
    view.rerender(<PredictionOpinions owner="second" postId={id} />);
    await screen.findByText("이용자 0명");
    await act(async () =>
      finish({
        ...data,
        own: {
          id,
          choice: "different",
          revision: 1,
          hidden: false,
          cancelled: false,
          authorSelf: false,
          updatedAt: data.serverNow,
        },
      }),
    );
    expect(screen.queryByText("내 의견: 다르게 봐요")).not.toBeInTheDocument();
  });
  it("provides moderation confirmation and audit, without a choice editor", async () => {
    const row = {
      id,
      postId: id,
      postTitle: "합성 전망",
      choice: "different",
      authorSelf: false,
      hidden: false,
      cancelled: false,
      revision: 1,
      updatedAt: data.serverNow,
      postVisible: true,
      lastReason: null,
    };
    mocks.admin.mockResolvedValue({ items: [row], total: 1, page: 1, size: 20 });
    mocks.moderate.mockResolvedValue({ id, hidden: true, revision: 2 });
    mocks.audit.mockResolvedValue({
      items: [
        {
          action: "create",
          previousChoice: null,
          nextChoice: "different",
          reason: null,
          createdAt: data.serverNow,
        },
      ],
    });
    render(<PredictionOpinionModeration owner="admin" />);
    await screen.findByText("합성 전망");
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("의견 처리 사유"), {
      target: { value: "합성 숨김 사유입니다" },
    });
    fireEvent.click(screen.getByRole("button", { name: "의견 숨기기" }));
    expect(mocks.moderate).not.toHaveBeenCalled();
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "의견 숨기기" }),
    );
    await waitFor(() => expect(mocks.moderate).toHaveBeenCalledOnce());
    expect(mocks.moderate.mock.calls[0][0].data).toMatchObject({
      id,
      hidden: true,
      reason: "합성 숨김 사유입니다",
      revision: 1,
    });
    expect(mocks.moderate.mock.calls[0][0].data).not.toHaveProperty("choice");
    fireEvent.click(screen.getByRole("button", { name: "처리 이력" }));
    await screen.findByText(/등록 · 다르게 봐요/);
  });
});
