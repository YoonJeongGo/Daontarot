import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CatalogExtensionManagement } from "@/lib/catalog-discovery";
import { catalogManagementNotices } from "@/lib/catalog-management-feedback";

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
    { question: "셋째 질문", answer: "셋째 답변" },
  ],
};
const values = () =>
  screen
    .getAllByTestId(/counselor-faq-question-/)
    .map((input) => (input as HTMLInputElement).value);
beforeEach(() => {
  vi.clearAllMocks();
  mocks.get.mockResolvedValue(initial);
  mocks.save.mockImplementation(async ({ data }) => ({
    ...initial,
    ...data,
    revision: data.revision + 1,
  }));
  mocks.publish.mockResolvedValue(initial);
});

describe("counselor FAQ local draft ordering", () => {
  it("treats PostgreSQL JSONB answer/question property order as the same saved draft while preserving array order", async () => {
    const serverFaqs = JSON.parse(
      '[{"answer":"둘째 답변","question":"둘째 질문"},{"answer":"첫 답변","question":"첫 질문"},{"answer":"셋째 답변","question":"셋째 질문"}]',
    );
    const saved = { ...initial, revision: 5, faqs: serverFaqs };
    mocks.save.mockResolvedValue(saved);
    mocks.get.mockResolvedValue(saved);
    render(<ExtensionEditor initial={initial} reload={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "질문 2 위로" }));
    expect(screen.getByTestId("counselor-faq-publish")).toBeDisabled();
    fireEvent.click(screen.getByTestId("counselor-faq-save"));
    await screen.findByText(/저장했어요. FAQ를 공개하려면/);
    expect(values()).toEqual(["둘째 질문", "첫 질문", "셋째 질문"]);
    expect(screen.getByTestId("counselor-faq-publication")).not.toHaveTextContent(
      "저장하지 않은 변경",
    );
    expect(screen.getByTestId("counselor-faq-publish")).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "질문 1 아래로" }));
    expect(screen.getByTestId("counselor-faq-publish")).toBeDisabled();
    expect(screen.getByTestId("counselor-faq-publication")).toHaveTextContent("저장하지 않은 변경");
  });
  it("moves complete rows by keyboard and keeps their input identity and logical focus", async () => {
    const user = userEvent.setup();
    render(<ExtensionEditor initial={initial} reload={vi.fn()} />);
    const secondQuestion = screen.getByTestId("counselor-faq-question-1");
    const secondAnswer = screen.getByTestId("counselor-faq-answer-1");
    fireEvent.change(secondAnswer, { target: { value: "저장 전 둘째 답변" } });
    const up = screen.getByRole("button", { name: "질문 2 위로" });
    up.focus();
    await user.keyboard("{Enter}");
    expect(values()).toEqual(["둘째 질문", "첫 질문", "셋째 질문"]);
    expect(screen.getByTestId("counselor-faq-question-0")).toBe(secondQuestion);
    expect(screen.getByTestId("counselor-faq-answer-0")).toBe(secondAnswer);
    expect(secondAnswer).toHaveValue("저장 전 둘째 답변");
    expect(secondQuestion).toHaveFocus();
    expect(screen.getByRole("button", { name: "질문 1 위로" })).toBeDisabled();
    const down = screen.getByRole("button", { name: "질문 1 아래로" });
    down.focus();
    await user.keyboard(" ");
    expect(values()).toEqual(["첫 질문", "둘째 질문", "셋째 질문"]);
    expect(screen.getByRole("button", { name: "질문 2 아래로" })).toBe(down);
    expect(down).toHaveFocus();
    expect(screen.getByRole("status")).toHaveTextContent("2번째로 옮겼어요");
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.publish).not.toHaveBeenCalled();
  });
  it("handles rapid repeated moves by row identity and disables endpoint movement", () => {
    render(<ExtensionEditor initial={initial} reload={vi.fn()} />);
    const last = screen.getByTestId("counselor-faq-question-2");
    const move = screen.getByRole("button", { name: "질문 3 위로" });
    fireEvent.click(move);
    fireEvent.click(move);
    expect(values()).toEqual(["셋째 질문", "첫 질문", "둘째 질문"]);
    expect(screen.getByTestId("counselor-faq-question-0")).toBe(last);
    expect(move).toBeDisabled();
    fireEvent.click(move);
    expect(values()).toEqual(["셋째 질문", "첫 질문", "둘째 질문"]);
    expect(screen.getByRole("button", { name: "질문 3 아래로" })).toBeDisabled();
  });
  it("retains order and edited answers after failed save and sends no local identities to the existing API", async () => {
    mocks.save.mockRejectedValueOnce(new Error(catalogManagementNotices.invalid));
    render(<ExtensionEditor initial={initial} reload={vi.fn()} />);
    fireEvent.change(screen.getByTestId("counselor-faq-answer-2"), {
      target: { value: "보존할 답변" },
    });
    fireEvent.click(screen.getByRole("button", { name: "질문 3 위로" }));
    expect(screen.getByTestId("counselor-faq-publish")).toBeDisabled();
    fireEvent.click(screen.getByTestId("counselor-faq-save"));
    await screen.findByRole("alert");
    expect(values()).toEqual(["첫 질문", "셋째 질문", "둘째 질문"]);
    expect(screen.getByTestId("counselor-faq-answer-1")).toHaveValue("보존할 답변");
    const ordered = [
      initial.faqs[0],
      { question: "셋째 질문", answer: "보존할 답변" },
      initial.faqs[1],
    ];
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith({
      data: {
        counselorId: initial.counselorId,
        revision: 4,
        area: "seoul",
        faqs: ordered,
      },
    });
    mocks.get.mockResolvedValue({ ...initial, revision: 5, faqs: ordered });
    fireEvent.click(screen.getByTestId("counselor-faq-save"));
    await screen.findByText(/저장했어요. FAQ를 공개하려면/);
    expect(values()).toEqual(["첫 질문", "셋째 질문", "둘째 질문"]);
    expect(screen.getByTestId("counselor-faq-publish")).toBeEnabled();
    expect(mocks.publish).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("counselor-faq-publish"));
    await waitFor(() =>
      expect(mocks.publish).toHaveBeenCalledWith({
        data: {
          counselorId: initial.counselorId,
          revision: 5,
          publicationRevision: 2,
          publish: true,
        },
      }),
    );
  });
  it("locks reordering and duplicate saves while the existing mutation is pending", async () => {
    let finish!: (value: CatalogExtensionManagement) => void;
    mocks.save.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    render(<ExtensionEditor initial={initial} reload={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "질문 2 위로" }));
    const form = screen.getByRole("form", { name: "상담사 FAQ 관리" });
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(mocks.save).toHaveBeenCalledTimes(1);
    const move = screen.getByRole("button", { name: "질문 2 아래로" });
    expect(move).toBeDisabled();
    fireEvent.click(move);
    expect(values()).toEqual(["둘째 질문", "첫 질문", "셋째 질문"]);
    const ordered = [initial.faqs[1], initial.faqs[0], initial.faqs[2]];
    mocks.get.mockResolvedValue({ ...initial, revision: 5, faqs: ordered });
    await act(async () => finish({ ...initial, revision: 5, faqs: ordered }));
    expect(screen.getByRole("button", { name: "질문 2 아래로" })).toBeEnabled();
    expect(values()).toEqual(["둘째 질문", "첫 질문", "셋째 질문"]);
  });
  it("keeps ordered drafts when reload is cancelled and removes the selected row without reusing another identity", () => {
    const reload = vi.fn();
    render(<ExtensionEditor initial={initial} reload={reload} />);
    const first = screen.getByTestId("counselor-faq-question-0");
    fireEvent.click(screen.getByRole("button", { name: "질문 1 아래로" }));
    fireEvent.click(screen.getByRole("button", { name: "최신 내용 불러오기" }));
    expect(screen.getByRole("alertdialog")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "입력 유지" }));
    expect(values()).toEqual(["둘째 질문", "첫 질문", "셋째 질문"]);
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "FAQ 1 삭제" }));
    expect(screen.getByTestId("counselor-faq-question-0")).toBe(first);
    fireEvent.click(screen.getByRole("button", { name: "FAQ 추가" }));
    expect(values()).toEqual(["첫 질문", "셋째 질문", ""]);
    expect(screen.getByTestId("counselor-faq-question-2")).not.toBe(first);
  });
  it("clears the old actor draft and ignores its late save after the account changes", async () => {
    let finish!: (value: CatalogExtensionManagement) => void;
    mocks.save.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const rendered = render(
      <CounselorExtensionManager counselorId={initial.counselorId} actorId={initial.actorId} />,
    );
    await screen.findByTestId("counselor-faq-question-0");
    fireEvent.change(screen.getByTestId("counselor-faq-answer-1"), {
      target: { value: "이전 계정 초안" },
    });
    fireEvent.click(screen.getByRole("button", { name: "질문 2 위로" }));
    fireEvent.click(screen.getByTestId("counselor-faq-save"));
    mocks.get.mockRejectedValue(new Error("not owner"));
    rendered.rerender(
      <CounselorExtensionManager
        counselorId={initial.counselorId}
        actorId="10000000-0000-4000-8000-000000000002"
      />,
    );
    await screen.findByRole("alert");
    await act(async () => finish({ ...initial, revision: 5 }));
    expect(screen.queryByDisplayValue("이전 계정 초안")).not.toBeInTheDocument();
    expect(screen.queryByTestId("counselor-faq-row")).not.toBeInTheDocument();
    expect(mocks.publish).not.toHaveBeenCalled();
  });
});
