import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, it, expect, vi } from "vitest";
import { InstantPage, InstantConsole } from "./instant-consult";
import { syncDesk, timeLeft } from "@/lib/instant-consult";
const m = vi.hoisted(() => ({ id: "", rpc: vi.fn(), error: "", retry: vi.fn() }));
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({
    user: m.id ? { id: m.id } : null,
    loading: false,
    error: m.error,
    retryConnection: m.retry,
  }),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: m.rpc } }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    to,
    search,
  }: {
    children: ReactNode;
    to: string;
    search?: Record<string, string>;
  }) => (
    <a href={to} data-query={JSON.stringify(search)}>
      {children}
    </a>
  ),
}));
vi.mock("./site-header", () => ({ SiteHeader: () => null }));
vi.mock("./site-footer", () => ({ SiteFooter: () => null }));
vi.mock("./consult-room-link", () => ({
  ConsultRoomLink: ({ bookingId }: { bookingId: string }) => (
    <a href={"/consult-room/" + bookingId}>상담방</a>
  ),
}));
const actor = crypto.randomUUID(),
  teacher = crypto.randomUUID(),
  profile = crypto.randomUUID(),
  bookingId = crypto.randomUUID(),
  req = crypto.randomUUID();
const time = "2026-12-24T10:00:00+09:00",
  deadline = "2026-12-24T10:05:00+09:00";
