import { useState, type ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  linkIds as id,
  hiddenLinkFixture,
  linkReportFixture,
} from "@/test/link-moderation-fixtures";
import {
  linkModerationNotices as notices,
  parseLinkModerationSearch,
  type LinkModerationSearch,
} from "@/lib/link-moderation";
const mocks = vi.hoisted(() => ({
  actor: "11111111-1111-4111-8111-111111111111" as string | null,
  loading: false,
  allowed: true,
  admin: true,
  list: vi.fn(),
  get: vi.fn(),
  moderate: vi.fn(),
  hidden: vi.fn(),
  restore: vi.fn(),
  block: null as null | { shouldBlockFn: () => boolean },
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
  useBlocker: (options: { shouldBlockFn: () => boolean }) => {
    mocks.block = options;
  },
}));
vi.mock("@/hooks/use-admin-access", () => ({
  useAdminAccess: () => ({
    userId: mocks.actor,
    loading: mocks.loading,
    isAdmin: !mocks.loading && mocks.allowed && mocks.admin,
    sessionVerified: !mocks.loading && mocks.allowed,
    can: () => mocks.allowed,
  }),
}));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/lib/link-moderation.functions", () => ({
  linkReportsFn: mocks.list,
  linkReportGetFn: mocks.get,
  linkModerateFn: mocks.moderate,
  hiddenLinksFn: mocks.hidden,
  linkRestoreFn: mocks.restore,
}));
import { LinkModerationPage } from "./link-moderation";
function Harness({ initial = {} }: { initial?: Partial<LinkModerationSearch> }) {
  const [search, setSearch] = useState(() =>
    parseLinkModerationSearch({ reportId: id.report, ...initial }),
  );
  return (
    <LinkModerationPage
      search={search}
      onSearch={(next) => {
        if (!mocks.block?.shouldBlockFn()) setSearch(next);
      }}
    />
  );
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((fn) => {
    resolve = fn;
  });
  return { promise, resolve };
}
const result = () => ({
  actorId: mocks.actor,
  canModerate: mocks.admin,
  item: linkReportFixture(),
  auditPage: 1,
  auditSize: 20,
});
const detail = () => within(screen.getByRole("region", { name: "링크 신고 상세" }));
async function ready() {
  await screen.findByRole("textbox", { name: "처리 사유" });
}
function fill() {
  fireEvent.change(detail().getByRole("combobox", { name: "처리" }), { target: { value: "hide" } });
  fireEvent.change(detail().getByRole("textbox", { name: "처리 사유" }), {
    target: { value: "현재 주소 검토 완료" },
  });
  fireEvent.click(detail().getByRole("checkbox"));
}
beforeEach(() => {
  mocks.actor = id.actor;
  mocks.loading = false;
  mocks.allowed = true;
  mocks.admin = true;
  mocks.block = null;
  for (const fn of [mocks.list, mocks.get, mocks.moderate, mocks.hidden, mocks.restore])
    fn.mockReset();
  mocks.list.mockImplementation(async ({ data }) => ({
    actorId: mocks.actor,
    canModerate: mocks.admin,
    items: [linkReportFixture()],
    counselors: [{ id: id.counselor, name: "합성 상담사" }],
    total: 1,
    page: data.page,
    size: 10,
  }));
  mocks.get.mockImplementation(async ({ data }) => ({
    ...result(),
    item: { ...linkReportFixture(), id: data.reportId },
    auditPage: data.auditPage,
  }));
  mocks.moderate.mockResolvedValue({
    actorId: id.actor,
    reportId: id.report,
    reportRevision: 1,
    linkId: id.link,
    linkRevision: 3,
    moderationRevision: 1,
    action: "hide",
  });
  mocks.hidden.mockImplementation(async ({ data }) => ({
    actorId: mocks.actor,
    canModerate: mocks.admin,
    items: [hiddenLinkFixture()],
    counselors: [],
    total: 1,
    page: data.page,
    size: 10,
  }));
  mocks.restore.mockResolvedValue({
    actorId: id.actor,
    linkId: id.link,
    linkRevision: 3,
    moderationRevision: 2,
    action: "restore",
  });
  vi.spyOn(window, "confirm").mockReset().mockReturnValue(true);
});
describe("admin link reports", () => {
  it("shows report snapshot and current target separately without external navigation", async () => {
    render(<Harness />);
    await ready();
    expect(
      within(screen.getByRole("region", { name: "신고 당시 링크" })).getByText(
        "https://example.invalid/old",
      ),
    ).toBeVisible();
    expect(
      within(screen.getByRole("region", { name: "현재 링크" })).getByText(
        "https://example.invalid/current",
      ),
    ).toBeVisible();
    expect(screen.queryByRole("link", { name: /example/ })).not.toBeInTheDocument();
    expect(
      detail().getByText("신고 이후 주소가 바뀌었어요. 현재 주소를 확인해 주세요."),
    ).toBeVisible();
  });
  it("submits current three revisions, reason and explicit current URL confirmation once", async () => {
    const pending = deferred<Awaited<ReturnType<typeof mocks.moderate>>>();
    mocks.moderate.mockReturnValue(pending.promise);
    render(<Harness />);
    await ready();
    expect(detail().getByRole("button", { name: "검토 완료" })).toBeDisabled();
    fill();
    expect(detail().getByText("처리할 현재 주소: https://example.invalid/current")).toBeVisible();
    fireEvent.click(detail().getByRole("button", { name: "숨기기" }));
    fireEvent.submit(detail().getByRole("textbox", { name: "처리 사유" }).closest("form")!);
    expect(mocks.moderate).toHaveBeenCalledTimes(1);
    expect(mocks.moderate.mock.calls[0][0].data).toMatchObject({
      reportId: id.report,
      reportRevision: 0,
      linkRevision: 3,
      moderationRevision: 0,
      action: "hide",
      reason: "현재 주소 검토 완료",
      confirmed: true,
    });
    await act(async () =>
      pending.resolve({ actorId: id.actor, reportId: id.report, linkId: id.link, action: "hide" }),
    );
    expect(await screen.findByText("처리 결과를 확인했어요.")).toBeVisible();
  });
  it("replays exact uncertain request, without replacing requestId or using a GET as success", async () => {
    mocks.moderate.mockRejectedValueOnce(new Error("lost private response"));
    render(<Harness />);
    await ready();
    fill();
    fireEvent.click(detail().getByRole("button", { name: "숨기기" }));
    const retry = await screen.findByRole("button", { name: "처리 결과 확인" });
    const original = structuredClone(mocks.moderate.mock.calls[0][0]);
    expect(detail().getByRole("textbox", { name: "처리 사유" })).toBeDisabled();
    fireEvent.click(detail().getByRole("button", { name: "최신 내용" }));
    expect(mocks.get).toHaveBeenCalledTimes(1);
    expect(mocks.block?.shouldBlockFn()).toBe(true);
    fireEvent.click(retry);
    await screen.findByText("처리 결과를 확인했어요.");
    expect(mocks.moderate.mock.calls[1][0]).toEqual(original);
    expect(window.sessionStorage.length).toBe(0);
  });
  it("keeps conflict draft and requires one discard confirmation before latest adoption", async () => {
    mocks.moderate.mockRejectedValue(new Error(notices.conflict));
    render(<Harness />);
    await ready();
    fill();
    fireEvent.click(detail().getByRole("button", { name: "숨기기" }));
    await screen.findByText(notices.conflict);
    expect(detail().getByRole("textbox", { name: "처리 사유" })).toHaveValue("현재 주소 검토 완료");
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    fireEvent.click(detail().getByRole("button", { name: "최신 내용" }));
    expect(mocks.get).toHaveBeenCalledTimes(1);
    expect(window.confirm).toHaveBeenCalledTimes(1);
    fireEvent.click(detail().getByRole("button", { name: "최신 내용" }));
    await waitFor(() =>
      expect(detail().getByRole("textbox", { name: "처리 사유" })).toHaveValue(""),
    );
    expect(mocks.get).toHaveBeenCalledTimes(2);
    expect(window.confirm).toHaveBeenCalledTimes(2);
  });
  it("guards filter navigation once and preserves input when canceled", async () => {
    render(<Harness />);
    await ready();
    fill();
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    fireEvent.change(screen.getByRole("textbox", { name: "검색" }), {
      target: { value: "새 조건" },
    });
    fireEvent.click(screen.getByRole("button", { name: "검색" }));
    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(detail().getByRole("textbox", { name: "처리 사유" })).toHaveValue("현재 주소 검토 완료");
    expect(mocks.list).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "검색" }));
    await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(2));
    expect(mocks.list.mock.calls[1][0].data).toMatchObject({ query: "새 조건", page: 1 });
    expect(screen.queryByRole("region", { name: "링크 신고 상세" })).not.toBeInTheDocument();
  });
  it("retains the same administrator's hidden/inert draft through recheck, discards different actor", async () => {
    const view = render(<Harness />);
    await ready();
    fill();
    const input = detail().getByRole("textbox", { name: "처리 사유" });
    input.focus();
    mocks.loading = true;
    view.rerender(<Harness />);
    expect(input).not.toBeVisible();
    expect(input.closest("[inert]")).not.toBeNull();
    expect(input).toHaveValue("현재 주소 검토 완료");
    expect(input).toBeDisabled();
    input.blur();
    mocks.loading = false;
    view.rerender(<Harness />);
    expect(input).toBeVisible();
    expect(input).toHaveValue("현재 주소 검토 완료");
    expect(input).toHaveFocus();
    mocks.actor = id.other;
    view.rerender(<Harness />);
    await waitFor(() => expect(screen.getByRole("textbox", { name: "처리 사유" })).toHaveValue(""));
    expect(input.isConnected).toBe(false);
  });
  it.each(["logout", "denied"])("discards drafts on %s", async (mode) => {
    const view = render(<Harness />);
    await ready();
    fill();
    if (mode === "logout") mocks.actor = null;
    else mocks.allowed = false;
    view.rerender(<Harness />);
    expect(screen.queryByRole("textbox", { name: "처리 사유" })).not.toBeInTheDocument();
    expect(mocks.moderate).not.toHaveBeenCalled();
  });
  it("ignores a late old-actor detail response", async () => {
    const old = deferred<ReturnType<typeof result>>();
    mocks.get.mockReturnValueOnce(old.promise);
    const view = render(<Harness />);
    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(1));
    mocks.actor = id.other;
    view.rerender(<Harness />);
    await ready();
    await act(async () =>
      old.resolve({
        ...result(),
        actorId: id.actor,
        item: { ...linkReportFixture(), detail: "다른 계정 비공개 내용" },
      }),
    );
    expect(screen.queryByText("다른 계정 비공개 내용")).not.toBeInTheDocument();
  });
  it("does not show late mutation success after logout", async () => {
    const old = deferred<unknown>();
    mocks.moderate.mockReturnValue(old.promise);
    const view = render(<Harness />);
    await ready();
    fill();
    fireEvent.click(detail().getByRole("button", { name: "숨기기" }));
    mocks.actor = null;
    view.rerender(<Harness />);
    await act(async () =>
      old.resolve({ actorId: id.actor, reportId: id.report, linkId: id.link, action: "hide" }),
    );
    expect(screen.queryByText("처리 결과를 확인했어요.")).not.toBeInTheDocument();
  });
  it("keeps ops viewer read-only and masks content on a confirmed API denial", async () => {
    mocks.admin = false;
    const view = render(<Harness />);
    await screen.findByRole("region", { name: "현재 링크" });
    expect(screen.queryByRole("textbox", { name: "처리 사유" })).not.toBeInTheDocument();
    expect(mocks.moderate).not.toHaveBeenCalled();
    view.unmount();
    mocks.admin = true;
    mocks.get.mockRejectedValue(new Error(notices.forbidden));
    render(<Harness />);
    await screen.findByText("신고를 열람할 권한이 없습니다.");
    expect(screen.queryByText("합성 신고 내용입니다")).not.toBeInTheDocument();
  });
  it("does not allow restore/hide on a deleted or inactive link", async () => {
    const row = linkReportFixture();
    row.current.deleted = true;
    mocks.get.mockResolvedValue({ ...result(), item: row });
    render(<Harness />);
    await ready();
    expect(detail().getByRole("option", { name: "숨기기" })).toBeDisabled();
    expect(detail().getByRole("option", { name: "숨김 해제" })).toBeDisabled();
    expect(detail().getByRole("option", { name: "검토 완료" })).not.toBeDisabled();
  });
  it("loads full report audit by its independent page and shows actual decision URL", async () => {
    const row = linkReportFixture();
    row.audit = [
      {
        id: id.audit,
        action: "hide",
        reason: "과거 결정 사유입니다",
        label: "실제 결정 링크",
        url: "https://example.invalid/decision",
        createdAt: row.createdAt,
        reportRevision: 1,
        linkRevision: 3,
        moderationRevision: 1,
      },
    ];
    row.auditTotal = 21;
    mocks.get.mockImplementation(async ({ data }) => ({
      ...result(),
      item: row,
      auditPage: data.auditPage,
    }));
    render(<Harness />);
    await ready();
    const history = within(screen.getByRole("region", { name: "링크 처리 이력" }));
    expect(history.getByText("https://example.invalid/decision")).toBeVisible();
    fireEvent.click(history.getByRole("button", { name: "다음" }));
    await waitFor(() =>
      expect(mocks.get).toHaveBeenLastCalledWith({ data: { reportId: id.report, auditPage: 2 } }),
    );
    expect(mocks.list).toHaveBeenCalledTimes(1);
  });
  it("preserves draft on latest read failure and does not silently allow stale writes", async () => {
    render(<Harness />);
    await ready();
    fill();
    mocks.get.mockRejectedValueOnce(new Error("network"));
    fireEvent.click(detail().getByRole("button", { name: "최신 내용" }));
    await screen.findByText("신고 내용을 불러오지 못했어요. 다시 시도해 주세요.");
    expect(detail().getByRole("textbox", { name: "처리 사유" })).toHaveValue("현재 주소 검토 완료");
    expect(detail().getByRole("textbox", { name: "처리 사유" })).toBeDisabled();
    expect(mocks.moderate).not.toHaveBeenCalled();
  });
});
describe("hidden links recovery", () => {
  it("restores the active hidden link independently of old deleted reports", async () => {
    render(<Harness initial={{ view: "hidden", reportId: null, linkId: id.link }} />);
    const reason = await screen.findByRole("textbox", { name: "복구 사유" });
    fireEvent.change(reason, { target: { value: "현재 링크 복구 확인" } });
    fireEvent.click(screen.getByRole("checkbox"));
    mocks.hidden.mockResolvedValueOnce({
      actorId: id.actor,
      canModerate: true,
      items: [],
      counselors: [],
      total: 0,
      page: 1,
      size: 10,
    });
    fireEvent.click(screen.getByRole("button", { name: "숨김 해제" }));
    await screen.findByText("숨긴 링크 0개");
    expect(mocks.restore).toHaveBeenCalledTimes(1);
    expect(mocks.restore.mock.calls[0][0].data).toMatchObject({
      linkId: id.link,
      linkRevision: 3,
      moderationRevision: 1,
      reason: "현재 링크 복구 확인",
      confirmed: true,
    });
    expect(mocks.moderate).not.toHaveBeenCalled();
  });
  it("retries exactly after uncertain restore, with no report resolution or new request", async () => {
    mocks.restore.mockRejectedValueOnce(new Error("lost"));
    render(<Harness initial={{ view: "hidden", reportId: null, linkId: id.link }} />);
    fireEvent.change(await screen.findByRole("textbox", { name: "복구 사유" }), {
      target: { value: "현재 링크 복구 확인" },
    });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "숨김 해제" }));
    fireEvent.click(await screen.findByRole("button", { name: "처리 결과 확인" }));
    await waitFor(() => expect(mocks.restore).toHaveBeenCalledTimes(2));
    expect(mocks.restore.mock.calls[1]).toEqual(mocks.restore.mock.calls[0]);
    expect(mocks.moderate).not.toHaveBeenCalled();
  });
  it("shows but cannot restore an inactive counselor's hidden link", async () => {
    mocks.hidden.mockResolvedValue({
      actorId: id.actor,
      canModerate: true,
      items: [{ ...hiddenLinkFixture(), counselorActive: false }],
      counselors: [],
      total: 1,
      page: 1,
      size: 10,
    });
    render(<Harness initial={{ view: "hidden", reportId: null, linkId: id.link }} />);
    expect(await screen.findByRole("textbox", { name: "복구 사유" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "숨김 해제" })).toBeDisabled();
    expect(mocks.restore).not.toHaveBeenCalled();
  });
});
