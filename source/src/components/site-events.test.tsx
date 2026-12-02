import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SiteEvent } from "@/lib/site-events";
const mock = vi.hoisted(() => ({
  owner: null as string | null,
  loading: false,
  admin: false,
  list: vi.fn(),
  get: vi.fn(),
  adminList: vi.fn(),
  adminGet: vi.fn(),
  save: vi.fn(),
  publish: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({ user: mock.owner ? { id: mock.owner } : null, loading: mock.loading }),
}));
vi.mock("@/hooks/use-admin-access", () => ({
  useAdminAccess: () => ({ userId: mock.owner, isAdmin: mock.admin, loading: mock.loading }),
}));
vi.mock("./site-header", () => ({ SiteHeader: () => null }));
vi.mock("./site-footer", () => ({ SiteFooter: () => null }));
vi.mock("./event-invites", () => ({ EventInvitePanel: () => null }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    params,
    search,
    children,
    className,
  }: {
    to: string;
    params?: Record<string, string>;
    search?: Record<string, string | number>;
    children?: import("react").ReactNode;
    className?: string;
  }) => {
    const target = params ? to.replace(/\$([a-zA-Z]+)/g, (_, key: string) => params[key]) : to;
    return (
      <a
        className={className}
        href={
          target +
          (search
            ? "?" + new URLSearchParams(Object.entries(search).map(([k, v]) => [k, String(v)]))
            : "")
        }
      >
        {children}
      </a>
    );
  },
}));
vi.mock("@/lib/site-events.functions", () => ({
  siteEventListFn: mock.list,
  siteEventGetFn: mock.get,
  siteEventAdminListFn: mock.adminList,
  siteEventAdminGetFn: mock.adminGet,
  siteEventSaveFn: mock.save,
  siteEventPublishFn: mock.publish,
}));
import { SiteEventsPage, SiteEventDetailPage, AdminSiteEventsPage } from "./site-events";
const id = "10000000-0000-4000-8000-000000000001",
  owner = "10000000-0000-4000-8000-000000000002";
