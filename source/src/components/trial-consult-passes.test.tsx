import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TrialConsultPasses } from "./trial-consult-passes";
import { resolveLoginRedirect } from "@/lib/login-redirect";
const mocks = vi.hoisted(() => ({
  offers: vi.fn(),
  profile: vi.fn(),
  wallet: vi.fn(),
  exchange: vi.fn(),
  user: null as { id: string } | null,
  error: null as string | null,
  retryConnection: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    params,
    search,
    children,
    ...other
  }: {
    to: string;
    params?: { tarotistId: string };
    search?: Record<string, string>;
    children: ReactNode;
  }) => {
    const {
      resetScroll: _scroll,
      activeOptions: _options,
      ...props
    } = other as { resetScroll?: boolean; activeOptions?: unknown };
    return (
      <a
        {...props}
        href={
          to.replace("$tarotistId", params?.tarotistId ?? "") +
          (search ? "?" + new URLSearchParams(search).toString() : "")
        }
      >
        {children}
      </a>
    );
  },
}));
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({
    user: mocks.user,
    loading: false,
    error: mocks.error,
    retryConnection: mocks.retryConnection,
  }),
}));
vi.mock("@/lib/benefits.functions", () => ({
  trialConsultPassOffersFn: mocks.offers,
  myTrialConsultPassesFn: mocks.wallet,
  exchangeTrialConsultPassFn: mocks.exchange,
}));
vi.mock("@/lib/catalog.functions", () => ({ getCounselorProfileFn: mocks.profile }));
vi.mock("./site-header", () => ({ SiteHeader: () => null }));
vi.mock("./site-footer", () => ({ SiteFooter: () => null }));

