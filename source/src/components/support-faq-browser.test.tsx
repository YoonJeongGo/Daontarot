import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import type { ReactNode } from "react";
import type { SupportDocumentDetail } from "@/lib/support-types";
import { parseSupportDocumentSearch } from "@/lib/support-document-navigation";
const mocks = vi.hoisted(() => ({
  user: null as { id: string } | null,
  loading: false,
  listSupportDocumentsFn: vi.fn(),
  listCounselorScreeningFn: vi.fn(),
  listCounselorSupportDocumentsFn: vi.fn(),
  setSupportDocumentAudienceFn: vi.fn(),
  saveSupportDocumentFn: vi.fn(),
  publishSupportDocumentFn: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  useBlocker: vi.fn(),
  Link: ({
    to,
    search,
    children,
    ...props
  }: {
    to: string;
    search?: Record<string, unknown>;
    children: ReactNode;
  }) => (
    <a
      {...props}
      href={
        to +
        (search
          ? "?" +
            new URLSearchParams(Object.entries(search).map(([key, value]) => [key, String(value)]))
          : "")
      }
    >
      {children}
    </a>
  ),
}));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: mocks.user, loading: mocks.loading }) }));
vi.mock("@/hooks/use-admin-access", () => ({
  useAdminAccess: () => ({ isAdmin: true, loading: false, userId: mocks.user?.id }),
}));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/lib/support.functions", () => mocks);
import { CounselorGuidePage, SupportFaqBrowser } from "./support-faq-browser";
import { SupportDocumentEditor } from "./support-content";
import { SupportAudienceEditor } from "./support-audience-editor";
const id = "12345678-1234-4000-8000-123456789abc";
const detail: SupportDocumentDetail = {
  document: {
    id,
    kind: "faq",
    category: "합성 안내",
    title: "합성 질문",
    body: "합성 답변",
    version: "1",
    revision: 3,
    publicationRevision: 4,
    publishedRevision: 2,
    publishedAt: "2026-10-31T00:00:00Z",
    recordedAt: "2026-10-31T00:00:00Z",
    hasUnpublishedChanges: true,
    audience: "public",
    purpose: "booking",
    action: "booking",
    sortOrder: 2,
  },
  history: [],
};
const page = { items: [detail.document], page: 2, size: 20, total: 41 };
beforeEach(() => {
  mocks.user = null;
  mocks.loading = false;
  Object.values(mocks).forEach((value) => {
    if (vi.isMockFunction(value)) value.mockReset();
  });
  mocks.listSupportDocumentsFn.mockResolvedValue(page);
  mocks.listCounselorSupportDocumentsFn.mockResolvedValue({
    ...page,
    items: [{ ...detail.document, audience: "counselor" }],
  });
});
afterEach(() => vi.useRealTimers());
describe("public FAQ navigation and caller-authorized internal guide", () => {
  it.each(["booking", "onboarding", "general"] as const)(
    "opens an inquiry with the published %s purpose and keeps public account-help actions available",
    async (purpose) => {
      mocks.listSupportDocumentsFn.mockResolvedValue({
        ...page,
        items: [{ ...detail.document, action: "inquiry", purpose }],
      });
      render(<SupportFaqBrowser searchState={parseSupportDocumentSearch({ open: id })} />);
      expect(await screen.findByRole("link", { name: "문의하기" })).toHaveAttribute(
        "href",
        purpose === "general" ? "/support" : "/support?topic=" + purpose,
      );
      expect(screen.getByRole("link", { name: "계정 설정·탈퇴 신청" })).toHaveAttribute(
        "href",
        "/account-settings",
      );
      expect(screen.getByRole("link", { name: "개인정보 처리방침" })).toHaveAttribute(
        "href",
        "/policies?policy=privacy",
      );
    },
  );
  it("opens the published screening section directly from the counselor directory link", async () => {
    mocks.listCounselorScreeningFn.mockResolvedValue({ items: [], total: 0, page: 1, size: 10 });
    const before = window.location.href;
    try {
      window.history.replaceState(null, "", "/help#counselor-screening");
      render(<SupportFaqBrowser />);
      expect(await screen.findByText("현재 공개된 상담사 심사 기준이 없습니다.")).toBeVisible();
      expect(screen.getByRole("button", { name: "상담사 심사 기준" })).toHaveAttribute(
        "aria-expanded",
        "true",
      );
    } finally {
      window.history.replaceState(null, "", before);
    }
  });
  it("distinguishes unavailable and unpublished screening criteria and rereads when reopened", async () => {
    mocks.listCounselorScreeningFn
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ items: [], total: 0, page: 1, size: 10 })
      .mockResolvedValueOnce({
        items: [{ id, title: "게시한 심사 안내", body: "공개 시험 절차", revision: 2 }],
        total: 1,
        page: 1,
        size: 10,
      });
    render(<SupportFaqBrowser />);
    const control = screen.getByText("상담사 심사 기준");
    expect(mocks.listCounselorScreeningFn).not.toHaveBeenCalled();
    fireEvent.click(control);
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(screen.queryByText("현재 공개된 상담사 심사 기준이 없습니다.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "다시 불러오기" }));
    expect(await screen.findByText("현재 공개된 상담사 심사 기준이 없습니다.")).toBeVisible();
    expect(screen.getByRole("link", { name: "입점 신청과 내 심사 상태 보기" })).toHaveAttribute(
      "href",
      "/counselor-apply",
    );
    fireEvent.click(control);
    await waitFor(() =>
      expect(screen.queryByText("현재 공개된 상담사 심사 기준이 없습니다.")).toBeNull(),
    );
    fireEvent.click(control);
    expect(await screen.findByText("공개 시험 절차")).toBeVisible();
  });
  it("restores a URL-filtered open answer and carries pagination, actions and purpose changes", async () => {
    const value = parseSupportDocumentSearch({
        query: "준비",
        page: 2,
        purpose: "booking",
        open: id,
      }),
      change = vi.fn();
    const view = render(<SupportFaqBrowser searchState={value} onSearchChange={change} />);
    expect(await screen.findByText("합성 질문")).toBeInTheDocument();
    expect(screen.getByText("합성 질문").closest("details")).toHaveAttribute("open");
    expect(screen.getByRole("link", { name: "예약하기" })).toHaveAttribute("href", "/consult");
    expect(mocks.listSupportDocumentsFn).toHaveBeenCalledWith({
      data: { kind: "faq", query: "준비", page: 2, purpose: "booking" },
    });
    fireEvent.click(screen.getByText("합성 질문"));
    expect(change).toHaveBeenLastCalledWith({ ...value, open: undefined }, true);
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    expect(change).toHaveBeenLastCalledWith({ ...value, page: 3, open: undefined }, false);
    fireEvent.change(screen.getByRole("combobox", { name: "안내 목적" }), {
      target: { value: "onboarding" },
    });
    expect(change).toHaveBeenLastCalledWith(
      { ...value, page: 1, purpose: "onboarding", open: undefined },
      false,
    );
    view.rerender(
      <SupportFaqBrowser
        searchState={{ ...value, query: "뒤로 돌아온 검색" }}
        onSearchChange={change}
      />,
    );
    expect(screen.getByTestId("support-document-search")).toHaveValue("뒤로 돌아온 검색");
    await waitFor(() => expect(mocks.listSupportDocumentsFn).toHaveBeenCalledTimes(2));
    await screen.findByText("합성 질문");
    expect(mocks.listCounselorSupportDocumentsFn).not.toHaveBeenCalled();
  });
  it("public refresh masks the previous document and removes content no longer public", async () => {
    render(<SupportFaqBrowser />);
    await screen.findByText("합성 질문");
    let release!: (result: unknown) => void;
    mocks.listSupportDocumentsFn.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(screen.queryByText("합성 질문")).not.toBeInTheDocument());
    await act(async () => release({ items: [], total: 0, page: 1, size: 20 }));
    expect(screen.getByText("게시된 질문이 없습니다.")).toBeInTheDocument();
  });
  it("does not request private content before login and keeps the typed return", async () => {
    const value = parseSupportDocumentSearch({ query: "업무", page: 2, open: id });
    render(<CounselorGuidePage searchState={value} />);
    const href = screen.getByRole("link", { name: "로그인" }).getAttribute("href")!;
    const target = new URL(href, "http://127.0.0.1").searchParams.get("redirectTo");
    expect(target).toContain("/counselor-guide?");
    expect(target).toContain("page=2");
    expect(mocks.listCounselorSupportDocumentsFn).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "입점 자주 묻는 질문" })).toHaveAttribute(
      "href",
      "/help?purpose=onboarding",
    );
  });
  it("masks private content on account change and discards the old account response", async () => {
    mocks.user = { id: "counselor-a" };
    let release!: (result: unknown) => void;
    mocks.listCounselorSupportDocumentsFn
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      )
      .mockRejectedValue(new Error("PRIVATE_PERMISSION_DIAGNOSTIC"));
    const view = render(<CounselorGuidePage />);
    await waitFor(() => expect(mocks.listCounselorSupportDocumentsFn).toHaveBeenCalledOnce());
    mocks.user = { id: "ordinary-b" };
    view.rerender(<CounselorGuidePage />);
    await screen.findByRole("alert");
    await act(async () => release(page));
    expect(screen.queryByText("합성 질문")).not.toBeInTheDocument();
    expect(screen.queryByText(/PRIVATE_PERMISSION/)).not.toBeInTheDocument();
    expect(mocks.listSupportDocumentsFn).not.toHaveBeenCalled();
  });
  it("hides private title, body and count while change-triggered permission refresh is pending and on denial", async () => {
    mocks.user = { id: "counselor-a" };
    render(<CounselorGuidePage searchState={parseSupportDocumentSearch({ open: id })} />);
    await screen.findByText("합성 답변");
    let reject!: (error: Error) => void;
    mocks.listCounselorSupportDocumentsFn.mockImplementationOnce(
      () =>
        new Promise((_resolve, fail) => {
          reject = fail;
        }),
    );
    fireEvent(window, new Event("daon:community-changed"));
    expect(screen.queryByText("합성 질문")).not.toBeInTheDocument();
    expect(screen.queryByText("합성 답변")).not.toBeInTheDocument();
    expect(screen.queryByText(/41개/)).not.toBeInTheDocument();
    await waitFor(() => expect(mocks.listCounselorSupportDocumentsFn).toHaveBeenCalledTimes(2));
    await act(async () => reject(new Error("permission removed")));
    expect(screen.getByRole("alert")).toHaveTextContent("현재 계정");
  });
  it("hides content while the 30-second permission check is pending", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mocks.user = { id: "counselor-a" };
    render(<CounselorGuidePage />);
    await screen.findByText("합성 질문");
    let resolve!: (result: unknown) => void;
    mocks.listCounselorSupportDocumentsFn.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(mocks.listCounselorSupportDocumentsFn).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("합성 질문")).not.toBeInTheDocument();
    await act(async () => resolve({ items: [], total: 0, page: 1, size: 20 }));
    expect(screen.getByText("게시된 질문이 없습니다.")).toBeInTheDocument();
  });
  it.each(["focus", "broadcast"])(
    "rechecks caller permission and masks old content after %s",
    async (trigger) => {
      const channels: {
        onmessage: ((event: MessageEvent) => void) | null;
        close: ReturnType<typeof vi.fn>;
      }[] = [];
      class Channel {
        onmessage: ((event: MessageEvent) => void) | null = null;
        close = vi.fn();
        constructor() {
          channels.push(this);
        }
      }
      vi.stubGlobal("BroadcastChannel", Channel);
      mocks.user = { id: "counselor-a" };
      const view = render(<CounselorGuidePage />);
      await screen.findByText("합성 질문");
      mocks.listCounselorSupportDocumentsFn.mockRejectedValue(new Error("permission changed"));
      act(() => {
        if (trigger === "focus") window.dispatchEvent(new Event("focus"));
        else channels[0].onmessage!(new MessageEvent("message", { data: "changed" }));
      });
      expect(screen.queryByText("합성 질문")).not.toBeInTheDocument();
      await screen.findByRole("alert");
      expect(mocks.listCounselorSupportDocumentsFn).toHaveBeenCalledTimes(2);
      view.unmount();
      expect(channels[0].close).toHaveBeenCalledOnce();
    },
  );
  it("does not put internal documents into SSR markup or issue a read before the browser effect", () => {
    mocks.user = { id: "counselor-a" };
    const html = renderToString(<CounselorGuidePage />);
    expect(html).not.toContain("합성 질문");
    expect(html).not.toContain("합성 답변");
    expect(mocks.listCounselorSupportDocumentsFn).not.toHaveBeenCalled();
  });
  it("does not keep private contents when the current account logs out", async () => {
    mocks.user = { id: "counselor-a" };
    const view = render(<CounselorGuidePage />);
    await screen.findByText("합성 질문");
    mocks.user = null;
    view.rerender(<CounselorGuidePage />);
    expect(screen.queryByText("합성 질문")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "로그인" })).toBeInTheDocument();
  });
});
describe("administrator FAQ draft and explicit audience change", () => {
  it.each(["notice", "policy"] as const)(
    "keeps a new %s draft usable without FAQ-only purpose or action choices",
    async (kind) => {
      const saved = vi.fn();
      mocks.saveSupportDocumentFn.mockResolvedValue({ documentId: id, revision: 1 });
      render(<SupportDocumentEditor ownerId="admin-a" kind={kind} detail={null} onSaved={saved} />);
      expect(screen.queryByRole("combobox", { name: "안내 목적" })).not.toBeInTheDocument();
      expect(screen.queryByRole("combobox", { name: "관련 메뉴" })).not.toBeInTheDocument();
      fireEvent.change(screen.getByTestId("support-content-title"), {
        target: { value: "합성 초안" },
      });
      fireEvent.change(screen.getByTestId("support-content-body"), {
        target: { value: "실제 운영 내용이 아닌 합성 본문" },
      });
      fireEvent.change(screen.getByTestId("support-content-version"), {
        target: { value: "합성-1" },
      });
      fireEvent.click(screen.getByTestId("support-content-save"));
      await waitFor(() => expect(saved).toHaveBeenCalledWith(id));
      expect(mocks.saveSupportDocumentFn.mock.calls[0][0].data).toMatchObject({
        documentId: null,
        kind,
        expectedRevision: 0,
        purpose: "general",
        action: "none",
        sortOrder: 0,
      });
      expect(mocks.publishSupportDocumentFn).not.toHaveBeenCalled();
      expect(mocks.setSupportDocumentAudienceFn).not.toHaveBeenCalled();
    },
  );
  it.each(["notice", "policy"] as const)(
    "saves an existing %s draft with its revision while preserving its published snapshot",
    async (kind) => {
      const saved = vi.fn();
      const existing: SupportDocumentDetail = {
        ...detail,
        document: {
          ...detail.document,
          kind,
          category: kind === "policy" ? "terms" : "일반",
          purpose: "general",
          action: "none",
        },
      };
      mocks.saveSupportDocumentFn.mockResolvedValue({ documentId: id, revision: 4 });
      render(
        <SupportDocumentEditor ownerId="admin-a" kind={kind} detail={existing} onSaved={saved} />,
      );
      expect(screen.getByTestId("support-content-save")).toBeDisabled();
      expect(screen.queryByRole("combobox", { name: "안내 목적" })).not.toBeInTheDocument();
      expect(screen.queryByRole("combobox", { name: "관련 메뉴" })).not.toBeInTheDocument();
      fireEvent.change(screen.getByTestId("support-content-body"), {
        target: { value: "수정한 합성 초안" },
      });
      expect(screen.getByTestId("support-content-publish")).toBeDisabled();
      expect(screen.getByTestId("support-content-publication")).toHaveTextContent(
        "현재 게시 저장본 2",
      );
      fireEvent.click(screen.getByTestId("support-content-save"));
      await waitFor(() => expect(saved).toHaveBeenCalledWith(id));
      expect(mocks.saveSupportDocumentFn.mock.calls[0][0].data).toMatchObject({
        documentId: id,
        kind,
        expectedRevision: 3,
        body: "수정한 합성 초안",
        purpose: "general",
        action: "none",
        sortOrder: 2,
      });
      expect(mocks.publishSupportDocumentFn).not.toHaveBeenCalled();
      expect(mocks.setSupportDocumentAudienceFn).not.toHaveBeenCalled();
    },
  );
  it("saves purpose, action and order as a draft and keeps publication blocked until saved", async () => {
    const saved = vi.fn();
    mocks.saveSupportDocumentFn.mockResolvedValue({ documentId: id, revision: 4 });
    render(<SupportDocumentEditor ownerId="admin-a" kind="faq" detail={detail} onSaved={saved} />);
    fireEvent.change(screen.getByRole("combobox", { name: "안내 목적" }), {
      target: { value: "onboarding" },
    });
    fireEvent.change(screen.getByRole("combobox", { name: "관련 메뉴" }), {
      target: { value: "onboarding" },
    });
    fireEvent.change(screen.getByRole("spinbutton", { name: "표시 순서" }), {
      target: { value: "7" },
    });
    expect(screen.getByTestId("support-content-publish")).toBeDisabled();
    expect(screen.getByTestId("support-content-preview")).toHaveTextContent("입점 신청");
    fireEvent.click(screen.getByTestId("support-content-save"));
    await waitFor(() => expect(saved).toHaveBeenCalledWith(id));
    expect(mocks.saveSupportDocumentFn.mock.calls[0][0].data).toMatchObject({
      documentId: id,
      purpose: "onboarding",
      action: "onboarding",
      sortOrder: 7,
      expectedRevision: 3,
    });
    expect(mocks.publishSupportDocumentFn).not.toHaveBeenCalled();
    expect(mocks.setSupportDocumentAudienceFn).not.toHaveBeenCalled();
  });
  it("requires reason, explicit audience confirmation and current saved/publication versions", async () => {
    const saved = vi.fn();
    mocks.setSupportDocumentAudienceFn
      .mockRejectedValueOnce(new Error("현재 문서가 변경되었습니다."))
      .mockResolvedValue({ documentId: id, audience: "counselor", publicationRevision: 5 });
    render(
      <SupportAudienceEditor
        document={detail.document}
        ownerId="admin-a"
        dirty={false}
        onSaved={saved}
      />,
    );
    const submit = screen.getByRole("button", { name: "열람 대상 변경" });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox", { name: "변경 사유" }), {
      target: { value: "합성 내부 안내로 분류" },
    });
    expect(submit).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(submit);
    await screen.findByRole("alert");
    expect(screen.getByRole("textbox", { name: "변경 사유" })).toHaveValue("합성 내부 안내로 분류");
    expect(saved).not.toHaveBeenCalled();
    const first = mocks.setSupportDocumentAudienceFn.mock.calls[0][0].data;
    expect(first).toMatchObject({
      documentId: id,
      expectedRevision: 3,
      expectedPublicationRevision: 4,
      expectedAudience: "public",
      audience: "counselor",
      confirmed: true,
      reason: "합성 내부 안내로 분류",
    });
    fireEvent.click(submit);
    await waitFor(() => expect(saved).toHaveBeenCalledWith(id));
    expect(mocks.setSupportDocumentAudienceFn.mock.calls[1][0].data.requestId).toBe(
      first.requestId,
    );
  });
  it("cannot change audience while unsaved edits exist, and never reverses an account switch after a late response", async () => {
    const saved = vi.fn();
    const view = render(
      <SupportAudienceEditor
        document={detail.document}
        ownerId="admin-a"
        dirty={true}
        onSaved={saved}
      />,
    );
    expect(screen.getByRole("textbox", { name: "변경 사유" })).toBeDisabled();
    expect(screen.getByRole("checkbox")).toBeDisabled();
    view.rerender(
      <SupportAudienceEditor
        document={detail.document}
        ownerId="admin-a"
        dirty={false}
        onSaved={saved}
      />,
    );
    let resolve!: (result: unknown) => void;
    mocks.setSupportDocumentAudienceFn.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    fireEvent.change(screen.getByRole("textbox", { name: "변경 사유" }), {
      target: { value: "합성 전환" },
    });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "열람 대상 변경" }));
    await waitFor(() => expect(mocks.setSupportDocumentAudienceFn).toHaveBeenCalledOnce());
    view.unmount();
    await act(async () =>
      resolve({ documentId: id, audience: "counselor", publicationRevision: 5 }),
    );
    expect(saved).not.toHaveBeenCalled();
  });
});
