import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createHash, webcrypto } from "node:crypto";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyOnboardingDraft, type OnboardingDetail } from "@/lib/onboarding.types";
import { UNSAVED_CHANGES_MESSAGE } from "@/lib/use-unsaved-changes";
const mocks = vi.hoisted(() => ({
  user: { id: "applicant-a" } as { id: string } | null,
  admin: false,
  rolePending: false,
  get: vi.fn(),
  save: vi.fn(),
  submit: vi.fn(),
  withdraw: vi.fn(),
  list: vi.fn(),
  review: vi.fn(),
  publicTerms: vi.fn(),
  myConsent: vi.fn(),
  choose: vi.fn(),
  useBlocker: vi.fn<(options: { shouldBlockFn: () => boolean }) => void>(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  useBlocker: mocks.useBlocker,
  Link: ({
    to,
    search,
    children,
  }: {
    to: string;
    search?: { topic?: string };
    children: ReactNode;
  }) => (
    <a href={to} data-topic={search?.topic}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: mocks.user, loading: false }) }));
vi.mock("@/hooks/use-admin-access", () => ({
  useAdminAccess: () => ({
    isAdmin: !mocks.rolePending && mocks.admin,
    userId: mocks.user?.id,
    loading: mocks.rolePending,
  }),
}));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => <header /> }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => <footer /> }));
vi.mock("@/lib/onboarding.functions", () => ({
  getOnboardingFn: mocks.get,
  getPublishedOnboardingTermsFn: mocks.publicTerms,
  getMyOnboardingConsentFn: mocks.myConsent,
  chooseOnboardingConsentFn: mocks.choose,
  saveOnboardingFn: mocks.save,
  submitOnboardingFn: mocks.submit,
  withdrawOnboardingFn: mocks.withdraw,
  listOnboardingFn: mocks.list,
  reviewOnboardingFn: mocks.review,
  approveOnboardingFn: vi.fn(),
}));
import { ApplicationEditor, CounselorApplyPage, AdminOnboardingPage } from "./counselor-onboarding";
const detail: OnboardingDetail = {
  application: {
    id: "10000000-0000-4000-8000-000000000001",
    publicName: "합성",
    status: "draft",
    revision: 1,
    submittedAt: null,
    createdAt: "2026-10-27T00:00:00Z",
    updatedAt: "2026-10-27T00:00:00Z",
    counselorId: null,
    profileActive: false,
    contractExecuted: false,
    externalMessageSent: false,
    draft: {
      ...emptyOnboardingDraft,
      publicName: "합성",
      publicTitle: "시험 소개",
      publicIntroduction: "시험 소개 내용",
      contactName: "시험 담당자",
      contactEmail: "fixture@example.invalid",
    },
    submittedSnapshot: null,
  },
  events: [],
  existingCounselors: [],
};
beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  mocks.user = { id: "applicant-a" };
  mocks.admin = false;
  mocks.rolePending = false;
  mocks.get.mockResolvedValue(detail);
  mocks.myConsent.mockResolvedValue({ items: [] });
  mocks.publicTerms.mockResolvedValue({ items: [] });
  mocks.save.mockResolvedValue({ ...detail.application, revision: 2 });
  mocks.submit.mockResolvedValue({ ...detail.application, status: "submitted", revision: 2 });
});
afterEach(() => vi.restoreAllMocks());
describe("onboarding UI", () => {
  it("guides an incomplete saved application to required fields while permitting draft saves", async () => {
    const draft = {
      ...detail.application!.draft,
      publicTitle: "",
      contactPhone: "",
      contactEmail: "",
    };
    render(
      <ApplicationEditor
        ownerId="applicant-a"
        detail={{ ...detail, application: { ...detail.application!, draft } }}
        reload={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "심사용 이메일 또는 전화번호 입력" }));
    expect(screen.getByTestId("onboarding-contactEmail")).toHaveFocus();
    fireEvent.change(screen.getByTestId("onboarding-contactPhone"), {
      target: { value: "02-0000-0000" },
    });
    expect(
      screen.queryByRole("button", { name: "심사용 이메일 또는 전화번호 입력" }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "공개 소개 제목 입력" }));
    expect(screen.getByTestId("onboarding-publicTitle")).toHaveFocus();
    fireEvent.click(screen.getByTestId("onboarding-submit-confirm"));
    expect(screen.getByTestId("onboarding-submit")).toBeDisabled();
    fireEvent.click(screen.getByTestId("onboarding-save"));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
    expect(mocks.submit).not.toHaveBeenCalled();
  });
  it("focuses the selected review and returns to its row, keeping notes only across verification of the same admin", async () => {
    mocks.admin = true;
    const application = { ...detail.application!, status: "submitted" as const };
    mocks.list.mockResolvedValue({ items: [application], total: 1, page: 1, size: 10 });
    mocks.get.mockResolvedValue({ ...detail, application });
    const view = render(<AdminOnboardingPage />);
    const open = await screen.findByRole("button", { name: "심사 상세 열기" });
    fireEvent.click(open);
    expect(screen.getByRole("heading", { name: "입점 심사 상세" })).toHaveFocus();
    const note = await screen.findByTestId("onboarding-review-note");
    fireEvent.change(note, { target: { value: "작성 중인 보완 메모" } });
    mocks.rolePending = true;
    view.rerender(<AdminOnboardingPage />);
    expect(note).not.toBeVisible();
    expect(note).toBeDisabled();
    mocks.rolePending = false;
    view.rerender(<AdminOnboardingPage />);
    expect(note).toBeVisible();
    expect(note).toHaveValue("작성 중인 보완 메모");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    fireEvent.click(screen.getByRole("button", { name: "목록으로 돌아가기" }));
    expect(confirm).toHaveBeenCalled();
    expect(note).toBeVisible();
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "목록으로 돌아가기" }));
    expect(open).toHaveFocus();
    expect(screen.queryByRole("heading", { name: "입점 심사 상세" })).not.toBeInTheDocument();
    fireEvent.click(open);
    fireEvent.change(await screen.findByTestId("onboarding-review-note"), {
      target: { value: "다른 계정에 넘기면 안 되는 메모" },
    });
    mocks.user = { id: "admin-b" };
    mocks.rolePending = true;
    view.rerender(<AdminOnboardingPage />);
    expect(screen.queryByTestId("onboarding-review-note")).not.toBeInTheDocument();
  });
  it("only shows designated published terms to guests and never asks a guest to consent", async () => {
    mocks.user = null;
    const policy = {
      documentId: "doc",
      revision: 4,
      version: "v4",
      title: "시험 약관",
      body: "공개된 시험 문구",
    };
    mocks.publicTerms.mockResolvedValue({
      items: [{ purpose: "onboarding_message", policy, last: null }],
    });
    render(<CounselorApplyPage />);
    fireEvent.click(await screen.findByText(/시험 약관 · 버전 v4/));
    expect(await screen.findByText("공개된 시험 문구")).toBeVisible();
    expect(screen.queryByRole("button", { name: "이 버전에 동의" })).not.toBeInTheDocument();
    expect(mocks.myConsent).not.toHaveBeenCalled();
  });
  it("reads both neutral choices and saves only the selected published version for the current applicant", async () => {
    const policy = {
      documentId: "50000000-0000-4000-8000-000000000005",
      revision: 2,
      version: "v2",
      title: "시험 안내",
      body: "선택 문구",
    };
    const message = { purpose: "onboarding_message", policy, last: null };
    const recording = {
      purpose: "onboarding_recording",
      policy: { ...policy, documentId: "50000000-0000-4000-8000-000000000006" },
      last: null,
    };
    mocks.myConsent.mockResolvedValue({ items: [message, recording] });
    mocks.choose.mockImplementation(async () => {
      mocks.myConsent.mockResolvedValue({
        items: [
          {
            ...message,
            last: {
              ...policy,
              id: "receipt",
              decision: "agreed",
              recordedAt: "2026-12-01T00:00:00Z",
            },
          },
          recording,
        ],
      });
      return { eventId: "receipt" };
    });
    render(<CounselorApplyPage />);
    const section = within(await screen.findByRole("article", { name: "메시지 수신" }));
    expect(section.getByText("현재 게시본 선택 · 미선택")).toBeVisible();
    fireEvent.click(section.getByRole("button", { name: "이 버전에 동의" }));
    await waitFor(() => expect(mocks.choose).toHaveBeenCalledTimes(1));
    expect(mocks.choose).toHaveBeenCalledWith({
      data: {
        applicationId: detail.application!.id,
        expectedActorId: "applicant-a",
        purpose: message.purpose,
        documentId: policy.documentId,
        revision: 2,
        decision: "agreed",
        previousId: null,
        requestId: expect.any(String),
      },
    });
    expect(await screen.findByRole("button", { name: "버전 v2 동의 철회" })).toBeVisible();
    expect(
      within(screen.getByRole("article", { name: "통화 녹취" })).getByText(
        "현재 게시본 선택 · 미선택",
      ),
    ).toBeVisible();
    expect(mocks.submit).not.toHaveBeenCalled();
  });
  it("keeps the selected review, note and focus when the manager cancels switching applications", async () => {
    mocks.admin = true;
    const first = { ...detail.application!, status: "submitted" as const };
    const second = { ...first, id: "20000000-0000-4000-8000-000000000099" };
    mocks.list.mockResolvedValue({ items: [first, second], total: 2, page: 1, size: 10 });
    mocks.get.mockImplementation(async ({ data }) => ({
      ...detail,
      application: data.applicationId === first.id ? first : second,
    }));
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<AdminOnboardingPage />);
    const rows = await screen.findAllByRole("button", { name: "심사 상세 열기" });
    fireEvent.click(rows[0]);
    const note = await screen.findByTestId("onboarding-review-note");
    note.focus();
    fireEvent.change(note, { target: { value: "A 보완 메모" } });
    fireEvent.click(rows[1]);
    expect(confirm).toHaveBeenLastCalledWith(UNSAVED_CHANGES_MESSAGE);
    expect(note).toHaveValue("A 보완 메모");
    expect(note).toHaveFocus();
    expect(mocks.get).toHaveBeenCalledTimes(1);
    expect(mocks.review).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    fireEvent.click(rows[1]);
    await waitFor(() => expect(screen.getByTestId("onboarding-review-note")).toHaveValue(""));
    expect(mocks.get).toHaveBeenCalledTimes(2);
  });
  it("pins a pending review to its application and reopens the saved revision before switching rows", async () => {
    mocks.admin = true;
    const first = { ...detail.application!, status: "submitted" as const };
    const second = { ...first, id: "20000000-0000-4000-8000-000000000099" };
    let revision = first.revision;
    let acknowledge!: () => void;
    mocks.list.mockResolvedValue({ items: [first, second], total: 2, page: 1, size: 10 });
    mocks.get.mockImplementation(async ({ data }) => ({
      ...detail,
      application: data.applicationId === first.id ? { ...first, revision } : second,
    }));
    mocks.review.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          acknowledge = () => {
            revision += 1;
            resolve({ ...first, revision });
          };
        }),
    );
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<AdminOnboardingPage />);
    const rows = await screen.findAllByRole("button", { name: "심사 상세 열기" });
    fireEvent.click(rows[0]);
    fireEvent.change(await screen.findByTestId("onboarding-review-note"), {
      target: { value: "첫 신청의 보완 안내" },
    });
    fireEvent.click(screen.getByTestId("onboarding-review-save"));
    await waitFor(() => expect(mocks.review).toHaveBeenCalledOnce());
    expect(mocks.review.mock.calls[0][0].data).toMatchObject({
      applicationId: first.id,
      expectedActorId: "applicant-a",
      expectedRevision: first.revision,
    });
    fireEvent.click(rows[1]);
    fireEvent.click(screen.getByRole("button", { name: "심사 상세 새로고침" }));
    expect(mocks.get).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
    await act(async () => acknowledge());
    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(2));
    expect(mocks.get.mock.lastCall![0].data.applicationId).toBe(first.id);
    fireEvent.click((await screen.findAllByRole("button", { name: "심사 상세 열기" }))[1]);
    await waitFor(() => expect(mocks.get.mock.lastCall![0].data.applicationId).toBe(second.id));
    expect(mocks.review).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["draft", "save"],
    ["submit", "submit"],
    ["withdraw", "withdraw"],
  ] as const)(
    "reuses the previous version's pending %s request when adding the session check",
    async (action, button) => {
      vi.stubGlobal("crypto", webcrypto);
      const owner = "applicant-a";
      const oldId = "10000000-0000-4000-8000-000000000042";
      const application = detail.application!;
      const savedAction = { applicationId: application.id, expectedRevision: application.revision };
      const oldPayload =
        action === "draft"
          ? { draft: application.draft, expectedRevision: application.revision }
          : action === "submit"
            ? { ...savedAction, confirmed: true }
            : savedAction;
      const fingerprint = createHash("sha256").update(JSON.stringify(oldPayload)).digest("hex");
      sessionStorage.setItem(
        `daon:support:request:${owner}:onboarding-${action}`,
        JSON.stringify({ fingerprint, id: oldId }),
      );
      vi.spyOn(window, "confirm").mockReturnValue(true);
      render(<ApplicationEditor ownerId={owner} detail={detail} reload={vi.fn()} />);
      if (action === "submit") fireEvent.click(screen.getByTestId("onboarding-submit-confirm"));
      fireEvent.click(screen.getByTestId(`onboarding-${button}`));
      await waitFor(() =>
        expect(mocks[button]).toHaveBeenCalledExactlyOnceWith({
          data: { ...oldPayload, expectedActorId: owner, requestId: oldId },
        }),
      );
    },
  );
  it("guards unsaved answers until the applicant confirms departure, and allows leaving a restored draft", async () => {
    render(<CounselorApplyPage />);
    const address = await screen.findByTestId("onboarding-address");
    const title = screen.getByTestId("onboarding-publicTitle");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const guard = mocks.useBlocker.mock.lastCall![0];
    expect(guard.shouldBlockFn()).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
    fireEvent.change(address, { target: { value: "시험 주소" } });
    fireEvent.change(title, { target: { value: "작성 중인 제목" } });
    expect(guard.shouldBlockFn()).toBe(true);
    expect(confirm).toHaveBeenCalledWith(UNSAVED_CHANGES_MESSAGE);
    expect(address).toHaveValue("시험 주소");
    expect(title).toHaveValue("작성 중인 제목");
    confirm.mockReturnValueOnce(true);
    expect(guard.shouldBlockFn()).toBe(false);
    fireEvent.change(address, { target: { value: "" } });
    fireEvent.change(title, { target: { value: detail.application!.draft.publicTitle } });
    expect(guard.shouldBlockFn()).toBe(false);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.submit).not.toHaveBeenCalled();
  });
  it("keeps invalid address input and focuses the field, then saves both private answers without changing the office choice", async () => {
    const reload = vi.fn();
    render(<ApplicationEditor ownerId="applicant-a" detail={detail} reload={reload} />);
    const address = screen.getByTestId("onboarding-address");
    const addressDetail = screen.getByTestId("onboarding-addressDetail");
    fireEvent.change(address, { target: { value: "가".repeat(201) } });
    fireEvent.change(addressDetail, { target: { value: "합성 상세" } });
    fireEvent.click(screen.getByTestId("onboarding-save"));
    expect(address).toHaveFocus();
    expect(address).toHaveValue("가".repeat(201));
    expect(address).toHaveAttribute("aria-invalid", "true");
    expect(addressDetail).toHaveValue("합성 상세");
    expect(mocks.save).not.toHaveBeenCalled();
    fireEvent.change(address, { target: { value: "합성 심사 위치" } });
    fireEvent.change(addressDetail, { target: { value: "" } });
    fireEvent.click(screen.getByTestId("onboarding-submit-confirm"));
    expect(screen.getByTestId("onboarding-submit")).toBeDisabled();
    fireEvent.click(screen.getByTestId("onboarding-save"));
    await waitFor(() => expect(reload).toHaveBeenCalledOnce());
    const sent = mocks.save.mock.calls[0][0].data.draft;
    expect(sent).toMatchObject({ address: "합성 심사 위치", addressDetail: null });
    expect(sent).not.toHaveProperty("hasConsultationOffice");
    expect(mocks.submit).not.toHaveBeenCalled();
  });
  it("shows only the last submitted address to the reviewer after a private draft change", async () => {
    mocks.admin = true;
    mocks.list.mockResolvedValue({ items: [detail.application], total: 1, page: 1, size: 10 });
    mocks.get.mockResolvedValue({
      ...detail,
      application: {
        ...detail.application,
        draft: { ...emptyOnboardingDraft, address: "미제출 위치", addressDetail: "미제출 상세" },
        submittedSnapshot: { ...emptyOnboardingDraft, address: "제출한 합성 위치" },
      },
    });
    render(<AdminOnboardingPage />);
    fireEvent.click(await screen.findByRole("button", { name: "심사 상세 열기" }));
    expect(await screen.findByTestId("onboarding-submitted-address")).toHaveTextContent(
      "제출한 합성 위치",
    );
    expect(screen.getByTestId("onboarding-submitted-addressDetail")).toHaveTextContent("미입력");
    expect(screen.queryByText(/미제출 (위치|상세)/)).toBeNull();
  });
  it("opens the existing onboarding support topic without saving or submitting an application", async () => {
    render(<CounselorApplyPage />);
    const link = screen.getByRole("link", { name: "입점 문의" });
    expect(link).toHaveAttribute("href", "/support");
    expect(link).toHaveAttribute("data-topic", "onboarding");
    await waitFor(() => expect(mocks.get).toHaveBeenCalled());
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.submit).not.toHaveBeenCalled();
  });
  it("starts unanswered and requires saving an explicit no before submission", async () => {
    const reload = vi.fn();
    render(<ApplicationEditor ownerId="applicant-a" detail={detail} reload={reload} />);
    const yes = screen.getByRole("radio", { name: "있음" });
    const no = screen.getByRole("radio", { name: "없음" });
    expect(yes).not.toBeChecked();
    expect(no).not.toBeChecked();
    expect(screen.getByText("미응답")).toBeVisible();
    fireEvent.click(screen.getByTestId("onboarding-submit-confirm"));
    fireEvent.click(no);
    expect(no).toBeChecked();
    expect(screen.getByTestId("onboarding-submit")).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "선택 해제" }));
    expect(screen.getByTestId("onboarding-submit")).toBeEnabled();
    fireEvent.click(yes);
    fireEvent.click(no);
    fireEvent.click(screen.getByTestId("onboarding-save"));
    await waitFor(() => expect(reload).toHaveBeenCalledWith("임시저장했습니다."));
    expect(mocks.save.mock.calls[0][0].data.draft.hasConsultationOffice).toBe(false);
    expect(mocks.submit).not.toHaveBeenCalled();
  });
  it("keeps the office choice and other inputs after a conflict; focus cannot reload them", async () => {
    const original = { ...detail.application!.draft, hasConsultationOffice: true };
    mocks.get.mockResolvedValue({
      ...detail,
      application: { ...detail.application, draft: original },
    });
    mocks.save.mockRejectedValueOnce(new Error("다른 변경이 먼저 저장되었습니다."));
    render(<CounselorApplyPage />);
    expect(await screen.findByRole("radio", { name: "있음" })).toBeChecked();
    fireEvent.click(screen.getByRole("radio", { name: "없음" }));
    fireEvent.change(screen.getByTestId("onboarding-publicTitle"), {
      target: { value: "보존할 제목" },
    });
    fireEvent.click(screen.getByTestId("onboarding-save"));
    await screen.findByText("다른 변경이 먼저 저장되었습니다.");
    fireEvent(window, new Event("focus"));
    expect(mocks.get).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("radio", { name: "없음" })).toBeChecked();
    expect(screen.getByTestId("onboarding-publicTitle")).toHaveValue("보존할 제목");
    expect(mocks.save.mock.calls[0][0].data.expectedRevision).toBe(1);
  });
  it("blocks manual refresh during a write and keeps its acknowledgement across a failed GET", async () => {
    let finish!: () => void;
    mocks.save.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({ ...detail.application, revision: 2, hasConsultationOffice: true });
        }),
    );
    render(<CounselorApplyPage />);
    fireEvent.click(await screen.findByRole("radio", { name: "있음" }));
    fireEvent.click(screen.getByTestId("onboarding-save"));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: "최신 내용 불러오기" })).toBeDisabled();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    expect(mocks.useBlocker.mock.lastCall![0].shouldBlockFn()).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    mocks.get.mockRejectedValueOnce(new Error("connection lost"));
    await act(async () => finish());
    await screen.findByRole("alert");
    expect(screen.getByText("임시저장했습니다.")).toBeVisible();
    mocks.get.mockResolvedValue({
      ...detail,
      application: {
        ...detail.application,
        revision: 2,
        draft: { ...detail.application!.draft, hasConsultationOffice: true },
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "다시 불러오기" }));
    expect(await screen.findByRole("radio", { name: "있음" })).toBeChecked();
    expect(mocks.useBlocker.mock.lastCall![0].shouldBlockFn()).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
    expect(mocks.save).toHaveBeenCalledTimes(1);
  });
  it("does not carry an outgoing applicant's office answer or late write acknowledgement into the next account", async () => {
    let finish!: () => void;
    mocks.save.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({ ...detail.application, revision: 2, hasConsultationOffice: false });
        }),
    );
    const view = render(<CounselorApplyPage />);
    fireEvent.click(await screen.findByRole("radio", { name: "없음" }));
    fireEvent.click(screen.getByTestId("onboarding-save"));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
    mocks.user = { id: "applicant-b" };
    mocks.get.mockResolvedValue({ application: null, existingCounselors: [], events: [] });
    view.rerender(<CounselorApplyPage />);
    expect(await screen.findByText("미응답")).toBeVisible();
    await act(async () => finish());
    expect(screen.getByRole("radio", { name: "없음" })).not.toBeChecked();
    expect(screen.queryByText("임시저장했습니다.")).not.toBeInTheDocument();
    expect(mocks.get).toHaveBeenCalledTimes(2);
  });
  it.each([
    [true, "있음"],
    [false, "없음"],
    [undefined, "미응답"],
  ] as const)(
    "reads the office answer from the last submitted snapshot (%s), never the newer draft",
    async (answer, label) => {
      mocks.admin = true;
      mocks.list.mockResolvedValue({ items: [detail.application], total: 1, page: 1, size: 10 });
      mocks.get.mockResolvedValue({
        ...detail,
        application: {
          ...detail.application,
          draft: { ...detail.application!.draft, hasConsultationOffice: !answer },
          submittedSnapshot: {
            ...detail.application!.draft,
            ...(answer === undefined ? {} : { hasConsultationOffice: answer }),
          },
        },
      });
      render(<AdminOnboardingPage />);
      fireEvent.click(await screen.findByRole("button", { name: "심사 상세 열기" }));
      expect(
        await screen.findByTestId("onboarding-submitted-hasConsultationOffice"),
      ).toHaveTextContent(label);
      expect(screen.queryByRole("radio", { name: "있음" })).not.toBeInTheDocument();
    },
  );
  it("keeps changed inputs until saved and requires separate explicit submit confirmation", () => {
    render(<ApplicationEditor ownerId="applicant-a" detail={detail} reload={vi.fn()} />);
    expect(screen.getByTestId("onboarding-submit")).toBeDisabled();
    fireEvent.click(screen.getByTestId("onboarding-submit-confirm"));
    expect(screen.getByTestId("onboarding-submit")).toBeEnabled();
    fireEvent.change(screen.getByTestId("onboarding-publicTitle"), {
      target: { value: "미저장 새 제목" },
    });
    expect(screen.getByTestId("onboarding-submit")).toBeDisabled();
    expect(
      screen.getByText("아직 저장하지 않은 변경이 있습니다. 임시저장 후 제출해 주세요."),
    ).toBeVisible();
  });
  it("uses the owner revision and retries a failed draft with the same request id without losing private inputs", async () => {
    mocks.save.mockRejectedValueOnce(new Error("저장을 완료하지 못했습니다."));
    const reload = vi.fn();
    render(<ApplicationEditor ownerId="applicant-a" detail={detail} reload={reload} />);
    fireEvent.change(screen.getByTestId("onboarding-contactEmail"), {
      target: { value: "private@example.invalid" },
    });
    fireEvent.click(screen.getByTestId("onboarding-save"));
    await screen.findByRole("alert");
    expect(screen.getByTestId("onboarding-contactEmail")).toHaveValue("private@example.invalid");
    fireEvent.click(screen.getByTestId("onboarding-save"));
    await waitFor(() => expect(reload).toHaveBeenCalledOnce());
    const first = mocks.save.mock.calls[0][0].data;
    const second = mocks.save.mock.calls[1][0].data;
    expect(first.requestId).toBe(second.requestId);
    expect(first.expectedRevision).toBe(1);
    expect(first.expectedActorId).toBe("applicant-a");
    expect(first.userId).toBeUndefined();
  });
  it("never submits or grants authority when only the draft-save button is used", async () => {
    const reload = vi.fn();
    render(<ApplicationEditor ownerId="applicant-a" detail={detail} reload={reload} />);
    fireEvent.click(screen.getByTestId("onboarding-save"));
    await waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(mocks.submit).not.toHaveBeenCalled();
  });
  it("hides private inputs on account switch and discards a previous account's late load", async () => {
    let resolveOld!: (value: OnboardingDetail) => void;
    mocks.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve;
        }),
    );
    const view = render(<CounselorApplyPage />);
    await waitFor(() => expect(mocks.get).toHaveBeenCalledOnce());
    expect(mocks.get).toHaveBeenCalledWith({ data: { expectedActorId: "applicant-a" } });
    mocks.user = { id: "applicant-b" };
    mocks.get.mockResolvedValue({ application: null, events: [], existingCounselors: [] });
    view.rerender(<CounselorApplyPage />);
    await screen.findByTestId("onboarding-contactEmail");
    expect(mocks.get.mock.lastCall).toEqual([{ data: { expectedActorId: "applicant-b" } }]);
    await act(async () =>
      resolveOld({
        ...detail,
        application: {
          ...detail.application!,
          draft: { ...emptyOnboardingDraft, contactEmail: "private-old@example.invalid" },
        },
      }),
    );
    expect(screen.getByTestId("onboarding-contactEmail")).toHaveValue("");
    mocks.user = null;
    view.rerender(<CounselorApplyPage />);
    expect(screen.queryByTestId("onboarding-contactEmail")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "로그인" })).toBeVisible();
  });
  it("renders an approved profile as inactive and prevents another application", async () => {
    mocks.get.mockResolvedValue({
      ...detail,
      application: { ...detail.application!, status: "approved", counselorId: "synthetic-profile" },
      existingCounselors: [{ id: "synthetic-profile", name: "합성", active: false }],
    });
    render(<CounselorApplyPage />);
    await screen.findByTestId("onboarding-approved-profile");
    expect(screen.getByTestId("onboarding-approved-profile")).toHaveTextContent(
      "아직 공개하지 않았으며 예약을 받지 않습니다",
    );
    expect(screen.queryByTestId("onboarding-save")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "소개 관리" })).toBeVisible();
  });
  it("does not fetch admin applications without the administrator role", () => {
    render(<AdminOnboardingPage />);
    expect(screen.getByRole("alert")).toHaveTextContent("관리자만");
    expect(mocks.list).not.toHaveBeenCalled();
  });
});