const rows = Array.from({ length: 8 }, (_, i) => ({
  counselorId: "10000000-0000-4000-8000-" + String(i + 1).padStart(12, "0"),
  name: "상담사 " + (i + 1),
}));
function reply(id: string, noteSupport?: boolean) {
  return { id, noteSupport };
}
function delayed<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
beforeEach(() => {
  mocks.user = null;
  mocks.error = null;
  mocks.retryConnection.mockClear();
  mocks.offers.mockReset().mockResolvedValue(rows);
  mocks.profile.mockReset();
  mocks.wallet.mockReset();
  mocks.exchange.mockReset();
});
describe("trial pass public note filter", () => {
  it("keeps public matches visible and retries the account connection without exchanging a pass", async () => {
    mocks.error = "계정 연결을 확인하지 못했어요.";
    mocks.profile.mockImplementation(async ({ data }) =>
      reply(data.counselorId, data.counselorId === rows[0].counselorId),
    );
    render(<TrialConsultPasses notesOnly />);
    expect(await screen.findByRole("link", { name: rows[0].name })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "로그인 연결 다시 확인" }));
    expect(mocks.retryConnection).toHaveBeenCalledOnce();
    expect(mocks.wallet).not.toHaveBeenCalled();
    expect(mocks.exchange).not.toHaveBeenCalled();
  });
  it("opens unfiltered without profile reads and offers a local filtered list and profile destination", async () => {
    render(<TrialConsultPasses />);
    const link = await screen.findByRole("link", { name: "상담사 1" });
    expect(screen.getByRole("link", { name: "상담노트 지원" })).toHaveAttribute(
      "href",
      "/benefits?view=passes&noteSupport=true",
    );
    expect(link).toHaveAttribute("href", "/counselors/" + rows[0].counselorId + "?origin=passes");
    expect(mocks.profile).not.toHaveBeenCalled();
    expect(mocks.wallet).not.toHaveBeenCalled();
  });
  it("checks every eligible offer with at most three concurrent reads and preserves catalog order and filtered login return", async () => {
    const first = delayed<void>();
    let active = 0,
      peak = 0;
    mocks.profile.mockImplementation(async ({ data }) => {
      active++;
      peak = Math.max(peak, active);
      await first.promise;
      active--;
      return reply(
        data.counselorId,
        [rows[1].counselorId, rows[6].counselorId].includes(data.counselorId),
      );
    });
    render(<TrialConsultPasses notesOnly />);
    await waitFor(() => expect(mocks.profile).toHaveBeenCalledTimes(3));
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    await act(async () => first.resolve());
    const list = await screen.findByRole("list");
    expect(
      within(list)
        .getAllByRole("link")
        .map((a) => a.textContent),
    ).toEqual(["상담사 2", "상담사 7"]);
    expect(within(list).getAllByText("상담노트 지원")).toHaveLength(2);
    expect(within(list).getByRole("link", { name: "상담사 7" })).toHaveAttribute(
      "href",
      "/counselors/" + rows[6].counselorId + "?origin=passes&noteSupport=true",
    );
    expect(peak).toBe(3);
    expect(mocks.profile).toHaveBeenCalledTimes(rows.length);
    const login = new URL(
      screen.getByRole("link", { name: "로그인하고 교환하기" }).getAttribute("href")!,
      "http://localhost",
    );
    expect(login.searchParams.get("redirectTo")).toBe("/benefits?view=passes&noteSupport=true");
    expect(mocks.exchange).not.toHaveBeenCalled();
  });
  it("separates a failed or missing public flag from verified zero and permits retry", async () => {
    mocks.offers.mockResolvedValue(rows.slice(0, 2));
    mocks.profile
      .mockRejectedValueOnce(Error("temporary"))
      .mockImplementation(async ({ data }) => reply(data.counselorId));
    render(<TrialConsultPasses notesOnly />);
    expect(await screen.findByRole("alert")).toHaveTextContent("모두 확인하지 못했어요");
    expect(
      screen.queryByText("상담노트 지원을 공개한 대상 상담사가 없어요."),
    ).not.toBeInTheDocument();
    mocks.profile.mockImplementation(async ({ data }) => reply(data.counselorId, false));
    fireEvent.click(screen.getByRole("button", { name: "다시 불러오기" }));
    expect(await screen.findByText("상담노트 지원을 공개한 대상 상담사가 없어요.")).toBeVisible();
    expect(screen.queryByText("현재 교환할 수 있는 시험 상담권이 없어요.")).not.toBeInTheDocument();
  });
  it("removes a revoked offer even after its profile fails and distinguishes an empty eligible catalog", async () => {
    mocks.offers.mockResolvedValueOnce([rows[0]]).mockResolvedValue([]);
    mocks.profile.mockRejectedValue(Error("unpublished"));
    render(<TrialConsultPasses notesOnly />);
    expect(await screen.findByText("현재 교환할 수 있는 시험 상담권이 없어요.")).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "로그인하고 교환하기" })).not.toBeInTheDocument();
  });
  it("invalidates an old in-flight filter and stops requesting more counselors after returning to all", async () => {
    const pending = delayed<void>();
    let signal: AbortSignal | undefined;
    mocks.profile.mockImplementation(async ({ data, signal: s }) => {
      signal = s;
      await pending.promise;
      return reply(data.counselorId, true);
    });
    const view = render(<TrialConsultPasses notesOnly />);
    await waitFor(() => expect(mocks.profile).toHaveBeenCalledTimes(3));
    view.rerender(<TrialConsultPasses />);
    expect(await screen.findByRole("link", { name: "상담사 1" })).toBeVisible();
    expect(signal?.aborted).toBe(true);
    await act(async () => pending.resolve());
    expect(mocks.profile).toHaveBeenCalledTimes(3);
    expect(screen.getAllByRole("listitem")).toHaveLength(8);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
  it("allows only the pass source and confirmed filter through login normalization", () => {
    const path = "/counselors/" + rows[0].counselorId;
    expect(
      resolveLoginRedirect(path + "?origin=passes&noteSupport=true&redirectTo=//invalid"),
    ).toBe(path + "?origin=passes&noteSupport=true");
    expect(resolveLoginRedirect(path + "?origin=//invalid")).toBe(path);
    expect(resolveLoginRedirect(path + "?origin=passes&origin=passes")).toBe(path);
    expect(
      resolveLoginRedirect(
        path + "?origin=passes&reportLink=" + rows[1].counselorId + "&reportRevision=2",
      ),
    ).toBe(path + "?origin=passes&reportLink=" + rows[1].counselorId + "&reportRevision=2");
    expect(resolveLoginRedirect("/benefits?view=passes&noteSupport=true")).toBe(
      "/benefits?view=passes&noteSupport=true",
    );
    expect(resolveLoginRedirect("/benefits?view=passes&noteSupport=true&noteSupport=false")).toBe(
      "/benefits?view=passes",
    );
  });

  it("requires a fresh check when new eligible offers appear during filtering and uses their latest order", async () => {
    mocks.offers.mockResolvedValueOnce([rows[0]]).mockResolvedValue([rows[1], rows[0]]);
    mocks.profile.mockImplementation(async ({ data }) => reply(data.counselorId, true));
    render(<TrialConsultPasses notesOnly />);
    expect(await screen.findByRole("alert")).toHaveTextContent("모두 확인하지 못했어요");
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "다시 불러오기" }));
    const list = await screen.findByRole("list");
    expect(
      within(list)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual([rows[1].name, rows[0].name]);
  });

  it("reads the authenticated wallet independently of a failed public filter and exchanges only an allocated pass on click", async () => {
    mocks.user = { id: "member" };
    mocks.wallet.mockResolvedValue({
      actorId: "member",
      items: [
        { id: "pass-a", counselorId: rows[0].counselorId, name: rows[0].name, exchangedAt: null },
      ],
    });
    mocks.offers.mockResolvedValue([rows[0]]);
    mocks.profile.mockRejectedValue(Error("public flag unavailable"));
    mocks.exchange.mockResolvedValue({ id: "pass-a", actorId: "member" });
    render(<TrialConsultPasses notesOnly />);
    expect(await screen.findByRole("alert")).toHaveTextContent("모두 확인하지 못했어요");
    const wallet = screen.getByRole("region", { name: "내 시험 상담권" });
    const exchange = await within(wallet).findByRole("button", { name: "상담권 교환" });
    expect(mocks.exchange).not.toHaveBeenCalled();
    fireEvent.click(exchange);
    await waitFor(() =>
      expect(mocks.exchange).toHaveBeenCalledExactlyOnceWith({
        data: { id: "pass-a", expectedActorId: "member", requestId: expect.any(String) },
      }),
    );
  });
});
