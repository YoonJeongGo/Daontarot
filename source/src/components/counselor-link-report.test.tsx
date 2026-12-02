import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { CatalogBlogLink } from "@/lib/catalog.types";
import { linkModerationNotices } from "@/lib/link-moderation";
type Guard = { shouldBlockFn: () => boolean; enableBeforeUnload: () => boolean; disabled: boolean };
const m = vi.hoisted(() => ({
  user: { id: "10000000-0000-4000-8000-000000000001" } as { id: string } | null,
  loading: false,
  report: vi.fn(),
  mine: vi.fn(),
  profile: vi.fn(),
  guard: null as Guard | null,
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    search,
    children,
  }: {
    to: string;
    search: Record<string, string>;
    children: ReactNode;
  }) => <a href={to + "?" + new URLSearchParams(search)}>{children}</a>,
  useBlocker: (guard: Guard) => {
    m.guard = guard;
  },
}));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: m.user, loading: m.loading }) }));
vi.mock("@/lib/link-moderation.functions", () => ({
  linkReportFn: m.report,
  linkMyReportsFn: m.mine,
}));
vi.mock("@/lib/catalog.functions", () => ({ getCounselorProfileFn: m.profile }));
import { CounselorExternalLinks } from "./counselor-link-report";
const actor = "10000000-0000-4000-8000-000000000001",
  counselor = "20000000-0000-4000-8000-000000000001";