const offer = {
  id: profile,
  name: "은하",
  price: 30000,
  online: true,
  free: true,
  waiting: 0,
  mine: true,
};
const first = {
  id: req,
  bookingId: null,
  counselorId: profile,
  label: "손님",
  name: offer.name,
  price: offer.price,
  state: "queued",
  position: 1,
  deadline,
  createdAt: time,
};
function reply(items: unknown[] = [], actorId = m.id, discipline?: unknown) {
  return {
    abortSignal: () =>
      Promise.resolve({
        data: { actorId, serverTime: time, items, offers: [offer], discipline },
        error: null,
      }),
  };
}
beforeEach(() => {
  m.id = actor;
  m.error = "";
  m.retry.mockReset();
  m.rpc.mockReset().mockImplementation(() => reply());
});
const suspension = {
  activeUntil: deadline,
  latest: {
    action: "suspend",
    createdAt: time,
    until: deadline,
    reason: "운영 사유를 확인해 주세요.",
  },
};
it.each(["expired", "declined"])(
  "explains that %s requests before acceptance incur no fee",
  async (state) => {
    m.rpc.mockReturnValue(reply([{ ...first, label: offer.name, state }]));
    render(<InstantPage />);
    expect(await screen.findByText(/상담료가 청구되지 않아요/)).toBeVisible();
    expect(screen.queryByText(/선생님이 거절/)).toBeNull();
    expect(screen.getByRole("link", { name: "예약 상담" })).toBeVisible();
    expect(screen.queryByText("입금 안내 · 보고")).toBeNull();
  },
);
it("turns a pending request confirmation stale if a customer restriction arrives", async () => {
  m.rpc.mockReturnValueOnce(reply()).mockReturnValue(reply([], actor, suspension));
  render(<InstantPage />);
  fireEvent.click(await screen.findByRole("button", { name: "실시간 신청" }));
  fireEvent(window, new Event("online"));
  await screen.findByText(/신청 상태가 바뀌었어요/);
  expect(screen.getByRole("button", { name: "상담 신청" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "돌아가기" }));
  expect(await screen.findByText("새 실시간 신청 정지")).toBeVisible();
  expect(screen.getByText(/운영 사유를 확인해 주세요/)).toBeVisible();
  expect(screen.getByRole("link", { name: "예약 시간 보기" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "실시간 신청" })).toBeNull();
});
it("shows a teacher's restriction but preserves the accepted room and reopens only after server release", async () => {
  m.id = teacher;
  const ticket = { ...first, bookingId, state: "confirmed" };
  m.rpc.mockReturnValueOnce(reply([ticket], teacher, suspension)).mockReturnValue(
    reply([ticket], teacher, {
      activeUntil: null,
      latest: { ...suspension.latest, action: "lift", until: null },
    }),
  );
  render(<InstantConsole counselorId={profile} />);
  expect(await screen.findByText("새 실시간 접수 정지")).toBeVisible();
  expect(screen.getByText("상담방")).toHaveAttribute("href", "/consult-room/" + bookingId);
  expect(screen.queryByRole("button", { name: /^접수 (열기|닫기)$/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "실시간 상담 새로고침" }));
  expect(await screen.findByText(/정지 해제/)).toBeVisible();
  expect(screen.getByRole("button", { name: "접수 닫기" })).toBeEnabled();
});
it("a warning still allows new requests and is removed immediately on logout", async () => {
  m.rpc.mockReturnValue(
    reply([], actor, {
      activeUntil: null,
      latest: { ...suspension.latest, action: "warn", until: null },
    }),
  );
  const view = render(<InstantPage />);
  fireEvent.click(await screen.findByText(/운영팀 경고/));
  expect(screen.getByText(/운영 사유를 확인해 주세요/)).toBeVisible();
  expect(screen.getByRole("button", { name: "실시간 신청" })).toBeEnabled();
  m.id = "";
  view.rerender(<InstantPage />);
  expect(screen.queryByText(/운영 사유를 확인해 주세요/)).toBeNull();
});
it("keeps the review link after the room's entry deadline", async () => {
  m.rpc.mockReturnValue(reply([{ ...first, bookingId, state: "ended" }]));
  render(<InstantPage />);
  expect(await screen.findByRole("link", { name: "입장·환불 확인" })).toHaveAttribute(
    "href",
    "/consult-room/$bookingId",
  );
  expect(screen.queryByText("대화 내역 보기")).toBeNull();
});
it("distinguishes a failed session check from a logged-out visitor and can retry", () => {
  m.id = "";
  m.error = "offline";
  const view = render(<InstantPage counselorId={profile} />);
  expect(screen.getByRole("alert")).toHaveTextContent("계정 정보를 확인하지 못했어요");
  expect(screen.queryByRole("link", { name: "로그인" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "연결 다시 시도" }));
  expect(m.retry).toHaveBeenCalledTimes(1);
  expect(m.rpc).not.toHaveBeenCalled();
  m.error = "";
  view.rerender(<InstantPage counselorId={profile} />);
  expect(screen.getByRole("link", { name: "로그인" }).getAttribute("data-query")).toContain(
    profile,
  );
});
it("preserves the login boundary and loads no other person's tickets", () => {
  m.id = "";
  render(<InstantPage />);
  expect(screen.getByRole("link", { name: "로그인" })).toHaveAttribute("href", "/login");
  expect(m.rpc).not.toHaveBeenCalled();
});
it("confirms the actual quote and creates a nonced request once", async () => {
  m.rpc
    .mockImplementationOnce(() => reply())
    .mockImplementation(() => reply([{ ...first, label: offer.name }]));
  render(<InstantPage />);
  fireEvent.click(await screen.findByRole("button", { name: "실시간 신청" }));
  expect(screen.getByRole("alertdialog")).toHaveTextContent("30,000원");
  expect(m.rpc).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "상담 신청" }));
  await screen.findByText(/수락 대기 · 1번째/);
  expect(m.rpc).toHaveBeenLastCalledWith(
    "instant_consult",
    expect.objectContaining({
      _actor: actor,
      _counselor: profile,
      _action: "request",
      _price: 30000,
      _request: expect.stringMatching(/^[0-9a-f-]{36}$/),
    }),
  );
  expect(screen.queryByRole("button", { name: "실시간 신청" })).toBeNull();
  expect(
    screen
      .getByRole("list", { name: "실시간 상담 진행 단계" })
      .querySelector('[aria-current="step"]'),
  ).toHaveTextContent("수락 대기");
  expect(screen.getByRole("button", { name: "대기 취소" })).toBeEnabled();
});
it("lets the teacher accept only the head of the queue and leaves payment to the customer", async () => {
  m.id = teacher;
  m.rpc
    .mockImplementationOnce(() =>
      reply([first, { ...first, id: crypto.randomUUID(), position: 2 }]),
    )
    .mockImplementation(() => reply([{ ...first, bookingId, state: "pending_payment" }]));
  render(<InstantConsole counselorId={profile} />);
  const [head, next] = await screen.findAllByRole("button", { name: "수락" });
  expect(next).toBeDisabled();
  fireEvent.click(head);
  fireEvent.click(screen.getByRole("button", { name: "수락하기" }));
  await screen.findByText("입금 보고 대기");
  expect(screen.queryByText("입금 안내 · 보고")).toBeNull();
  expect(m.rpc).toHaveBeenLastCalledWith(
    "instant_consult",
    expect.objectContaining({
      _actor: teacher,
      _action: "accept",
      _request: req,
      _counselor: profile,
    }),
  );
});
it("switches from deposit instructions to the same room on confirmation", async () => {
  m.rpc
    .mockImplementationOnce(() => reply([{ ...first, bookingId, state: "pending_payment" }]))
    .mockImplementation(() => reply([{ ...first, bookingId, state: "confirmed" }]));
  render(<InstantPage />);
  expect(await screen.findByText("입금 안내 · 보고")).toHaveAttribute("href", "/payments/checkout");
  fireEvent.click(screen.getByRole("button", { name: "실시간 상담 새로고침" }));
  await waitFor(() =>
    expect(screen.getByText("상담방")).toHaveAttribute("href", "/consult-room/" + bookingId),
  );
  expect(screen.queryByText("미입금 취소")).toBeNull();
  expect(timeLeft(deadline, Date.parse(time))).toBe("5:00");
  expect(timeLeft(deadline, Date.parse(deadline) + 1000)).toBe("0:00");
});
it("discards replies for a different account or different teacher profile", async () => {
  m.rpc.mockImplementationOnce(() => reply([first], teacher));
  await expect(
    syncDesk(actor, null, req, { action: "list" }, new AbortController().signal),
  ).rejects.toMatchObject({ code: "AUTH" });
  await expect(
    syncDesk(actor, crypto.randomUUID(), req, { action: "desk" }, new AbortController().signal),
  ).rejects.toMatchObject({ code: "AUTH" });
});

