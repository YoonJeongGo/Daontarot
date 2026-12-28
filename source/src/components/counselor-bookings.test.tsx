import { act, fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { beforeEach, describe, it, expect, vi } from "vitest";
import {
  readCounselorBookingSearch,
  counselorBookingsHref,
  type CounselorBookingSearch,
} from "@/lib/counselor-bookings";
const fx = vi.hoisted(() => ({
  open: vi.fn(),
  navigate: vi.fn(),
  actor: "a" as string | null,
  list: vi.fn(),
  access: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({ user: fx.actor ? { id: fx.actor } : null, loading: false }),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/counselor-bookings.functions", () => ({
  listCounselorBookingsFn: fx.list,
  getCounselorWorkspaceAccessFn: fx.access,
}));
vi.mock("@/lib/inquiry-quotes.functions", () => ({ listCounselorQuoteRoomsFn: vi.fn() }));
vi.mock("@/lib/teacher-inbox.functions", () => ({
  teacherOpenBookingInquiryFn: fx.open,
  teacherInboxFn: async ({
    data,
  }: {
    data: { actorId: string; counselorId: string; bookingIds: string[] };
  }) => ({
    actorId: data.actorId,
    counselorId: data.counselorId,
    linked: data.bookingIds.map((bookingId) => ({ bookingId, roomId: "inquiry-1" })),
  }),
}));
vi.mock("@/lib/use-inquiry-chat", () => ({ useInquiryEvents: vi.fn() }));
vi.mock("@/components/consult-room-link", () => ({
  ConsultRoomLink: ({ bookingId }: { bookingId: string }) => (
    <a href={"/consult-room/" + bookingId}>상담 채팅방</a>
  ),
}));
vi.mock("./site-header", () => ({ SiteHeader: () => null }));
vi.mock("./site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => fx.navigate,
  Link: ({
    to,
    params,
    search,
    children,
  }: {
    to: string;
    params?: { bookingId?: string; roomId?: string };
    search?: Record<string, string>;
    children: ReactNode;
  }) => (
    <a
      href={
        to.replace("$bookingId", params?.bookingId ?? "").replace("$roomId", params?.roomId ?? "") +
        (search ? "?" + new URLSearchParams(search) : "")
      }
    >
      {children}
    </a>
  ),
}));
import { CounselorBookingsPage } from "./counselor-bookings";
import { CounselorWorkspaceLinks } from "./counselor-workspace-links";
const first = { id: "20000000-0000-4000-8000-000000000001", name: "첫 프로필" },
  second = { ...first, id: "20000000-0000-4000-8000-000000000002", name: "둘째 프로필" };