const search = { phase: "ongoing" as const, query: "별빛", page: 2 };
const item: SiteEvent = {
  id,
  title: "별빛 행사",
  summary: "짧은 소개",
  body: "공개 행사 본문",
  terms: "실제 보상 없음",
  imageKey: "stars",
  startsAt: "2026-01-01T00:00:00Z",
  endsAt: "2099-01-01T00:00:00Z",
  trialOnly: true,
  phase: "ongoing",
  published: true,
  publishedAt: "2026-01-01T00:00:00Z",
  revision: 1,
  publicationRevision: 1,
};
beforeEach(() => {
  vi.clearAllMocks();
  mock.owner = null;
  mock.loading = false;
  mock.admin = false;
  mock.list.mockResolvedValue({
    items: [item, { ...item, id: "20000000-0000-4000-8000-000000000001", title: "두 번째 행사" }],
    total: 22,
    page: 2,
    size: 20,
  });
  mock.get.mockResolvedValue({ event: item, history: [] });
  mock.adminList.mockResolvedValue({ items: [], total: 0, page: 1, size: 20 });
});
describe("event public discovery and guarded editorial flow", () => {
  it("shows all returned cards and carries list conditions through detail links", async () => {
    render(<SiteEventsPage search={search} onSearch={vi.fn()} />);
    const link = await screen.findByRole("link", { name: /별빛 행사/ });
    expect(link).toHaveAttribute(
      "href",
      `/events/${id}?phase=ongoing&query=%EB%B3%84%EB%B9%9B&page=2`,
    );
    expect(screen.getByRole("link", { name: /두 번째 행사/ })).toBeInTheDocument();
    expect(mock.list).toHaveBeenCalledWith({ data: search });
  });
  it("resets page when filters change and uses server page clamp without fake empty results", async () => {
    const onSearch = vi.fn();
    render(<SiteEventsPage search={search} onSearch={onSearch} />);
    await screen.findByText("별빛 행사");
    fireEvent.change(screen.getByLabelText("진행 상태"), { target: { value: "ended" } });
    expect(onSearch).toHaveBeenCalledWith({ ...search, phase: "ended", page: 1 });
  });
  it("preserves return state and does not mislabel auth initialization as guest", async () => {
    mock.loading = true;
    const view = render(<SiteEventDetailPage eventId={id} search={search} />);
    await screen.findByText("공개 행사 본문");
    expect(screen.queryByText("로그인하고 링크 복사")).not.toBeInTheDocument();
    mock.loading = false;
    view.rerender(<SiteEventDetailPage eventId={id} search={search} />);
    const href = screen.getByRole("link", { name: "로그인하고 링크 복사" }).getAttribute("href")!;
    expect(new URL(href, "https://local.invalid").searchParams.get("redirectTo")).toBe(
      `/events/${id}?phase=ongoing&query=%EB%B3%84%EB%B9%9B&page=2`,
    );
    expect(screen.getByRole("link", { name: "다른 이벤트 보기" })).toHaveAttribute(
      "href",
      "/events?phase=ongoing&query=%EB%B3%84%EB%B9%9B&page=2",
    );
  });
  it("handles clipboard denial without claiming sharing or rewards", async () => {
    mock.owner = owner;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(Error("Denied")) },
    });
    render(<SiteEventDetailPage eventId={id} search={search} />);
    fireEvent.click(await screen.findByRole("button", { name: "링크 복사" }));
    expect(await screen.findByLabelText("공개 이벤트 링크")).toHaveValue(
      `${window.location.origin}/events/${id}`,
    );
    expect(screen.getByRole("status")).toHaveTextContent("링크를 선택해 복사");
    expect(mock.save).not.toHaveBeenCalled();
    expect(mock.publish).not.toHaveBeenCalled();
  });
  it("rechecks publication and copies only the canonical event ID, preserving list state separately", async () => {
    mock.owner = owner;
    const copy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: copy },
    });
    render(
      <SiteEventDetailPage
        eventId={id}
        search={{
          ...search,
          query: "access_token=private&redirectTo=https://other.invalid",
          invite: "a".repeat(32),
        }}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "링크 복사" }));
    await screen.findByText("링크를 복사했어요.");
    expect(mock.get).toHaveBeenCalledTimes(2);
    expect(copy).toHaveBeenCalledExactlyOnceWith(`${window.location.origin}/events/${id}`);
    expect(mock.save).not.toHaveBeenCalled();
    expect(mock.publish).not.toHaveBeenCalled();
  });
  it("refuses a withdrawn event from a still-open page", async () => {
    mock.owner = owner;
    const copy = vi.fn();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: copy },
    });
    mock.get.mockResolvedValueOnce({ event: item }).mockRejectedValueOnce(Error("EVENT_NOT_FOUND"));
    render(<SiteEventDetailPage eventId={id} search={search} />);
    fireEvent.click(await screen.findByRole("button", { name: "링크 복사" }));
    await screen.findByText("지금은 공유할 수 없어요.");
    expect(copy).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("공개 이벤트 링크")).not.toBeInTheDocument();
  });
  it("does not copy a delayed preflight after switching accounts", async () => {
    mock.owner = owner;
    const copy = vi.fn();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: copy },
    });
    const view = render(<SiteEventDetailPage eventId={id} search={search} />);
    const button = await screen.findByRole("button", { name: "링크 복사" });
    let finish!: (data: { event: SiteEvent }) => void;
    mock.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    fireEvent.click(button);
    mock.owner = "20000000-0000-4000-8000-000000000002";
    view.rerender(<SiteEventDetailPage eventId={id} search={search} />);
    await act(async () => finish({ event: item }));
    expect(copy).not.toHaveBeenCalled();
    expect(screen.queryByText("링크를 복사했어요.")).not.toBeInTheDocument();
  });
  it("does not request private editorial data for non-admin callers", () => {
    mock.owner = owner;
    render(<AdminSiteEventsPage />);
    expect(screen.getByRole("alert")).toHaveTextContent("관리자만");
    expect(mock.adminList).not.toHaveBeenCalled();
    expect(mock.adminGet).not.toHaveBeenCalled();
  });
  it("retains editable input on save failure and never publishes an unsaved draft", async () => {
    mock.owner = owner;
    mock.admin = true;
    mock.save.mockRejectedValue(Error("요청을 처리하지 못했습니다."));
    render(<AdminSiteEventsPage />);
    await screen.findByRole("button", { name: "저장" });
    for (const [name, value] of [
      ["제목", "실패 뒤 보존할 제목"],
      ["짧은 소개", "소개"],
      ["본문", "본문"],
      ["유의사항", "유의사항"],
      ["시작 시각", "2026-01-01T00:00"],
      ["종료 시각", "2027-01-01T00:00"],
      ["변경 사유", "합성 작성"],
    ])
      fireEvent.change(screen.getByLabelText(name), { target: { value } });
    fireEvent.click(screen.getByRole("button", { name: "저장" }));
    await waitFor(() => expect(mock.save).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole("alert")).toHaveTextContent("처리하지 못했습니다");
    expect(screen.getByLabelText("제목")).toHaveValue("실패 뒤 보존할 제목");
    expect(mock.publish).not.toHaveBeenCalled();
    expect(mock.save.mock.calls[0][0].data).toMatchObject({
      id: null,
      revision: 0,
      imageKey: "stars",
    });
  });
  it("keeps unsaved edits on focus and blocks publishing until they are saved", async () => {
    mock.owner = owner;
    mock.admin = true;
    mock.adminList.mockResolvedValue({ items: [item], total: 1, page: 1, size: 20 });
    mock.adminGet.mockResolvedValue({ event: item, history: [] });
    render(<AdminSiteEventsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "별빛 행사" }));
    await screen.findByRole("heading", { name: "이벤트 수정" });
    fireEvent.change(screen.getByLabelText("제목"), {
      target: { value: "아직 저장하지 않은 제목" },
    });
    fireEvent.change(screen.getByLabelText("변경 사유"), { target: { value: "수정" } });
    fireEvent.focus(window);
    expect(screen.getByRole("button", { name: "게시" })).toBeDisabled();
    expect(screen.getByLabelText("제목")).toHaveValue("아직 저장하지 않은 제목");
    expect(mock.publish).not.toHaveBeenCalled();
  });
});