it("shows one path to an accepted booking and keeps the room when the calendar day changes", async () => {
  m.id = teacher;
  const onBookings = vi.fn();
  m.rpc.mockImplementation(() => reply([{ ...first, bookingId, state: "confirmed" }]));
  const screenView = render(
    <InstantConsole
      counselorId={profile}
      listedBookings={new Set([bookingId])}
      onBookings={onBookings}
    />,
  );
  await waitFor(() =>
    expect(onBookings).toHaveBeenCalledWith([expect.objectContaining({ bookingId })]),
  );
  expect(screen.queryByText("상담방")).toBeNull();
  expect(screen.queryByText("예약 상세")).toBeNull();
  screenView.rerender(
    <InstantConsole counselorId={profile} listedBookings={new Set()} onBookings={onBookings} />,
  );
  expect(await screen.findByText("상담방")).toHaveAttribute("href", "/consult-room/" + bookingId);
});
it("retains the chosen teacher for reservation and inquiry when the desk closes", async () => {
  m.rpc.mockReturnValue({
    abortSignal: async () => ({
      data: { actorId: actor, serverTime: time, items: [], offers: [] },
      error: null,
    }),
  });
  render(<InstantPage counselorId={profile} />);
  expect(await screen.findByText("이 선생님 예약하기")).toHaveAttribute(
    "data-query",
    JSON.stringify({ tarotistId: profile }),
  );
  expect(screen.getByText("선생님께 문의")).toHaveAttribute(
    "data-query",
    JSON.stringify({ counselorId: profile }),
  );
  expect(screen.queryByText("내 신청")).toBeNull();
});
it("disables a stale confirmation if the selected price changes in a second tab", async () => {
  m.rpc
    .mockImplementationOnce(() => reply())
    .mockReturnValue({
      abortSignal: async () => ({
        data: { actorId: actor, serverTime: time, items: [], offers: [{ ...offer, price: 41000 }] },
        error: null,
      }),
    });
  render(<InstantPage />);
  fireEvent.click(await screen.findByRole("button", { name: "실시간 신청" }));
  fireEvent(window, new Event("online"));
  expect(await screen.findByText(/신청 상태가 바뀌었어요/)).toBeVisible();
  expect(screen.getByRole("button", { name: "상담 신청" })).toBeDisabled();
});

it.each([false, true])(
  "hides expired transfer deadlines and withdrawal during bank review, teacher=%s",
  async (isTeacher) => {
    if (isTeacher) m.id = teacher;
    const waiting = {
      ...first,
      bookingId,
      state: "pending_payment",
      reportedAt: time,
      deadline: time,
      verifyBy: deadline,
    };
    m.rpc.mockImplementation(() => reply([waiting]));
    render(isTeacher ? <InstantConsole counselorId={profile} /> : <InstantPage />);
    await screen.findByText("입금 확인 중");
    expect(screen.getByText(/운영자 입금 확인 마감/)).toHaveTextContent("10:05 (한국 시간)");
    expect(screen.queryByText("미입금 취소")).toBeNull();
    expect(screen.queryByText("입금 안내 · 보고")).toBeNull();
    expect(screen.queryByText(/보고 마감/)).toBeNull();
    expect(screen.queryByText("상담방")).toBeNull();
  },
);
it("lets a customer reach support for an unmatched report and enter after verification", async () => {
  const waiting = {
    ...first,
    bookingId,
    state: "pending_payment",
    reportedAt: time,
    flaggedAt: time,
  };
  m.rpc
    .mockImplementationOnce(() => reply([waiting]))
    .mockImplementation(() => reply([{ ...waiting, state: "confirmed", flaggedAt: null }]));
  render(<InstantPage />);
  await screen.findByText("입금 내역 확인 필요");
  expect(screen.getByText("고객센터에 입금·취소 문의")).toHaveAttribute("href", "/support");
  expect(screen.queryByText("상담방")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "실시간 상담 새로고침" }));
  expect(await screen.findByText("상담방")).toHaveAttribute("href", "/consult-room/" + bookingId);
});

it.each([false, true])(
  "keeps the session closed after the bank review cutoff, teacher=%s",
  async (isTeacher) => {
    if (isTeacher) m.id = teacher;
    const waiting = {
      ...first,
      bookingId,
      state: "pending_payment",
      reportedAt: time,
      deadline: time,
      verifyBy: time,
    };
    m.rpc.mockImplementation(() => reply([waiting]));
    render(isTeacher ? <InstantConsole counselorId={profile} /> : <InstantPage />);
    await screen.findByText("입금 확인 기한 종료");
    expect(screen.getByText(/운영자 입금 확인 마감/)).toHaveTextContent(
      "입금 내역과 반환 여부를 검토해요",
    );
    expect(screen.queryByText("입금 안내 · 보고")).toBeNull();
    expect(screen.queryByText("상담방")).toBeNull();
  },
);
