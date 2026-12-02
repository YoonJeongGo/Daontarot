import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CatalogExtensionManagement } from "@/lib/catalog-discovery";
import { catalogManagementNotices as notices } from "@/lib/catalog-management-feedback";

const mocks = vi.hoisted(() => ({ get: vi.fn(), save: vi.fn(), publish: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/catalog-discovery.functions", () => ({
  getCatalogExtensionManagementFn: mocks.get,
  getCatalogExtensionsFn: vi.fn(),
  saveCatalogExtensionsFn: mocks.save,
  publishCatalogFaqsFn: mocks.publish,
}));
import { CounselorExtensionManager, ExtensionEditor } from "./counselor-extensions";

const initial: CatalogExtensionManagement = {
  actorId: "10000000-0000-4000-8000-000000000001",
  counselorId: "20000000-0000-4000-8000-000000000001",
  area: "seoul",
  revision: 4,
  publicationRevision: 2,
  published: true,
  faqs: [
    { question: "첫 질문", answer: "첫 답변" },
    { question: "둘째 질문", answer: "둘째 답변" },
  ],
};
const changed = {
  ...initial,
  revision: 5,
  faqs: [{ question: "첫 질문", answer: "작성한 답변" }, initial.faqs[1]],
};
const edit = (answer = "작성한 답변") =>
  fireEvent.change(screen.getByTestId("counselor-faq-answer-0"), { target: { value: answer } });
const save = () => fireEvent.click(screen.getByTestId("counselor-faq-save"));
const flush = async () => {
  await act(async () => {});
};
beforeEach(() => {
  vi.resetAllMocks();
  mocks.get.mockResolvedValue(initial);
  mocks.save.mockImplementation(async ({ data }) => ({
    ...initial,
    ...data,
    revision: data.revision + 1,
  }));
  mocks.publish.mockResolvedValue({ ...initial, publicationRevision: 3 });
});

