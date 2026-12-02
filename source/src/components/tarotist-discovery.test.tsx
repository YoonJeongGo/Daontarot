import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Discovery } from "@/lib/community-types";

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  hash: "",
  user: null as { id: string } | null,
  play: vi.fn(),
}));
vi.mock("@/lib/play.functions", () => ({ playCatalogFn: mocks.play }));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: mocks.user, loading: false }) }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => options,
  useRouterState: ({ select }: { select: (state: { location: { hash: string } }) => unknown }) =>
    select({ location: { hash: mocks.hash } }),
  Link: ({
    to,
    params,
    search,
    hash,
    children,
    ...props
  }: {
    to: string;
    params?: Record<string, string>;
    search?: Record<string, unknown>;
    hash?: string;
    children?: ReactNode;
  }) => {
    const pathname = Object.entries(params ?? {}).reduce(
      (url, [key, value]) => url.replace(`$${key}`, value),
      to,
    );
    const query = new URLSearchParams(
      Object.entries(search ?? {}).map(([key, value]) => [key, String(value)]),
    ).toString();
    return (
      <a {...props} href={pathname + (query ? `?${query}` : "") + (hash ? `#${hash}` : "")}>
        {children}
      </a>
    );
  },
}));
vi.mock("@/lib/community.functions", () => ({ getTarotistDiscoveryFn: mocks.load }));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/components/site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@/components/counselor-library", () => ({ CounselorLibrary: () => null }));
vi.mock("@/components/review-highlights", () => ({ ReviewHighlights: () => null }));
import { TarotistDiscovery } from "./tarotist-discovery";
import { HomePage } from "@/routes/index";

const id = "20000000-0000-4000-8000-000000000001";
const otherId = "20000000-0000-4000-8000-000000000002";
function snapshot(): Discovery {
  const counselor = {
    tarotistId: id,
    name: "합성 상담사",
    specialty: "진로",
    photoUrl: null,
    presence: "online" as const,
    rank: 1,
  };
  return {
    presence: [{ ...counselor, rank: undefined }],
    hot: { items: [counselor], generatedAt: "2026-11-02T00:00:00Z", stale: false, error: null },
    top: { items: [counselor], generatedAt: "2026-11-02T00:00:00Z", stale: false, error: null },
    policy: {
      version: "test-policy",
      hotDays: 7,
      hotMinCustomers: 3,
      hotRefreshSeconds: 300,
      topRefreshSeconds: 86400,
      priorWeight: 5,
      topMinCustomers: 3,
      refreshMode: "on-read",
    },
  };
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.hash = "";
  mocks.user = null;
  mocks.play.mockResolvedValue({ items: [] });
  mocks.load.mockResolvedValue(snapshot());
});
afterEach(() => vi.restoreAllMocks());

