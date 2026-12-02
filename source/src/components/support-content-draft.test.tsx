import type { ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupportDocumentDetail } from "@/lib/support-types";

const mocks = vi.hoisted(() => ({
  userId: "admin-a" as string | null,
  loading: false,
  isAdmin: true,
  blocker: vi.fn(),
  listAdminSupportDocumentsFn: vi.fn(),
  getAdminSupportDocumentFn: vi.fn(),
  getSupportSettingsFn: vi.fn(),
  saveSupportSettingsFn: vi.fn(),
  saveSupportDocumentFn: vi.fn(),
  publishSupportDocumentFn: vi.fn(),
  setSupportDocumentAudienceFn: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  useBlocker: (options: unknown) => mocks.blocker(options),
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));
vi.mock("@/hooks/use-admin-access", () => ({
  useAdminAccess: () => ({
    loading: mocks.loading,
    isAdmin: !mocks.loading && mocks.isAdmin && !!mocks.userId,
    userId: mocks.userId,
  }),
}));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/lib/support.functions", () => mocks);
import { AdminSupportContent } from "./support-content";

const firstId = "11111111-1111-4111-8111-111111111111";
const secondId = "22222222-2222-4222-8222-222222222222";
const first: SupportDocumentDetail = {
  document: {
    id: firstId,
    kind: "faq",
    category: "일반",
    title: "첫 안내",
    body: "첫 저장 본문",
    version: "1",
    revision: 1,
    publicationRevision: 1,
    publishedRevision: 1,
    publishedAt: "2026-11-02T00:00:00Z",
    recordedAt: "2026-11-02T00:00:00Z",
    hasUnpublishedChanges: false,
    audience: "public",
    purpose: "general",
    action: "none",
    sortOrder: 0,
  },
  history: [],
};
const second: SupportDocumentDetail = {
  ...first,
  document: { ...first.document, id: secondId, title: "두 번째 안내", body: "두 번째 저장 본문" },
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
async function openFirst() {
  const view = render(<AdminSupportContent />);
  fireEvent.click(await screen.findByRole("button", { name: "첫 안내" }));
  await waitFor(() => expect(screen.getByTestId("support-content-title")).toHaveValue("첫 안내"));
  return view;
}
function lastBlocker() {
  return mocks.blocker.mock.lastCall?.[0] as {
    enableBeforeUnload: () => boolean;
    shouldBlockFn: () => boolean;
  };
}
beforeEach(() => {
  vi.restoreAllMocks();
  for (const mock of Object.values(mocks)) if (vi.isMockFunction(mock)) mock.mockReset();
  mocks.userId = "admin-a";
  mocks.loading = false;
  mocks.isAdmin = true;
  sessionStorage.clear();
  mocks.listAdminSupportDocumentsFn.mockResolvedValue({
    items: [first.document, second.document],
    total: 2,
    page: 1,
    size: 20,
  });
  mocks.getAdminSupportDocumentFn.mockImplementation(async ({ data }) =>
    data.documentId === firstId ? first : second,
  );
  mocks.getSupportSettingsFn.mockResolvedValue({
    hours: null,
    introduction: null,
    timezone: "Asia/Seoul",
    revision: 0,
  });
  vi.spyOn(window, "confirm").mockReturnValue(false);
});

describe("support document draft transitions", () => {
  it("inserts and previews one audio destination in the notice draft without publishing", async () => {
    render(<AdminSupportContent />);
    await screen.findByRole("button", { name: "첫 안내" });
    expect(screen.queryByRole("button", { name: "다시듣기 링크 넣기" })).toBeNull();
    fireEvent.change(screen.getByTestId("support-content-kind"), { target: { value: "notice" } });
    fireEvent.change(screen.getByTestId("support-content-body"), {
      target: { value: "안내 본문" },
    });
    const insert = screen.getByRole("button", { name: "다시듣기 링크 넣기" });
    fireEvent.click(insert);
    expect(insert).toBeDisabled();
    expect(screen.getByTestId("support-content-body")).toHaveValue("안내 본문\n/audio-notes");
    expect(screen.getByTestId("support-content-preview").querySelector("a")).toHaveAttribute(
      "href",
      "/audio-notes",
    );
    expect(mocks.saveSupportDocumentFn).not.toHaveBeenCalled();
    expect(mocks.publishSupportDocumentFn).not.toHaveBeenCalled();
  });
  it("retains a dirty draft when changing document kind is cancelled", async () => {
    render(<AdminSupportContent />);
    await screen.findByRole("button", { name: "첫 안내" });
    fireEvent.change(screen.getByTestId("support-content-title"), {
      target: { value: "보존할 새 제목" },
    });
    fireEvent.change(screen.getByTestId("support-content-body"), {
      target: { value: "보존할 새 본문" },
    });
    fireEvent.change(screen.getByTestId("support-content-kind"), { target: { value: "notice" } });
    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("support-content-kind")).toHaveValue("faq");
    expect(screen.getByTestId("support-content-title")).toHaveValue("보존할 새 제목");
    expect(screen.getByTestId("support-content-body")).toHaveValue("보존할 새 본문");
    expect(mocks.saveSupportDocumentFn).not.toHaveBeenCalled();
  });
  it("retains a dirty existing document when a different document or new draft is chosen", async () => {
    render(<AdminSupportContent />);
    fireEvent.click(await screen.findByRole("button", { name: "첫 안내" }));
    await waitFor(() => expect(screen.getByTestId("support-content-title")).toHaveValue("첫 안내"));
    fireEvent.change(screen.getByTestId("support-content-body"), {
      target: { value: "아직 저장하지 않은 본문" },
    });
    fireEvent.click(screen.getByRole("button", { name: "두 번째 안내" }));
    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("support-content-body")).toHaveValue("아직 저장하지 않은 본문");
    fireEvent.click(screen.getByTestId("support-content-new"));
    expect(window.confirm).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("support-content-body")).toHaveValue("아직 저장하지 않은 본문");
    expect(mocks.getAdminSupportDocumentFn).toHaveBeenCalledTimes(1);
  });
  it("allows clean transitions and changes only the requested destination after explicit discard", async () => {
    render(<AdminSupportContent />);
    fireEvent.click(await screen.findByRole("button", { name: "첫 안내" }));
    await waitFor(() => expect(screen.getByTestId("support-content-title")).toHaveValue("첫 안내"));
    expect(window.confirm).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId("support-content-body"), {
      target: { value: "버릴 초안" },
    });
    vi.mocked(window.confirm).mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "두 번째 안내" }));
    await waitFor(() =>
      expect(screen.getByTestId("support-content-body")).toHaveValue("두 번째 저장 본문"),
    );
    expect(window.confirm).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("support-content-new"));
    expect(screen.getByTestId("support-content-title")).toHaveValue("");
    expect(window.confirm).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByTestId("support-content-title"), {
      target: { value: "공지 초안" },
    });
    fireEvent.change(screen.getByTestId("support-content-kind"), { target: { value: "notice" } });
    expect(screen.getByTestId("support-content-kind")).toHaveValue("notice");
    expect(screen.getByTestId("support-content-title")).toHaveValue("");
    expect(window.confirm).toHaveBeenCalledTimes(2);
  });
  it.each([
    "응답을 확인하지 못했습니다.",
    "다른 곳에서 수정되었습니다. 최신 저장본을 확인해 주세요.",
  ])("retains input and retry identity after a failed save: %s", async (message) => {
    const pending = deferred<{ documentId: string }>();
    mocks.saveSupportDocumentFn
      .mockReturnValueOnce(pending.promise)
      .mockRejectedValue(new Error(message));
    await openFirst();
    fireEvent.change(screen.getByTestId("support-content-body"), {
      target: { value: "실패해도 남아야 하는 본문" },
    });
    fireEvent.click(screen.getByTestId("support-content-save"));
    await waitFor(() => expect(mocks.saveSupportDocumentFn).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("support-content-kind")).toBeDisabled();
    expect(screen.getByTestId("support-content-new")).toBeDisabled();
    expect(screen.getByRole("button", { name: "두 번째 안내" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "두 번째 안내" }));
    expect(mocks.getAdminSupportDocumentFn).toHaveBeenCalledTimes(1);
    await act(async () => pending.reject(new Error(message)));
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.getByTestId("support-content-body")).toHaveValue("실패해도 남아야 하는 본문");
    expect(screen.getByTestId("support-content-new")).toBeEnabled();
    expect(lastBlocker().enableBeforeUnload()).toBe(true);
    fireEvent.click(screen.getByTestId("support-content-new"));
    expect(window.confirm).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("support-content-save"));
    await waitFor(() => expect(mocks.saveSupportDocumentFn).toHaveBeenCalledTimes(2));
    expect(mocks.saveSupportDocumentFn.mock.calls[0][0].data.requestId).toBe(
      mocks.saveSupportDocumentFn.mock.calls[1][0].data.requestId,
    );
    expect(mocks.saveSupportDocumentFn.mock.calls[0][0].data.expectedRevision).toBe(1);
  });
  it("clears only a successful saved snapshot and protects later edits", async () => {
    await openFirst();
    const saved = {
      ...first,
      document: {
        ...first.document,
        body: "저장한 본문",
        revision: 2,
        hasUnpublishedChanges: true,
      },
    };
    mocks.getAdminSupportDocumentFn.mockResolvedValue(saved);
    mocks.saveSupportDocumentFn.mockResolvedValue({ documentId: firstId });
    fireEvent.change(screen.getByTestId("support-content-body"), {
      target: { value: "  저장한 본문  " },
    });
    fireEvent.click(screen.getByTestId("support-content-save"));
    await waitFor(() =>
      expect(screen.getByTestId("support-content-body")).toHaveValue("저장한 본문"),
    );
    await waitFor(() => expect(screen.getByTestId("support-content-save")).toBeDisabled());
    expect(lastBlocker().enableBeforeUnload()).toBe(false);
    expect(lastBlocker().shouldBlockFn()).toBe(false);
    expect(window.confirm).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId("support-content-body"), {
      target: { value: "저장 뒤 새 수정" },
    });
    expect(lastBlocker().enableBeforeUnload()).toBe(true);
    expect(lastBlocker().shouldBlockFn()).toBe(true);
    expect(screen.getByTestId("support-content-body")).toHaveValue("저장 뒤 새 수정");
    expect(screen.getByTestId("support-content-unpublish")).toBeDisabled();
  });
  it("protects audience reason and confirmation, and blocks parent replacement during its request", async () => {
    const pending = deferred<{ documentId: string }>();
    mocks.setSupportDocumentAudienceFn.mockReturnValue(pending.promise);
    await openFirst();
    fireEvent.change(screen.getByLabelText("변경 사유"), {
      target: { value: "검토한 열람 범위 사유" },
    });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByTestId("support-content-new"));
    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("변경 사유")).toHaveValue("검토한 열람 범위 사유");
    expect(screen.getByRole("checkbox")).toBeChecked();
    expect(screen.getByTestId("support-content-body")).toBeDisabled();
    expect(screen.getByTestId("support-content-unpublish")).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "열람 대상 변경" }));
    await waitFor(() => expect(mocks.setSupportDocumentAudienceFn).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("support-content-kind")).toBeDisabled();
    expect(screen.getByTestId("support-content-new")).toBeDisabled();
    await act(async () =>
      pending.reject(new Error("열람 범위가 변경되었습니다. 다시 확인해 주세요.")),
    );
    expect(
      await screen.findByText("열람 범위가 변경되었습니다. 다시 확인해 주세요."),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("변경 사유")).toHaveValue("검토한 열람 범위 사유");
    expect(screen.getByTestId("support-content-new")).toBeEnabled();
  });
  it("makes publication pending safe without adding a discard prompt to a clean document", async () => {
    const pending = deferred<{ documentId: string }>();
    mocks.publishSupportDocumentFn.mockReturnValue(pending.promise);
    await openFirst();
    fireEvent.click(screen.getByTestId("support-content-unpublish"));
    await waitFor(() => expect(mocks.publishSupportDocumentFn).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("support-content-new")).toBeDisabled();
    expect(screen.getByTestId("support-content-kind")).toBeDisabled();
    expect(screen.getByRole("button", { name: "두 번째 안내" })).toBeDisabled();
    expect(window.confirm).not.toHaveBeenCalled();
    await act(async () => pending.reject(new Error("게시 상태를 확인하지 못했습니다.")));
    expect(screen.getByTestId("support-content-body")).toHaveValue("첫 저장 본문");
    expect(screen.getByTestId("support-content-new")).toBeEnabled();
  });
  it("clears the audience draft after a successful audience save and retains document content", async () => {
    await openFirst();
    const changed = {
      ...first,
      document: { ...first.document, audience: "counselor" as const, publicationRevision: 2 },
    };
    const refreshed = deferred<SupportDocumentDetail>();
    mocks.getAdminSupportDocumentFn.mockReturnValueOnce(refreshed.promise);
    mocks.setSupportDocumentAudienceFn.mockResolvedValue({ documentId: firstId });
    fireEvent.change(screen.getByLabelText("변경 사유"), { target: { value: "검토 완료" } });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "열람 대상 변경" }));
    await waitFor(() => {
      expect(mocks.setSupportDocumentAudienceFn).toHaveBeenCalledTimes(1);
      expect(mocks.getAdminSupportDocumentFn).toHaveBeenCalledTimes(2);
      expect(screen.queryByTestId("support-content-body")).not.toBeInTheDocument();
    });
    expect(screen.queryByLabelText("변경 사유")).not.toBeInTheDocument();
    expect(screen.getAllByText("불러오는 중입니다.").length).toBeGreaterThan(0);
    await act(async () => refreshed.resolve(changed));
    await waitFor(() => {
      expect(screen.getByText("현재: 상담사 업무")).toBeInTheDocument();
      expect(screen.getByTestId("support-content-body")).toHaveValue("첫 저장 본문");
      expect(screen.getByTestId("support-content-body")).toBeEnabled();
    });
    await waitFor(() => expect(screen.getByLabelText("변경 사유")).toHaveValue(""));
    expect(await screen.findByRole("checkbox")).not.toBeChecked();
    expect(screen.getByTestId("support-content-body")).toHaveValue("첫 저장 본문");
    expect(screen.getByTestId("support-content-body")).toBeEnabled();
    expect(lastBlocker().enableBeforeUnload()).toBe(false);
    fireEvent.click(screen.getByTestId("support-content-new"));
    expect(screen.getByTestId("support-content-body")).toHaveValue("");
    expect(window.confirm).not.toHaveBeenCalled();
  });
  it("masks a former administrator draft on auth change and ignores their late save", async () => {
    const pending = deferred<{ documentId: string }>();
    mocks.saveSupportDocumentFn.mockReturnValue(pending.promise);
    const view = await openFirst();
    fireEvent.change(screen.getByTestId("support-content-body"), {
      target: { value: "이전 계정의 비공개 입력" },
    });
    fireEvent.click(screen.getByTestId("support-content-save"));
    await waitFor(() => expect(mocks.saveSupportDocumentFn).toHaveBeenCalledTimes(1));
    mocks.userId = null;
    view.rerender(<AdminSupportContent />);
    expect(screen.queryByTestId("support-content-body")).not.toBeInTheDocument();
    expect(window.confirm).not.toHaveBeenCalled();
    mocks.userId = "admin-b";
    view.rerender(<AdminSupportContent />);
    await screen.findByRole("button", { name: "첫 안내" });
    expect(screen.getByTestId("support-content-body")).toHaveValue("");
    const reads = mocks.getAdminSupportDocumentFn.mock.calls.length;
    await act(async () => pending.resolve({ documentId: firstId }));
    expect(screen.getByTestId("support-content-body")).toHaveValue("");
    expect(mocks.getAdminSupportDocumentFn).toHaveBeenCalledTimes(reads);
    expect(screen.queryByText("저장했습니다.")).not.toBeInTheDocument();
    expect(window.confirm).not.toHaveBeenCalled();
  });
  it("retains a same-actor draft while rechecking access but hides and disables it until verified", async () => {
    const view = await openFirst();
    fireEvent.change(screen.getByTestId("support-content-body"), {
      target: { value: "권한 재확인 중 보존할 입력" },
    });
    mocks.loading = true;
    view.rerender(<AdminSupportContent />);
    expect(screen.getByText("권한 확인 중입니다.")).toBeVisible();
    expect(screen.getByTestId("support-content-body")).not.toBeVisible();
    expect(screen.getByTestId("support-content-body")).toBeDisabled();
    expect(screen.getByTestId("support-content-save")).toBeDisabled();
    expect(window.confirm).not.toHaveBeenCalled();
    mocks.loading = false;
    view.rerender(<AdminSupportContent />);
    expect(screen.getByTestId("support-content-body")).toBeVisible();
    expect(screen.getByTestId("support-content-body")).toHaveValue("권한 재확인 중 보존할 입력");
    fireEvent.click(screen.getByTestId("support-content-new"));
    expect(window.confirm).toHaveBeenCalledTimes(1);
    mocks.loading = true;
    view.rerender(<AdminSupportContent />);
    mocks.loading = false;
    mocks.isAdmin = false;
    view.rerender(<AdminSupportContent />);
    expect(screen.queryByTestId("support-content-body")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("관리자만");
    expect(window.confirm).toHaveBeenCalledTimes(1);
  });
  it("never retains a verified actor's draft for an unverified different actor", async () => {
    const view = await openFirst();
    fireEvent.change(screen.getByLabelText("변경 사유"), {
      target: { value: "이전 담당자의 열람 변경 입력" },
    });
    fireEvent.click(screen.getByRole("checkbox"));
    mocks.loading = true;
    view.rerender(<AdminSupportContent />);
    expect(screen.getByLabelText("변경 사유")).not.toBeVisible();
    mocks.userId = "admin-b";
    view.rerender(<AdminSupportContent />);
    expect(screen.queryByLabelText("변경 사유")).not.toBeInTheDocument();
    mocks.loading = false;
    view.rerender(<AdminSupportContent />);
    expect(screen.getByTestId("support-content-body")).toHaveValue("");
    expect(window.confirm).not.toHaveBeenCalled();
    expect(mocks.setSupportDocumentAudienceFn).not.toHaveBeenCalled();
  });
});
