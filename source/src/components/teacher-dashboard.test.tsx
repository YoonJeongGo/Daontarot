import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
const fx = vi.hoisted(() => ({
  open: vi.fn(),
  navigate: vi.fn(),
  user: "a" as string | null,
  profiles: vi.fn(),
  inbox: vi.fn(),
  day: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({ loading: false, user: fx.user ? { id: fx.user } : null }),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/teacher-inbox.functions", () => ({
  teacherOpenBookingInquiryFn: fx.open,
  teacherProfilesFn: fx.profiles,
  teacherDayFn: fx.day,
  teacherInboxFn: fx.inbox,
}));
vi.mock("@/lib/use-inquiry-chat", () => ({ useInquiryEvents: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    channel: () => ({
      on(_event: string, _scope: unknown, action: () => void) {
        fx.update.mockImplementation(action);
        return this;
      },
      subscribe() {
        return this;
      },
    }),
    removeChannel: fx.remove,
  },
}));
vi.mock("@/components/instant-consult", () => ({
  InstantConsole: ({ counselorId }: { counselorId: string }) => <p>실시간 접수 {counselorId}</p>,
}));
vi.mock("@/components/consult-room-link", () => ({
  ConsultRoomLink: ({ bookingId, archived }: { bookingId: string; archived?: boolean }) => (
    <a href={"/consult-room/" + bookingId}>{archived ? "대화 내역 보기" : "상담 채팅방"}</a>
  ),
}));
vi.mock("./site-header", () => ({ SiteHeader: () => null }));
vi.mock("./site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => fx.navigate,
  Link: ({
    to,
    params,
    children,
    search,
  }: {
    to: string;
    params?: Record<string, string>;
    children: ReactNode;
    search?: Record<string, string>;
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
import { TeacherDashboard } from "./teacher-dashboard";
const first = { id: "p1", name: "해린" },
  second = { id: "p2", name: "다온" };
function View({ profile }: { profile?: string }) {
  const [search, change] = useState<{ profile?: string; date?: string }>({ profile });
  return <TeacherDashboard search={search} change={change} />;
}
function booking(id: string, status: string, time: string) {
  return {
    id,
    is_instant: id === "active",
    booking_time: time,
    booking_date: "2026-12-24",
    status,
    duration_min: 30,
    price: 50000,
    party_size: 1,
  };
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-23T15:45:00Z"));
  fx.user = "a";
  fx.profiles.mockResolvedValue({ actorId: "a", profiles: [first], hasHistoryAccess: true });
  fx.day.mockResolvedValue([
    booking("waiting", "pending_payment", "00:00"),
    {
      ...booking("next", "confirmed", "02:30"),
      reschedule_status: "pending",
      pending_reschedule_date: "2026-12-25",
      pending_reschedule_time: "14:00:00",
    },
    booking("closed", "completed", "00:10"),
    booking("active", "confirmed", "00:30"),
    booking("cancel", "cancelled", "09:30"),
  ]);
  fx.inbox.mockImplementation(async ({ data }) => ({
    ...data,
    startable: data.bookingIds.filter((id: string) => id !== "active"),
    unread: 2,
    recent: [{ name: "첫 고객", roomId: "r1", unread: 2, updatedAt: "2026-12-23T15:10:00Z" }],
    linked: data.bookingIds.includes("active") ? [{ roomId: "r1", bookingId: "active" }] : [],
  }));
});
afterEach(() => vi.useRealTimers());
describe("teacher dashboard", () => {
  it("does not fetch customer data for guests, customers or inactive teachers", async () => {
    fx.user = null;
    const view = render(<View />);
    expect(screen.getByRole("link", { name: "로그인" })).toHaveAttribute(
      "href",
      "/login?redirectTo=%2Fcounselor-dashboard",
    );
    expect(fx.profiles).not.toHaveBeenCalled();
    fx.user = "customer";
    fx.profiles.mockResolvedValue({ actorId: "customer", profiles: [], hasHistoryAccess: false });
    view.rerender(<View />);
    await screen.findByRole("link", { name: "상담사 입점 신청" });
    fx.user = "inactive";
    fx.profiles.mockResolvedValue({ actorId: "inactive", profiles: [], hasHistoryAccess: true });
    view.rerender(<View />);
    await screen.findByRole("link", { name: "담당 예약 내역" });
    expect(fx.day).not.toHaveBeenCalled();
    expect(fx.inbox).not.toHaveBeenCalled();
  });
  it("requires an assigned profile and resets account data on switch", async () => {
    fx.profiles.mockResolvedValue({
      actorId: "a",
      profiles: [first, second],
      hasHistoryAccess: true,
    });
    const view = render(<View profile="unknown" />);
    const pick = await screen.findByRole("combobox", { name: "상담 프로필" });
    expect(fx.day).not.toHaveBeenCalled();
    fireEvent.change(pick, { target: { value: second.id } });
    await screen.findByText("실시간 접수 p2");
    await screen.findByText("첫 고객");
    expect(screen.getByRole("link", { name: "일정 관리" })).toHaveAttribute(
      "href",
      "/tarotist-availability?profile=p2&date=2026-12-24",
    );
    fx.user = "b";
    fx.profiles.mockResolvedValue({ actorId: "b", profiles: [], hasHistoryAccess: false });
    view.rerender(<View />);
    expect(screen.queryByText("첫 고객")).toBeNull();
    expect(screen.queryByText("실시간 접수 p2")).toBeNull();
    await screen.findByRole("link", { name: "상담사 입점 신청" });
    expect(fx.remove).toHaveBeenCalled();
  });
  it("prioritizes current KST sessions and distinguishes bookings, notes and verified inquiry links", async () => {
    render(<View />);
    const rows = within(await screen.findByRole("list", { name: "날짜별 상담 목록" })).getAllByRole(
      "listitem",
    );
    expect(fx.day).toHaveBeenCalledWith({
      data: { actorId: "a", counselorId: "p1", date: "2026-12-24" },
    });
    expect(rows[0]).toHaveTextContent("지금 상담 시간");
    expect(rows[1]).toHaveTextContent("02:30");
    expect(rows[1]).toHaveTextContent("일정 변경 요청 · 2026-12-25 14:00 · 관리자 승인 대기");
    expect(rows[2]).toHaveTextContent("입금 대기");
    expect(rows[3]).toHaveTextContent("상담 완료");
    expect(rows[4]).toHaveTextContent("예약 취소");
    expect(await within(rows[0]).findByRole("link", { name: "고객 문의" })).toHaveAttribute(
      "href",
      "/messages/r1",
    );
    expect(screen.getByText("안 읽은 메시지 2개")).toBeVisible();
    expect(screen.getAllByRole("link", { name: "상담 채팅방" })).toHaveLength(2);
    expect(within(rows[3]).getByRole("link", { name: "대화 내역 보기" })).toHaveAttribute(
      "href",
      "/consult-room/closed",
    );
    expect(screen.getAllByRole("link", { name: "상담 기록" })).toHaveLength(3);
    expect(within(rows[2]).queryByRole("link", { name: "상담 채팅방" })).toBeNull();
    expect(within(rows[4]).queryByRole("link", { name: "상담 기록" })).toBeNull();
    fx.day.mockResolvedValue([]);
    act(() => fx.update());
    await screen.findByText("이 날짜에 예약된 상담이 없어요.");
    fireEvent.change(screen.getByLabelText("상담 날짜"), { target: { value: "2026-12-25" } });
    await waitFor(() =>
      expect(fx.day).toHaveBeenLastCalledWith({
        data: { actorId: "a", counselorId: "p1", date: "2026-12-25" },
      }),
    );
  });

  it("steps across year boundaries, returns to KST today and keeps the selected profile", async () => {
    fx.day.mockResolvedValue([]);
    render(<View />);
    const date = await screen.findByLabelText("상담 날짜");
    expect(screen.getByRole("button", { name: "오늘" })).toBeDisabled();
    fireEvent.change(date, { target: { value: "2026-12-31" } });
    fireEvent.click(screen.getByRole("button", { name: "다음 날" }));
    expect(date).toHaveValue("2027-01-01");
    await waitFor(() =>
      expect(fx.day).toHaveBeenLastCalledWith({
        data: { actorId: "a", counselorId: "p1", date: "2027-01-01" },
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "전날" }));
    expect(date).toHaveValue("2026-12-31");
    fireEvent.click(screen.getByRole("button", { name: "오늘" }));
    expect(date).toHaveValue("2026-12-24");
    await screen.findByText("이 날짜에 예약된 상담이 없어요.");
  });

  it("shows each booking mode and starts assigned inquiries only for eligible bookings", async () => {
    fx.open.mockImplementation(async ({ data }) => ({ ...data, roomId: "new-room" }));
    render(<View />);
    const rows = within(await screen.findByRole("list", { name: "날짜별 상담 목록" })).getAllByRole(
      "listitem",
    );
    expect(rows[0]).toHaveTextContent("실시간 상담");
    expect(rows[1]).toHaveTextContent("예약 상담");
    const start = await within(rows[2]).findByRole("button", { name: "고객 문의 시작" });
    expect(screen.getAllByRole("button", { name: "고객 문의 시작" })).toHaveLength(3);
    expect(within(rows[4]).queryByRole("button", { name: "고객 문의 시작" })).toBeNull();
    fireEvent.click(start);
    await waitFor(() =>
      expect(fx.navigate).toHaveBeenCalledWith({
        to: "/messages/$roomId",
        params: { roomId: "new-room" },
      }),
    );
    expect(fx.open).toHaveBeenCalledWith({ data: { actorId: "a", bookingId: "waiting" } });
  });
});