describe("FAQ scoped draft and mutation outcome protection", () => {
  it("reports FAQ text, area and row ordering dirtiness without treating JSONB key order as changes", () => {
    const state = vi.fn();
    render(<ExtensionEditor initial={initial} reload={vi.fn()} onEditorStateChange={state} />);
    expect(state).toHaveBeenLastCalledWith({ dirty: false, pending: false });
    fireEvent.click(screen.getByRole("button", { name: "질문 2 위로" }));
    expect(state).toHaveBeenLastCalledWith({ dirty: true, pending: false });
    fireEvent.click(screen.getByRole("button", { name: "질문 1 아래로" }));
    expect(state).toHaveBeenLastCalledWith({ dirty: false, pending: false });
    fireEvent.change(screen.getByTestId("counselor-public-area"), { target: { value: "busan" } });
    expect(state).toHaveBeenLastCalledWith({ dirty: true, pending: false });
    fireEvent.change(screen.getByTestId("counselor-public-area"), { target: { value: "seoul" } });
    edit();
    expect(state).toHaveBeenLastCalledWith({ dirty: true, pending: false });
  });
  it("hides and locks the same actor draft during revalidation and restores it without an extra mutation", () => {
    const props = { initial, reload: vi.fn() };
    const view = render(<ExtensionEditor {...props} />);
    const form = screen.getByRole("form", { name: "상담사 FAQ 관리" });
    edit();
    view.rerender(<ExtensionEditor {...props} suspended />);
    expect(screen.getByDisplayValue("작성한 답변")).not.toBeVisible();
    expect(screen.getByTestId("counselor-faq-save")).toBeDisabled();
    fireEvent.submit(form);
    expect(mocks.save).not.toHaveBeenCalled();
    view.rerender(<ExtensionEditor {...props} />);
    expect(screen.getByDisplayValue("작성한 답변")).toBeVisible();
    expect(mocks.get).not.toHaveBeenCalled();
  });
  it("blocks FAQ save, publication, movement and reload while the profile editor is pending", () => {
    const state = vi.fn();
    render(
      <ExtensionEditor
        initial={initial}
        reload={vi.fn()}
        peerPending
        onEditorStateChange={state}
      />,
    );
    fireEvent.submit(screen.getByRole("form", { name: "상담사 FAQ 관리" }));
    fireEvent.click(screen.getByRole("button", { name: "최신 내용 불러오기" }));
    fireEvent.click(screen.getByRole("button", { name: "질문 2 위로" }));
    expect(screen.getByTestId("counselor-faq-question-0")).toHaveValue("첫 질문");
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.publish).not.toHaveBeenCalled();
    expect(mocks.get).not.toHaveBeenCalled();
    expect(state).toHaveBeenLastCalledWith({ dirty: false, pending: false });
  });
  it("keeps a successful authoritative save clean when its follow-up read fails", async () => {
    const state = vi.fn();
    mocks.get.mockRejectedValue(new Error("network unavailable"));
    mocks.save.mockResolvedValue(changed);
    render(<ExtensionEditor initial={initial} reload={vi.fn()} onEditorStateChange={state} />);
    edit("  작성한 답변  ");
    save();
    expect(state).toHaveBeenLastCalledWith({ dirty: true, pending: true });
    await screen.findByText(/변경 응답을 받았지만 재조회에 실패/);
    expect(screen.getByTestId("counselor-faq-answer-0")).toHaveValue("작성한 답변");
    expect(state).toHaveBeenLastCalledWith({ dirty: false, pending: false });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("counselor-faq-publish")).toBeEnabled();
  });
  it("checks an unknown write response against current normalized values and revision without resaving", async () => {
    mocks.save.mockRejectedValue(new Error("response connection lost"));
    mocks.get.mockResolvedValue(changed);
    const state = vi.fn();
    render(<ExtensionEditor initial={initial} reload={vi.fn()} onEditorStateChange={state} />);
    edit();
    save();
    await screen.findByText("현재 저장본에서 요청한 내용을 확인했어요.");
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(mocks.get).toHaveBeenCalledExactlyOnceWith({
      data: { counselorId: initial.counselorId },
    });
    expect(state).toHaveBeenLastCalledWith({ dirty: false, pending: false });
    expect(screen.queryByRole("button", { name: "저장 상태 확인" })).not.toBeInTheDocument();
  });
  it("preserves newer input during an unknown-result check and never automatically retries a failed read", async () => {
    mocks.save.mockRejectedValue(new Error("lost response"));
    mocks.get.mockRejectedValueOnce(new Error("read unavailable"));
    const state = vi.fn();
    render(<ExtensionEditor initial={initial} reload={vi.fn()} onEditorStateChange={state} />);
    edit();
    save();
    await screen.findByText(/저장 여부를 확인하지 못했어요/);
    expect(screen.getByTestId("counselor-faq-save")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "다시 시도" })).not.toBeInTheDocument();
    edit("추가로 작성한 답변");
    mocks.get.mockResolvedValue(changed);
    const check = screen.getByRole("button", { name: "저장 상태 확인" });
    check.focus();
    fireEvent.click(check);
    await screen.findByText(/새 입력은 아직 저장되지 않았어요/);
    expect(screen.getByTestId("counselor-faq-answer-0")).toHaveValue("추가로 작성한 답변");
    expect(state).toHaveBeenLastCalledWith({ dirty: true, pending: false });
    expect(screen.getByRole("button", { name: "최신 내용 불러오기" })).toHaveFocus();
    expect(mocks.save).toHaveBeenCalledTimes(1);
    save();
    expect(mocks.save).toHaveBeenLastCalledWith({
      data: expect.objectContaining({
        revision: 5,
        faqs: [{ question: "첫 질문", answer: "추가로 작성한 답변" }, initial.faqs[1]],
      }),
    });
    await flush();
  });
  it("allows only explicit CAS retry after reading the unchanged prior version, with no requestId contract", async () => {
    mocks.save.mockRejectedValueOnce(new Error("lost response"));
    render(<ExtensionEditor initial={initial} reload={vi.fn()} />);
    edit();
    save();
    await screen.findByText(/저장본은 아직 바뀌지 않았어요/);
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("counselor-faq-save")).toBeDisabled();
    mocks.get.mockResolvedValue(changed);
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    await screen.findByText(/저장했어요. FAQ를 공개하려면/);
    expect(mocks.save).toHaveBeenCalledTimes(2);
    expect(mocks.save.mock.calls[0][0]).toEqual(mocks.save.mock.calls[1][0]);
    expect(mocks.save.mock.calls[1][0].data).not.toHaveProperty("requestId");
    expect(mocks.save.mock.calls[1][0].data.revision).toBe(4);
  });
  it("does not adopt a conflicting version or overwrite the draft before explicit reload confirmation", async () => {
    mocks.save.mockRejectedValue(new Error(notices.conflict));
    const reload = vi.fn();
    render(<ExtensionEditor initial={initial} reload={reload} />);
    edit();
    save();
    await screen.findByText(notices.conflict);
    expect(mocks.get).not.toHaveBeenCalled();
    const latest = screen.getByRole("button", { name: "최신 내용 불러오기" });
    fireEvent.click(latest);
    expect(screen.getByRole("button", { name: "입력 유지" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "입력 유지" }));
    expect(latest).toHaveFocus();
    expect(screen.getByDisplayValue("작성한 답변")).toBeInTheDocument();
    expect(mocks.get).not.toHaveBeenCalled();
    mocks.get.mockResolvedValue({
      ...initial,
      revision: 8,
      faqs: [{ question: "다른 창 질문", answer: "최신 답변" }],
    });
    fireEvent.click(latest);
    fireEvent.click(screen.getByRole("button", { name: "입력 버리고 불러오기" }));
    await screen.findByDisplayValue("최신 답변");
    expect(latest).toHaveFocus();
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByTestId("counselor-faq-publication")).not.toHaveTextContent(
      "저장하지 않은 변경",
    );
  });
  it("does not erase the draft if confirmed reload itself fails", async () => {
    mocks.get.mockRejectedValue(new Error("read failed"));
    render(<ExtensionEditor initial={initial} reload={vi.fn()} />);
    edit();
    fireEvent.click(screen.getByRole("button", { name: "최신 내용 불러오기" }));
    fireEvent.click(screen.getByRole("button", { name: "입력 버리고 불러오기" }));
    await screen.findByText("최신 내용을 불러오지 못했어요. 입력은 유지돼요.");
    expect(screen.getByDisplayValue("작성한 답변")).toBeInTheDocument();
    expect(screen.getByRole("alertdialog")).toBeVisible();
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it.each([notices.authentication, notices.forbidden])(
    "purges private input and reports definitive access loss: %s",
    async (message) => {
      mocks.save.mockRejectedValue(new Error(message));
      const denied = vi.fn(),
        state = vi.fn();
      render(
        <ExtensionEditor
          initial={initial}
          reload={vi.fn()}
          onAccessDenied={denied}
          onEditorStateChange={state}
        />,
      );
      edit();
      save();
      await screen.findByText("FAQ 관리 권한을 확인해주세요.");
      expect(screen.queryByDisplayValue("작성한 답변")).not.toBeInTheDocument();
      expect(screen.queryByTestId("counselor-faq-row")).not.toBeInTheDocument();
      expect(denied).toHaveBeenCalledTimes(1);
      expect(state).toHaveBeenLastCalledWith({ dirty: false, pending: false });
      expect(mocks.get).not.toHaveBeenCalled();
    },
  );
  it("treats a confirmed access loss during outcome lookup as revocation, not a recoverable read error", async () => {
    mocks.save.mockRejectedValue(new Error("lost response"));
    mocks.get.mockRejectedValue(new Error(notices.forbidden));
    const denied = vi.fn();
    render(<ExtensionEditor initial={initial} reload={vi.fn()} onAccessDenied={denied} />);
    edit();
    save();
    await screen.findByText("FAQ 관리 권한을 확인해주세요.");
    expect(screen.queryByDisplayValue("작성한 답변")).not.toBeInTheDocument();
    expect(denied).toHaveBeenCalledTimes(1);
  });
  it("checks publication revision as well as draft values after a lost publish response", async () => {
    mocks.publish.mockRejectedValue(new Error("lost publication response"));
    mocks.get.mockResolvedValue({ ...initial, publicationRevision: 3 });
    render(<ExtensionEditor initial={initial} reload={vi.fn()} />);
    fireEvent.click(screen.getByTestId("counselor-faq-publish"));
    await screen.findByText("현재 저장본에서 요청한 내용을 확인했어요.");
    expect(mocks.publish).toHaveBeenCalledTimes(1);
    mocks.publish.mockResolvedValue({ ...initial, publicationRevision: 4, published: false });
    mocks.get.mockResolvedValue({ ...initial, publicationRevision: 4, published: false });
    fireEvent.click(screen.getByTestId("counselor-faq-unpublish"));
    expect(mocks.publish).toHaveBeenLastCalledWith({
      data: {
        counselorId: initial.counselorId,
        revision: 4,
        publicationRevision: 3,
        publish: false,
      },
    });
    await screen.findByText("FAQ를 미게시 상태로 바꿨습니다.");
  });
  it("keeps an unknown conflicting server value separate and does not offer a blind retry", async () => {
    mocks.save.mockRejectedValue(new Error("lost response"));
    mocks.get.mockResolvedValue({
      ...initial,
      revision: 6,
      faqs: [{ question: "별도 질문", answer: "다른 저장본" }],
    });
    render(<ExtensionEditor initial={initial} reload={vi.fn()} />);
    edit();
    save();
    await screen.findByText(/다른 변경이 있어요/);
    expect(screen.getByDisplayValue("작성한 답변")).toBeInTheDocument();
    expect(screen.queryByDisplayValue("다른 저장본")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "다시 시도" })).not.toBeInTheDocument();
    expect(screen.getByTestId("counselor-faq-save")).toBeDisabled();
  });
  it("ignores a late result when the actor changes and does not store drafts in browser storage", async () => {
    const storage = vi.spyOn(Storage.prototype, "setItem");
    let finish!: (value: CatalogExtensionManagement) => void;
    mocks.save.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const view = render(
      <CounselorExtensionManager actorId={initial.actorId} counselorId={initial.counselorId} />,
    );
    await screen.findByTestId("counselor-faq-answer-0");
    edit();
    save();
    const other = {
      ...initial,
      actorId: "10000000-0000-4000-8000-000000000002",
      faqs: [{ question: "현재 계정", answer: "현재 답변" }],
    };
    mocks.get.mockResolvedValue(other);
    view.rerender(
      <CounselorExtensionManager actorId={other.actorId} counselorId={other.counselorId} />,
    );
    await screen.findByDisplayValue("현재 답변");
    await act(async () => finish(changed));
    expect(screen.queryByDisplayValue("작성한 답변")).not.toBeInTheDocument();
    expect(screen.getByDisplayValue("현재 답변")).toBeInTheDocument();
    expect(screen.queryByText(/저장했어요/)).not.toBeInTheDocument();
    expect(storage).not.toHaveBeenCalled();
  });
  it("does not steal focus from another control when a pending save settles", async () => {
    let finish!: (value: CatalogExtensionManagement) => void;
    mocks.save.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    mocks.get.mockResolvedValue(changed);
    render(
      <>
        <button type="button">다른 입력</button>
        <ExtensionEditor initial={initial} reload={vi.fn()} />
      </>,
    );
    edit();
    save();
    const other = screen.getByRole("button", { name: "다른 입력" });
    other.focus();
    await act(async () => finish(changed));
    expect(other).toHaveFocus();
  });
});