describe("home existing rankings navigation with mocked public snapshots", () => {
  it("opens only the published relationship item from home, using its current title and introduction", async () => {
    const item = {
      key: "relationship",
      engine: "choice",
      title: "마음 한 걸음",
      introduction: "나의 관계 정리",
    };
    mocks.play.mockResolvedValue({ items: [item] });
    const home = render(<HomePage />);
    const link = await screen.findByRole("link", { name: "마음 한 걸음 시작하기" });
    expect(link).toHaveAttribute("href", "/login?redirectTo=%2Fplay%2Frelationship%3Ffrom%3Dhome");
    expect(screen.getByText(item.introduction)).toBeInTheDocument();
    mocks.user = { id: "member" };
    home.rerender(<HomePage />);
    expect(screen.getByRole("link", { name: "마음 한 걸음 시작하기" })).toHaveAttribute(
      "href",
      "/play/relationship?from=home",
    );
    mocks.play.mockResolvedValue({ items: [] });
    fireEvent.focus(window);
    await waitFor(() =>
      expect(screen.queryByRole("link", { name: "마음 한 걸음 시작하기" })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("link", { name: "다온 놀이터" })).toHaveAttribute("href", "/play");
  });
  it("shows the read-time vacation in all three groups while preserving rank-specific return links", async () => {
    const data = snapshot();
    const vacation = {
      state: "active" as const,
      startsAt: "2026-11-06T00:00:00Z",
      endsAt: "2026-11-06T01:00:00Z",
      asOf: "2026-11-06T00:30:00Z",
      nextBoundary: "2026-11-06T01:00:00Z",
    };
    for (const item of [...data.presence, ...data.hot.items, ...data.top.items])
      item.vacation = vacation;
    mocks.load.mockResolvedValue(data);
    render(<TarotistDiscovery />);
    expect(await screen.findAllByText("휴가 중")).toHaveLength(3);
    const hot = screen.getByRole("region", { name: "최근 7일 HOT 선생님" });
    const top = screen.getByRole("region", { name: "전체 TOP 선생님" });
    expect(within(hot).getByRole("link", { name: "휴가 일정 보기" })).toHaveAttribute(
      "href",
      `/counselors/${id}?homeRank=hot#vacation`,
    );
    expect(within(top).getByRole("link", { name: "휴가 일정 보기" })).toHaveAttribute(
      "href",
      `/counselors/${id}?homeRank=top#vacation`,
    );
    expect(mocks.load).toHaveBeenCalledTimes(1);
  });
  it("links the home shortcut to the existing ranked area and preserves HOT/TOP identity", async () => {
    render(<HomePage />);
    expect(screen.getByRole("link", { name: "인기 선생님" })).toHaveAttribute(
      "href",
      "/#home-rankings",
    );
    const hot = await screen.findByRole("region", { name: "최근 7일 HOT 선생님" });
    const top = screen.getByRole("region", { name: "전체 TOP 선생님" });
    expect(screen.getByRole("region", { name: "인기 선생님" }).id).toBe("home-rankings");
    expect(within(hot).getByRole("link", { name: "선생님 소개 보기" })).toHaveAttribute(
      "href",
      `/counselors/${id}?homeRank=hot`,
    );
    expect(within(top).getByRole("link", { name: "선생님 소개 보기" })).toHaveAttribute(
      "href",
      `/counselors/${id}?homeRank=top`,
    );
    expect(document.querySelectorAll(`#home-ranking-hot-${id}`)).toHaveLength(1);
    expect(document.querySelectorAll(`#home-ranking-top-${id}`)).toHaveLength(1);
    expect(
      screen
        .getAllByRole("link", { name: "선생님 소개 보기" })
        .some((link) => link.getAttribute("href") === `/counselors/${id}`),
    ).toBe(true);
    expect(mocks.load).toHaveBeenCalledWith();
  });
  it("waits for the snapshot, restores the card once and does not move it again on refresh", async () => {
    let resolve!: (value: Discovery) => void;
    mocks.hash = `home-ranking-top-${id}`;
    mocks.load.mockReturnValueOnce(
      new Promise<Discovery>((done) => {
        resolve = done;
      }),
    );
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    const { rerender } = render(<TarotistDiscovery />);
    expect(screen.getByRole("status")).toBeVisible();
    expect(scroll).not.toHaveBeenCalled();
    await waitFor(() => expect(mocks.load).toHaveBeenCalledOnce());
    await act(async () => resolve(snapshot()));
    expect(scroll).toHaveBeenCalledOnce();
    expect(scroll.mock.contexts[0]).toBe(document.getElementById(`home-ranking-top-${id}`));
    expect(document.activeElement).toBe(document.getElementById(`home-ranking-top-${id}`));
    let refresh!: (value: Discovery) => void;
    mocks.load.mockReturnValueOnce(
      new Promise<Discovery>((done) => {
        refresh = done;
      }),
    );
    fireEvent.focus(window);
    await waitFor(() => expect(mocks.load).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("region", { name: "전체 TOP 선생님" })).toBeVisible();
    expect(document.activeElement).toBe(document.getElementById(`home-ranking-top-${id}`));
    await act(async () => refresh(snapshot()));
    await screen.findByRole("region", { name: "전체 TOP 선생님" });
    expect(scroll).toHaveBeenCalledOnce();
    mocks.hash = `home-ranking-hot-${id}`;
    rerender(<TarotistDiscovery />);
    expect(scroll).toHaveBeenCalledTimes(2);
    expect(scroll.mock.contexts[1]).toBe(document.getElementById(`home-ranking-hot-${id}`));
  });
  it("restores an explicitly reselected same-URL shortcut without stealing focus on refresh", async () => {
    const originalUrl = window.location.href;
    window.history.replaceState(null, "", "/#home-rankings");
    mocks.hash = "home-rankings";
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    try {
      render(<HomePage />);
      await screen.findByRole("region", { name: "최근 7일 HOT 선생님" });
      const target = screen.getByRole("region", { name: "인기 선생님" });
      const shortcut = screen.getByRole("link", { name: "인기 선생님" });
      // Snapshot DOM presence precedes the passive focus-restoration effect.
      await waitFor(() => {
        expect(target).toHaveFocus();
        expect(scroll).toHaveBeenCalledOnce();
      });
      shortcut.focus();
      expect(fireEvent.click(shortcut, { button: 0 })).toBe(false);
      expect(target).toHaveFocus();
      expect(scroll).toHaveBeenCalledTimes(2);
      shortcut.focus();
      fireEvent.focus(window);
      await waitFor(() => expect(mocks.load).toHaveBeenCalledTimes(2));
      expect(shortcut).toHaveFocus();
      expect(scroll).toHaveBeenCalledTimes(2);
      expect(window.location.hash).toBe("#home-rankings");
    } finally {
      window.history.replaceState(null, "", originalUrl);
    }
  });
  it.each(["ctrlKey", "metaKey", "shiftKey", "altKey"])(
    "keeps %s shortcut activation under the browser's control",
    async (modifier) => {
      const originalUrl = window.location.href;
      window.history.replaceState(null, "", "/#home-rankings");
      mocks.hash = "home-rankings";
      const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
      try {
        render(<HomePage />);
        await screen.findByRole("region", { name: "최근 7일 HOT 선생님" });
        const target = screen.getByRole("region", { name: "인기 선생님" });
        const shortcut = screen.getByRole("link", { name: "인기 선생님" });
        await waitFor(() => {
          expect(target).toHaveFocus();
          expect(scroll).toHaveBeenCalledOnce();
        });
        shortcut.focus();
        expect(fireEvent.click(shortcut, { button: 0, [modifier]: true })).toBe(true);
        expect(shortcut).toHaveFocus();
        expect(scroll).toHaveBeenCalledOnce();
      } finally {
        window.history.replaceState(null, "", originalUrl);
      }
    },
  );
  it("returns to the same rank section when its former card is no longer ranked", async () => {
    mocks.hash = `home-ranking-hot-${otherId}`;
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    render(<TarotistDiscovery />);
    await screen.findByRole("region", { name: "최근 7일 HOT 선생님" });
    await waitFor(() =>
      expect(scroll.mock.contexts[0]).toBe(document.getElementById("home-ranking-hot")),
    );
    expect(document.getElementById(`home-ranking-hot-${otherId}`)).toBeNull();
  });
  it.each([
    [65, 81],
    [185, 201],
    [201, 217],
  ])("keeps the ranking heading below a measured %ipx sticky header", async (bottom, offset) => {
    mocks.hash = "home-rankings";
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    const { container } = render(
      <>
        <header>상단 메뉴</header>
        <TarotistDiscovery />
      </>,
    );
    const header = container.querySelector("header")!;
    vi.spyOn(header, "getBoundingClientRect").mockReturnValue({ bottom } as DOMRect);
    await screen.findByRole("region", { name: "최근 7일 HOT 선생님" });
    const target = document.getElementById("home-rankings")!;
    await waitFor(() => {
      expect(target.style.scrollMarginTop).toBe(`max(6rem, ${offset}px)`);
      expect(scroll).toHaveBeenCalledOnce();
      expect(scroll.mock.contexts[0]).toBe(target);
      expect(target).toHaveFocus();
    });
    // Ordinary public snapshot refresh still must not move a reader again.
    fireEvent.focus(window);
    await waitFor(() => expect(mocks.load).toHaveBeenCalledTimes(2));
    expect(scroll).toHaveBeenCalledOnce();
  });
  it("keeps shortcut/error/retry and empty snapshots without inventing ranked cards", async () => {
    const empty = snapshot();
    empty.hot.items = [];
    empty.top.items = [];
    empty.presence = [];
    mocks.load.mockRejectedValueOnce(new Error("unavailable")).mockResolvedValue(empty);
    render(<HomePage />);
    expect(screen.getByRole("link", { name: "인기 선생님" })).toHaveAttribute(
      "href",
      "/#home-rankings",
    );
    expect(document.getElementById("home-rankings")).toBeInTheDocument();
    await screen.findByRole("alert");
    expect(screen.queryByRole("link", { name: "선생님 소개 보기" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "선생님 정보 다시 시도" }));
    expect(await screen.findAllByText("인기 데이터를 모으고 있어요")).toHaveLength(2);
    expect(screen.queryByRole("link", { name: "선생님 소개 보기" })).not.toBeInTheDocument();
  });
  it("ignores foreign and malformed anchors instead of using an arbitrary DOM target", async () => {
    mocks.hash = "home-ranking-hot-../../admin";
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    render(<TarotistDiscovery />);
    await screen.findByRole("region", { name: "최근 7일 HOT 선생님" });
    expect(scroll).not.toHaveBeenCalled();
  });
});