const links: CatalogBlogLink[] = [
  {
    id: "30000000-0000-4000-8000-000000000001",
    revision: 2,
    label: "같은 제목",
    url: "https://example.invalid/a",
  },
  {
    id: "30000000-0000-4000-8000-000000000002",
    revision: 4,
    label: "같은 제목",
    url: "https://example.invalid/a",
  },
];
const receipt = (index = 0) => ({
  actorId: actor,
  reportId: "40000000-0000-4000-8000-000000000001",
  linkId: links[index].id,
  linkRevision: links[index].revision,
  status: "open" as const,
  reportRevision: 1,
  duplicate: false,
});
const own = {
  id: "40000000-0000-4000-8000-000000000001",
  linkId: links[0].id,
  counselorId: counselor,
  linkRevision: 2,
  label: "신고 당시 이름",
  url: "https://example.invalid/original",
  reason: "other" as const,
  detail: "이전 접수 상세입니다",
  status: "open" as const,
  resolution: null,
  revision: 1,
  createdAt: "2026-11-03T00:00:00Z",
  updatedAt: "2026-11-03T00:00:00Z",
};
function defer<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function view(props = {}) {
  return <CounselorExternalLinks counselorId={counselor} links={links} {...props} />;
}
async function open(index = 0) {
  fireEvent.click(screen.getAllByRole("button", { name: "링크 신고" })[index]);
  return screen.findByRole("textbox", { name: "신고 내용" });
}
beforeEach(() => {
  vi.resetAllMocks();
  m.user = { id: actor };
  m.loading = false;
  m.guard = null;
  m.mine.mockResolvedValue({ actorId: actor, items: [], total: 0, page: 1, size: 10 });
  m.report.mockResolvedValue(receipt());
  m.profile.mockResolvedValue({ id: counselor, blogLinks: links });
  vi.spyOn(window, "confirm").mockReturnValue(false);
});
describe("customer reports an exact registered link", () => {
  it("keeps safe external anchors and directs a guest back to the exact link without visiting it", () => {
    m.user = null;
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    render(view());
    expect(screen.getAllByRole("link", { name: "같은 제목 (새 창)" })[0]).toHaveAttribute(
      "rel",
      "noopener noreferrer",
    );
    const redirect = new URL(
      screen.getAllByRole("link", { name: "링크 신고" })[1].getAttribute("href")!,
      window.location.origin,
    ).searchParams.get("redirectTo");
    expect(redirect).toBe(`/counselors/${counselor}?reportLink=${links[1].id}&reportRevision=4`);
    expect(fetch).not.toHaveBeenCalled();
    expect(m.report).not.toHaveBeenCalled();
  });
  it("uses stable identity with duplicate names/URLs, sends no client URL and reads the owned receipt", async () => {
    m.report.mockResolvedValue(receipt(1));
    render(view());
    const input = await open(1);
    fireEvent.change(input, { target: { value: "  확인이 필요한 링크입니다  " } });
    fireEvent.click(screen.getByRole("button", { name: "신고 접수" }));
    await screen.findByText("신고를 접수했어요. 검토 결과를 여기서 확인할 수 있어요.");
    expect(m.report).toHaveBeenCalledTimes(1);
    expect(m.report.mock.calls[0][0].data).toEqual({
      linkId: links[1].id,
      linkRevision: 4,
      reason: "other",
      detail: "확인이 필요한 링크입니다",
      requestId: expect.any(String),
    });
    await waitFor(() =>
      expect(m.mine).toHaveBeenLastCalledWith({
        data: { counselorId: counselor, linkId: links[1].id, page: 1 },
      }),
    );
  });
  it("reuses the frozen exact request after a lost response and blocks target/cancel/route changes", async () => {
    m.report.mockRejectedValueOnce(Error("transport"));
    const { rerender } = render(view());
    const input = await open();
    fireEvent.change(input, { target: { value: "응답 확인이 필요한 내용" } });
    fireEvent.click(screen.getByRole("button", { name: "신고 접수" }));
    const retry = await screen.findByRole("button", { name: "접수 결과 확인" });
    expect(input).toBeDisabled();
    expect(screen.getByRole("button", { name: "닫기" })).toBeDisabled();
    expect(m.guard?.shouldBlockFn()).toBe(true);
    const first = structuredClone(m.report.mock.calls[0][0]);
    rerender(view({ links: [], ready: false }));
    fireEvent.click(retry);
    await screen.findByText("신고를 접수했어요. 검토 결과를 여기서 확인할 수 있어요.");
    expect(m.report.mock.calls[1][0]).toEqual(first);
    expect(m.report).toHaveBeenCalledTimes(2);
  });
  it("keeps the original receipt text for a duplicate, not the new attempt's reason", async () => {
    m.report.mockResolvedValue({ ...receipt(), duplicate: true });
    m.mine.mockResolvedValue({ actorId: actor, items: [own], total: 1, page: 1, size: 10 });
    render(view());
    const input = await open();
    fireEvent.change(input, { target: { value: "다르게 작성한 이번 신고 내용" } });
    fireEvent.click(screen.getByRole("button", { name: "신고 접수" }));
    await screen.findByText("이미 접수한 신고가 있어요. 기존 접수 내용을 확인해 주세요.");
    expect(screen.getByText("이전 접수 상세입니다")).toBeVisible();
    expect(screen.queryByText("다르게 작성한 이번 신고 내용")).not.toBeInTheDocument();
  });
  it("does not turn an acknowledged report into a failed write when the receipt read fails", async () => {
    render(view());
    const input = await open();
    await screen.findByText("접수한 신고가 없습니다.");
    m.mine.mockRejectedValue(Error("read failure"));
    fireEvent.change(input, { target: { value: "접수 확인 후 읽기 실패" } });
    fireEvent.click(screen.getByRole("button", { name: "신고 접수" }));
    await screen.findByText("신고를 접수했어요. 검토 결과를 여기서 확인할 수 있어요.");
    await screen.findByText("접수 내역을 불러오지 못했습니다. 다시 확인해 주세요.");
    expect(screen.queryByRole("button", { name: "접수 결과 확인" })).not.toBeInTheDocument();
    expect(m.report).toHaveBeenCalledTimes(1);
  });
  it("preserves the selected draft during public rereads and requires explicit adoption of a new version", async () => {
    const reload = vi.fn();
    const { rerender } = render(view({ reload }));
    const input = await open();
    fireEvent.change(input, { target: { value: "링크 변경 전 작성한 내용" } });
    rerender(view({ ready: false, links: [], reload }));
    expect(input).toHaveValue("링크 변경 전 작성한 내용");
    expect(screen.queryByText(links[0].url)).not.toBeInTheDocument();
    const newer = [{ ...links[0], label: "변경된 이름", revision: 3 }, links[1]];
    rerender(view({ links: newer, reload }));
    expect(screen.getByRole("button", { name: "신고 접수" })).toBeDisabled();
    m.profile.mockResolvedValue({ id: counselor, blogLinks: newer });
    fireEvent.click(screen.getByRole("button", { name: "최신 링크" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "신고 접수" })).toBeEnabled());
    expect(input).toHaveValue("링크 변경 전 작성한 내용");
    m.report.mockResolvedValue({ ...receipt(), linkRevision: 3 });
    fireEvent.click(screen.getByRole("button", { name: "신고 접수" }));
    await waitFor(() => expect(m.report).toHaveBeenCalledTimes(1));
    expect(m.report.mock.calls[0][0].data.linkRevision).toBe(3);
  });
  it("keeps input on a confirmed conflict without inventing a same-version success", async () => {
    m.report.mockRejectedValue(Error(linkModerationNotices.conflict));
    render(view());
    const input = await open();
    fireEvent.change(input, { target: { value: "충돌에도 유지할 신고 내용" } });
    fireEvent.click(screen.getByRole("button", { name: "신고 접수" }));
    await screen.findByText(linkModerationNotices.conflict);
    expect(input).toHaveValue("충돌에도 유지할 신고 내용");
    expect(screen.getByRole("button", { name: "신고 접수" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "접수 결과 확인" })).not.toBeInTheDocument();
  });
  it("does not choose another same-named item when a target disappears", async () => {
    const { rerender } = render(view());
    const input = await open();
    fireEvent.change(input, { target: { value: "삭제 후 유지할 신고 내용" } });
    rerender(view({ links: [links[1]] }));
    expect(input).toHaveValue("삭제 후 유지할 신고 내용");
    expect(screen.getByRole("button", { name: "신고 접수" })).toBeDisabled();
    expect(m.report).not.toHaveBeenCalled();
  });
  it("keeps target and cursor on dismissed transitions and clears only on explicit discard", async () => {
    render(view());
    const input = await open();
    fireEvent.change(input, { target: { value: "이 대상에 남길 내용" } });
    (input as HTMLTextAreaElement).setSelectionRange(2, 4);
    fireEvent.select(input);
    fireEvent.click(screen.getAllByRole("button", { name: "링크 신고" })[1]);
    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(input).toHaveValue("이 대상에 남길 내용");
    expect(input).toHaveFocus();
    expect((input as HTMLTextAreaElement).selectionStart).toBe(2);
    vi.mocked(window.confirm).mockReturnValue(true);
    fireEvent.click(screen.getAllByRole("button", { name: "링크 신고" })[1]);
    expect(input).toHaveValue("");
    await waitFor(() =>
      expect(m.mine).toHaveBeenLastCalledWith({
        data: { counselorId: counselor, linkId: links[1].id, page: 1 },
      }),
    );
  });
  it("blocks duplicate submissions while pending and ignores a late old-account receipt", async () => {
    const pending = defer<ReturnType<typeof receipt>>();
    m.report.mockReturnValue(pending.promise);
    const { rerender } = render(view());
    const input = await open();
    fireEvent.change(input, { target: { value: "계정 전환 전에 접수한 내용" } });
    fireEvent.click(screen.getByRole("button", { name: "신고 접수" }));
    await waitFor(() => expect(m.report).toHaveBeenCalledTimes(1));
    expect(screen.getAllByRole("button", { name: "링크 신고" })[1]).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "신고 접수" }));
    expect(m.report).toHaveBeenCalledTimes(1);
    m.user = { id: "10000000-0000-4000-8000-000000000002" };
    rerender(view());
    await act(async () => pending.resolve(receipt()));
    expect(screen.queryByDisplayValue("계정 전환 전에 접수한 내용")).not.toBeInTheDocument();
    expect(
      screen.queryByText("신고를 접수했어요. 검토 결과를 여기서 확인할 수 있어요."),
    ).not.toBeInTheDocument();
  });
  it("masks same-account revalidation without discarding the draft, but logout discards it", async () => {
    const { rerender } = render(view());
    const input = await open();
    fireEvent.change(input, { target: { value: "같은 계정 재확인 중 보존" } });
    m.loading = true;
    rerender(view());
    expect(input).not.toBeVisible();
    m.loading = false;
    rerender(view());
    expect(input).toHaveValue("같은 계정 재확인 중 보존");
    m.user = null;
    rerender(view());
    expect(screen.queryByDisplayValue("같은 계정 재확인 중 보존")).not.toBeInTheDocument();
  });
  it("purges a definitively denied report and does not leak its reason into another scope", async () => {
    m.report.mockRejectedValue(Error(linkModerationNotices.forbidden));
    render(view());
    const input = await open();
    fireEvent.change(input, { target: { value: "비공개 입력을 폐기합니다" } });
    fireEvent.click(screen.getByRole("button", { name: "신고 접수" }));
    await screen.findByText(linkModerationNotices.forbidden);
    expect(screen.queryByDisplayValue("비공개 입력을 폐기합니다")).not.toBeInTheDocument();
    expect(m.guard?.disabled).toBe(true);
  });
  it("restores an exact returned target and only displays the caller's submitted history", async () => {
    m.mine.mockResolvedValue({ actorId: actor, items: [own], total: 1, page: 1, size: 10 });
    render(view({ requested: { reportLink: links[0].id, reportRevision: 2 } }));
    await screen.findByText("이전 접수 상세입니다");
    expect(
      within(screen.getByRole("region", { name: "내 신고 접수" })).getByText("신고 당시 이름"),
    ).toBeVisible();
    expect(m.mine).toHaveBeenCalledWith({
      data: { counselorId: counselor, linkId: links[0].id, page: 1 },
    });
  });
  it("shows a keep resolution as reviewed without claiming a hidden or absent link is public", async () => {
    m.mine.mockResolvedValue({
      actorId: actor,
      items: [{ ...own, status: "resolved", resolution: "keep" }],
      total: 1,
      page: 1,
      size: 10,
    });
    render(view({ links: [], requested: { reportLink: links[0].id, reportRevision: 2 } }));
    await screen.findByText("이전 접수 상세입니다");
    const received = within(screen.getByRole("region", { name: "내 신고 접수" }));
    expect(
      received.getAllByText("검토 완료").every((node) => node.textContent === "검토 완료"),
    ).toBe(true);
    expect(received.queryByText("공개 유지")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "같은 제목 (새 창)" })).not.toBeInTheDocument();
    expect(m.report).not.toHaveBeenCalled();
  });
});