const row = {
  id: "30000000-0000-4000-8000-000000000001",
  booking_date: "2026-11-05",
  is_instant: true,
  booking_time: "10:00:00",
  status: "confirmed",
  duration_min: 30,
  party_size: 3,
  price: 150000,
};
function answer(search: CounselorBookingSearch, actor = fx.actor) {
  const profile = [first, second].find((r) => r.id === search.profile) ?? null;
  return {
    actorId: actor,
    profiles: [first, second],
    profile,
    items: profile ? [row] : [],
    size: 10,
    total: profile ? 11 : 0,
    page: profile ? Math.min(search.page, 2) : 1,
  };
}
function Page({ start = {} }: { start?: Record<string, unknown> }) {
  const [search, change] = useState(readCounselorBookingSearch(start));
  return <CounselorBookingsPage search={search} change={change} />;
}
beforeEach(() => {
  vi.clearAllMocks();
  fx.actor = "a";
  fx.list.mockImplementation(({ data }) => Promise.resolve(answer(data)));
});
describe("assigned reservation list", () => {
  it("shows only assigned history for an inactive owner, ordinary menus for active, and clears them on account switch", async () => {
    fx.access.mockResolvedValue({ actorId: "a", ownsProfile: true, hasActiveProfile: false });
    const view = render(<CounselorWorkspaceLinks />);
    expect(await screen.findByRole("link", { name: "담당 예약 내역" })).toHaveAttribute(
      "href",
      "/counselor-bookings",
    );
    expect(screen.getAllByRole("link")).toHaveLength(1);
    fx.actor = "b";
    fx.access.mockResolvedValue({ actorId: "b", ownsProfile: true, hasActiveProfile: true });
    view.rerender(<CounselorWorkspaceLinks />);
    expect(screen.queryByRole("link", { name: "담당 예약 내역" })).not.toBeInTheDocument();
    const manage = await screen.findByText("일정·소개 등 업무 관리");
    expect(manage.closest("details")).not.toHaveAttribute("open");
    expect(screen.getByRole("link", { name: "선생님 상담실" })).toBeVisible();
    expect(screen.getByRole("link", { name: "담당 예약 내역" })).toBeVisible();
    fireEvent.click(manage);
    expect(manage.closest("details")).toHaveAttribute("open");
    expect(screen.getByRole("link", { name: "일정 관리" })).toBeVisible();
    expect(screen.getByRole("link", { name: "선생님 상담실" })).toHaveAttribute(
      "href",
      "/counselor-dashboard",
    );
    expect(screen.getByRole("link", { name: "담당 후기와 답글" })).toHaveAttribute(
      "href",
      "/tarotist-availability?view=reviews",
    );
    expect(screen.getByRole("link", { name: "담당 예약 내역" })).toBeVisible();
    fx.actor = "c";
    fx.access.mockResolvedValue({ actorId: "c", ownsProfile: false, hasActiveProfile: false });
    view.rerender(<CounselorWorkspaceLinks />);
    await waitFor(() => expect(fx.access).toHaveBeenCalledTimes(3));
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
  });
  it("requires a profile choice, keeps status and the real page in the detail return, and resets page on status change", async () => {
    render(<Page />);
    const select = await screen.findByRole("combobox", { name: "상담 프로필" });
    expect(screen.queryByRole("list", { name: "담당 예약" })).not.toBeInTheDocument();
    fireEvent.change(select, { target: { value: first.id } });
    await screen.findByRole("list", { name: "담당 예약" });
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    await screen.findByText("2 / 2 페이지 · 11개");
    fireEvent.change(screen.getByRole("combobox", { name: "예약 상태" }), {
      target: { value: "confirmed" },
    });
    await screen.findByText("1 / 2 페이지 · 11개");
    const links = within(screen.getByRole("list", { name: "담당 예약" }));
    const link = links.getByRole("link", { name: /2026-11-05/ });
    expect(links.getByRole("link", { name: "상담 기록" })).toHaveAttribute(
      "href",
      "/consultation/" + row.id,
    );
    expect(links.getByRole("link", { name: "상담 채팅방" })).toHaveAttribute(
      "href",
      "/consult-room/" + row.id,
    );
    expect(await links.findByRole("link", { name: "고객 문의" })).toHaveAttribute(
      "href",
      "/messages/inquiry-1",
    );
    const url = new URL(link.getAttribute("href")!, "https://app.test");
    expect(url.pathname).toBe("/booking/" + row.id);
    expect(url.searchParams.get("bookingListReturn")).toBe(
      counselorBookingsHref({ profile: first.id, status: "confirmed", page: 1 }),
    );
    expect(link).toHaveTextContent("실시간 상담");
    expect(link).toHaveTextContent("3명");
    expect(link).toHaveTextContent("30분");
    expect(link).toHaveTextContent("150,000원");
  });
  it("normalizes an out-of-range page after the matching count changes", async () => {
    render(<Page start={{ profile: first.id, page: 999 }} />);
    await screen.findByText("2 / 2 페이지 · 11개");
    await waitFor(() =>
      expect(fx.list).toHaveBeenLastCalledWith({
        data: { profile: first.id, page: 2, status: "all" },
      }),
    );
  });
  it("an old account's late result cannot appear after switching to a user without owned profiles", async () => {
    let finish!: (value: unknown) => void;
    fx.list.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const view = render(<Page start={{ profile: first.id }} />);
    await waitFor(() => expect(finish).toBeDefined());
    fx.actor = "b";
    fx.list.mockResolvedValue({
      actorId: "b",
      profiles: [],
      profile: null,
      items: [],
      page: 1,
      size: 10,
      total: 0,
    });
    view.rerender(<Page />);
    await screen.findByText("연결된 상담 프로필이 없어요.");
    await act(async () => finish(answer(readCounselorBookingSearch({ profile: first.id }), "a")));
    expect(screen.queryByText("150,000원", { exact: false })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });
  it("keeps the guest return fixed to the selected list", () => {
    fx.actor = null;
    render(<Page start={{ profile: first.id, status: "completed", page: 2 }} />);
    const link = screen.getByRole("link", { name: "로그인" });
    expect(
      new URL(link.getAttribute("href")!, "https://app.test").searchParams.get("redirectTo"),
    ).toBe(counselorBookingsHref({ profile: first.id, status: "completed", page: 2 }));
    expect(fx.list).not.toHaveBeenCalled();
  });
});
