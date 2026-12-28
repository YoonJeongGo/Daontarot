// INQUIRY_REPORT=../../inquiry.json node_modules/.bin/vitest run --maxWorkers=1 src/components/inquiry-journeys.test.tsx
// Render the actual inbox, conversation, linked booking controls and purpose panel.
// Replace network boundaries, live events and router navigation. No real messages or payments.
import { writeFileSync } from "node:fs";
import type { ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { inquiryInboxStatuses, type InquiryMessage, type InquiryRoom } from "@/lib/inquiry-chat";
import {
  readInquiryInboxSearch,
  inquiryInboxLabels,
  type InquiryInboxSearch,
} from "@/lib/inquiry-inbox-state";
import { inquiryPurposeKinds, inquiryPurposeLabels } from "@/lib/inquiry-purpose";
import { ConversationSession } from "./inquiry-chat";
import { InquiryInboxList } from "./inquiry-inbox";
import { InquiryLinkedBookings } from "./inquiry-linked-bookings";

const api = vi.hoisted(() => ({
  list: vi.fn(),
  send: vi.fn(),
  navigate: vi.fn(),
  timeline: vi.fn(),
  from: vi.fn(),
  restriction: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => api.navigate,
  useBlocker: vi.fn(),
  Link: ({
    to,
    params,
    search,
    resetScroll,
    children,
    ...rest
  }: {
    to: string;
    params?: Record<string, string>;
    search?: Record<string, unknown>;
    resetScroll?: boolean;
    children: ReactNode;
  }) => {
    const path = to.replace(/\$(\w+)/g, (_, key: string) => params?.[key] ?? "");
    const query = new URLSearchParams();
    for (const [k, v] of Object.entries(search ?? {})) if (v != null) query.set(k, String(v));
    return (
      <a href={path + (query.size ? "?" + query : "")} {...rest}>
        {children}
      </a>
    );
  },
}));
vi.mock("@/lib/inquiry-chat.functions", () => ({
  sendInquiryMessageFn: api.send,
  listInquiryRoomsByStatusFn: api.list,
  getInquiryRestrictionFn: api.restriction,
  updateInquiryPurposeFn: vi.fn(),
  reportInquiryMessageFn: vi.fn(),
  restrictInquiryPeerFn: vi.fn(),
}));
vi.mock("@/lib/use-inquiry-chat", () => ({
  useInquiryEvents: () => "connected",
  useInquiryTimeline: api.timeline,
}));
vi.mock("@/lib/auth", () => ({ useAuth: vi.fn() }));
vi.mock("@/lib/catalog.functions", () => ({ getCounselorProfileFn: vi.fn() }));
vi.mock("@/lib/cancel-booking.functions", () => ({ cancelBookingFn: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: api.from } }));
vi.mock("./site-header", () => ({ SiteHeader: () => null }));
vi.mock("./site-footer", () => ({ SiteFooter: () => null }));

const results: Array<{
  id: string;
  feature: string;
  scenario: string;
  expected: string;
  actual: string;
  passed: boolean;
}> = [];
let counter = 0;
function journey(
  feature: string,
  scenario: string,
  expected: string,
  check: () => string | Promise<string>,
) {
  const id = "I" + String(++counter).padStart(3, "0");
  it([id, feature, scenario].join(" · "), async () => {
    let actual = "검증 도중 중단";
    let passed = false;
    try {
      actual = await check();
      passed = true;
    } catch (error) {
      actual = "검증 실패 · " + String(error).slice(0, 250);
      throw error;
    } finally {
      results.push({ id, feature, scenario, expected, actual, passed });
    }
  });
}
afterAll(() => {
  if (!process.env.INQUIRY_REPORT) return;
  expect(counter).toBe(300);
  expect(new Set(results.map((r) => r.scenario)).size).toBe(counter);
  writeFileSync(process.env.INQUIRY_REPORT, JSON.stringify(results, null, 2) + "\n");
});

const customer = "11111111-1111-4111-8111-111111111111";
const teacher = "22222222-2222-4222-8222-222222222222";
const counselorId = "33333333-3333-4333-8333-333333333333";
const roomId = "44444444-4444-4444-8444-444444444444";
const a = "55555555-5555-4555-8555-555555555555";
const b = "66666666-6666-4666-8666-666666666666";
const stale = "77777777-7777-4777-8777-777777777777";
const at = "2026-11-03T14:59:59Z";
const roles = [
  { actor: customer, name: "고객", amCustomer: true },
  { actor: teacher, name: "선생님", amCustomer: false },
];
type Role = (typeof roles)[number];
const flags = [false, true];
function makeRoom(role: Role, patch: Partial<InquiryRoom> = {}): InquiryRoom {
  return {
    id: roomId,
    counselorId,
    peerLabel: role.amCustomer ? "하늘" : "민지",
    amCustomer: role.amCustomer,
    canSend: true,
    peerRestrictedByMe: false,
    bookingIds: [],
    lastSeq: 0,
    readSeq: 0,
    peerReadSeq: 0,
    unreadCount: 0,
    lastMessagePreview: null,
    updatedAt: at,
    ...patch,
  };
}
function bookings(data: unknown[]) {
  api.from.mockReturnValue({
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    in: vi.fn().mockResolvedValue({ data, error: null }),
  });
}
beforeEach(() => {
  bookings([]);
  api.send.mockImplementation(async ({ data }) => ({
    actorId: data.expectedActorId,
    seq: 10,
    duplicate: false,
  }));
});
function conversation(
  role: Role,
  patch: Partial<InquiryRoom> = {},
  messages: InquiryMessage[] = [],
  search?: InquiryInboxSearch,
) {
  const room = makeRoom(role, patch);
  api.timeline.mockReturnValue({
    room,
    messages,
    connection: "connected",
    unreadAfter: room.unreadCount ? room.readSeq : null,
    loading: false,
    reload: vi.fn(),
    markRead: vi.fn(),
  });
  api.restriction.mockResolvedValue({
    actorId: role.actor,
    revision: 1,
    restricted: room.peerRestrictedByMe,
  });
  return <ConversationSession actorId={role.actor} roomId={roomId} inboxSearch={search} />;
}
const input = () => screen.getByTestId("inquiry-message-input") as HTMLTextAreaElement;
const send = () => screen.getByTestId("inquiry-send") as HTMLButtonElement;
const typeText = (value: string) => fireEvent.change(input(), { target: { value } });
async function sent(role: Role, body: string) {
  await waitFor(() => expect(input()).toHaveValue(""), { interval: 5 });
  expect(api.send).toHaveBeenCalledTimes(1);
  expect(api.send.mock.calls[0][0].data).toMatchObject({
    body,
    roomId,
    expectedActorId: role.actor,
  });
}

const topics = {
  booking_availability: "날짜",
  booking_change: "취소",
  usage: "상담방",
  phone_availability: "전화",
  visit_availability: "방문",
  addon_service: "부가서비스",
  other: "안녕하세요",
};
const entries = [
  { label: "첫 문구 편집 후 발송", ids: [], linked: null, use: "send" },
  { label: "연결 예약 1건과 작성 중인 초안", ids: [a], linked: null, use: "lock" },
  { label: "두 예약 중 두 번째만 문의에 연결", ids: [a, b], linked: b, use: "detail" },
  { label: "연결이 풀린 과거 예약과 현재 예약 2건", ids: [a, b], linked: stale, use: "stale" },
];
for (const role of roles)
  for (const kind of inquiryPurposeKinds)
    for (const entry of entries) {
      const destination = !role.amCustomer
        ? "선생님 상담실"
        : entry.use === "send"
          ? "예약하기"
          : entry.use === "stale"
            ? "연결 예약 2건"
            : "예약 상세";
      journey(
        "첫 문의와 예약 이동",
        [role.name, inquiryPurposeLabels[kind], entry.label].join(" · "),
        destination +
          " 표시 · " +
          (entry.use === "send"
            ? "문구 수정 후 보내기를 눌러야 1회 전송"
            : "목적에 맞는 문구만 입력, 자동 전송 없음"),
        async () => {
          render(
            conversation(role, {
              bookingIds: entry.ids,
              purpose: { kind, bookingId: entry.linked, updatedAt: at, revision: 1 },
            }),
          );
          const nav = within(screen.getByRole("navigation", { name: "일반 문의 바로가기" }));
          const action = nav.getByText(destination);
          expect(nav.getByText("일반 문의")).toBeInTheDocument();
          if (!role.amCustomer)
            expect(action).toHaveAttribute("href", "/counselor-dashboard?profile=" + counselorId);
          else if (!entry.ids.length)
            expect(action).toHaveAttribute("href", "/consult?tarotistId=" + counselorId);
          else if (entry.use !== "stale")
            expect(action).toHaveAttribute(
              "href",
              "/booking/" + (entry.linked ?? a) + "?inquiryRoom=" + roomId,
            );
          const example = screen.getByTestId("inquiry-example");
          expect(example).toHaveTextContent(topics[kind]);
          if (entry.use === "lock") {
            typeText("먼저 작성한 글");
            expect(example).toBeDisabled();
            fireEvent.click(example);
            expect(input()).toHaveValue("먼저 작성한 글");
            typeText("");
          }
          fireEvent.click(example);
          expect(input()).toHaveFocus();
          expect(input()).toHaveValue(example.textContent);
          expect(api.send).not.toHaveBeenCalled();
          const draft = input().value;
          if (entry.use === "send") {
            const edited = draft + " 감사합니다.";
            typeText(edited);
            fireEvent.click(send());
            await sent(role, edited);
          } else if (entry.ids.length > 1) {
            await act(async () => {
              fireEvent.click(
                role.amCustomer && entry.use === "stale" ? action : screen.getByText("더보기"),
              );
            });
            expect(screen.getAllByText("연결된 예약 보기")).toHaveLength(2);
            expect(document.querySelector('a[href*="' + stale + '"]')).toBeNull();
            expect(!!screen.queryByText("관련 예약 보기")).toBe(entry.use === "detail");
            expect(!!screen.queryByText("문의 목적 변경")).toBe(role.amCustomer);
            expect(input()).toHaveValue(draft);
          }
          return (
            action.textContent +
            " · " +
            draft +
            " · " +
            (entry.use === "send" ? "수정 후 직접 발송 " : "자동 발송 ") +
            api.send.mock.calls.length +
            "회"
          );
        },
      );
    }

const history = [
  { label: "상대방의 첫 질문", mine: [false] },
  { label: "내가 보낸 글 읽음", mine: [true], peerReadSeq: 1 },
  { label: "자정 넘어 받은 답장", mine: [true, false], midnight: true },
  { label: "읽지 않은 첫 메시지", mine: [false, false], unread: true },
  { label: "상대가 앞 글만 읽음", mine: [true, true], peerReadSeq: 1 },
  { label: "같은 분에 연달아 온 글", mine: [false, false] },
  { label: "줄바꿈과 태그가 섞인 글", mine: [false, true], markup: true },
];
for (const role of roles)
  for (const canSend of flags)
    for (const limited of flags)
      for (const h of history) {
        const expected = [
          canSend ? "전송 가능" : "발신 제한",
          limited ? "수신 제한 안내" : "수신 가능",
        ].join(" · ");
        journey(
          "대화 내역과 송수신 제한",
          [role.name, h.label, expected].join(" · "),
          "이전 대화 유지 · " + expected + (canSend ? " · 전송 후 초안 비움" : " · 초안 유지"),
          async () => {
            const messages = h.mine.map((mine, index) => ({
              seq: index + 1,
              mine,
              body: h.markup ? "예약\n<strong>상담</strong>" : "상담 시간 " + (index + 1),
              createdAt: h.midnight && index ? "2026-11-03T15:00:00Z" : at,
            }));
            const view = render(conversation(role, {}, messages));
            typeText("답장 작성 중");
            view.rerender(
              conversation(
                role,
                {
                  canSend,
                  peerRestrictedByMe: limited,
                  peerReadSeq: h.peerReadSeq ?? 0,
                  unreadCount: h.unread ? 1 : 0,
                  readSeq: h.unread ? 1 : 0,
                },
                messages,
              ),
            );
            const rows = screen.getAllByTestId("inquiry-message");
            expect(rows).toHaveLength(messages.length);
            expect(screen.queryAllByTitle("메시지 신고")).toHaveLength(
              h.mine.filter((v) => !v).length,
            );
            expect(screen.queryAllByText("읽음")).toHaveLength(h.peerReadSeq ?? 0);
            expect(screen.queryAllByText("여기부터 새 메시지")).toHaveLength(h.unread ? 1 : 0);
            const days = rows.filter((row) => row.querySelectorAll("time").length === 2).length;
            expect(days).toBe(h.midnight ? 2 : 1);
            const names = rows.filter((row) => row.querySelector('p[aria-hidden="true"]')).length;
            expect(names).toBe(h.unread ? 2 : h.mine.includes(false) ? 1 : 0);
            for (const [i, m] of messages.entries()) {
              const content = within(rows[i]).getByTestId("inquiry-message-body");
              expect(content.textContent).toBe(m.body);
              expect(content.childElementCount).toBe(0);
              expect(rows[i]).toHaveAttribute("data-inquiry-side", m.mine ? "mine" : "peer");
            }
            expect(!!screen.queryByText(/수신 제한 중이라/)).toBe(limited);
            expect(!!screen.queryByText("고객센터 열기")).toBe(!canSend);
            expect(input()).toHaveValue("답장 작성 중");
            expect(input().disabled).toBe(!canSend);
            expect(send().disabled).toBe(!canSend);
            fireEvent.submit(input().form!);
            if (canSend) await sent(role, "답장 작성 중");
            else {
              expect(api.send).not.toHaveBeenCalled();
              expect(input()).toHaveValue("답장 작성 중");
            }
            return (
              "기록 " +
              rows.length +
              "건 · 날짜 " +
              days +
              "개 · 상대 이름 " +
              names +
              "회 · 수신 제한 표시 " +
              (limited ? "있음" : "없음") +
              " · 발송 " +
              api.send.mock.calls.length +
              "회 · " +
              (input().value ? "초안 유지" : "입력 비움")
            );
          },
        );
      }

const keys: [string, KeyboardEventInit, "desktop" | "both" | "neither"][] = [
  ["Enter", {}, "desktop"],
  ["Shift+Enter 줄바꿈", { shiftKey: true }, "neither"],
  ["한글 조합 중 Enter", { isComposing: true }, "neither"],
  ["한글 조합 키 229", { keyCode: 229 }, "neither"],
  ["길게 눌린 Enter", { repeat: true }, "neither"],
  ["Ctrl+Enter", { ctrlKey: true }, "both"],
  ["Command+Enter", { metaKey: true }, "both"],
  ["Alt+Enter", { altKey: true }, "neither"],
  ["Ctrl+Shift+Enter", { ctrlKey: true, shiftKey: true }, "neither"],
  ["조합 중 Command+Enter", { metaKey: true, isComposing: true }, "neither"],
  ["공백 키", { key: " " }, "neither"],
  ["숫자 키패드 Enter", { code: "NumpadEnter", location: 3 }, "desktop"],
];
for (const role of roles)
  for (const touch of flags)
    for (const [label, init, allow] of keys) {
      const shouldSend = allow === "both" || (!touch && allow === "desktop");
      journey(
        "문의 입력과 한글 조합",
        [role.name, touch ? "터치 입력" : "PC 입력", label].join(" · "),
        shouldSend ? "한 번 전송하고 입력 비우기" : "작성 중 글 유지, 자동 전송 없음",
        async () => {
          vi.stubGlobal("matchMedia", (query: string) => ({
            matches: touch && query === "(pointer: coarse)",
          }));
          render(conversation(role));
          const body = role.amCustomer ? "오늘 상담 가능한가요?" : "가능한 시간 확인해 드릴게요.";
          typeText(body);
          const defaultAllowed = fireEvent.keyDown(input(), { key: "Enter", ...init });
          expect(defaultAllowed).toBe(!shouldSend);
          if (shouldSend) await sent(role, body);
          else {
            expect(input()).toHaveValue(body);
            expect(api.send).not.toHaveBeenCalled();
          }
          return (
            "발송 " +
            api.send.mock.calls.length +
            "회 · " +
            (input().value ? "초안 유지" : "입력 비움")
          );
        },
      );
    }

const counts = { all: 0, inquiry: 0, pending: 0, confirmed: 0, completed: 0, cancelled: 0 };
for (const role of roles)
  for (const status of inquiryInboxStatuses) {
    if (status === "all") continue;
    for (const unread of flags)
      for (const limited of flags) {
        const booking = status !== "inquiry";
        journey(
          "문의함 상태와 예약 연결",
          [
            role.name,
            inquiryInboxLabels[status],
            unread ? "새 메시지 있음" : "모두 읽음",
            limited ? "수신 제한" : "수신 가능",
          ].join(" · "),
          (booking ? "대표 예약 표시" : "예약 링크 없음") +
            " · 읽음과 수신 제한을 구분하고 방으로 이동",
          async () => {
            const item = makeRoom(role, {
              peerRestrictedByMe: limited,
              lastSeq: 4,
              readSeq: unread ? 2 : 4,
              unreadCount: unread ? 2 : 0,
              bookingIds: booking ? [a] : [],
            });
            const state = readInquiryInboxSearch({ status, query: item.peerLabel });
            api.list.mockResolvedValue({
              actorId: role.actor,
              total: 1,
              size: 20,
              page: 1,
              counts: { ...counts, all: 1, [status]: 1 },
              items: [
                {
                  ...item,
                  inboxStatus: status,
                  representativeBooking: booking
                    ? {
                        id: a,
                        status: status === "pending" ? "pending_payment" : status,
                        scheduledAt: at,
                      }
                    : null,
                },
              ],
            });
            render(<InquiryInboxList actorId={role.actor} state={state} onStateChange={vi.fn()} />);
            const row = await screen.findByTestId("inquiry-room-row");
            expect(row).toHaveTextContent(role.amCustomer ? "선생님" : "손님");
            expect(row).toHaveTextContent(inquiryInboxLabels[status]);
            const badge = screen.queryByText("미읽음 메시지 2개");
            const limit = screen.queryByTestId("inquiry-own-restriction");
            expect(!!badge).toBe(unread);
            expect(!!limit).toBe(limited);
            const link = screen.queryByTestId("inquiry-representative-booking");
            if (booking) expect(link).toHaveAttribute("href", "/booking/" + a);
            else expect(link).toBeNull();
            fireEvent.click(row);
            expect(api.navigate).toHaveBeenCalledWith({
              to: "/messages/$roomId",
              params: { roomId },
              search: state,
            });
            return [
              link?.textContent ?? "연결 없음",
              badge?.textContent ?? "모두 읽음",
              limit?.textContent ?? "수신 가능",
              "해당 방 이동 요청",
            ].join(" · ");
          },
        );
      }
  }

const filters = [
  { title: "검색어 없이 목록 확인", query: "", purpose: undefined },
  { title: "공백 포함 이름 검색", query: "  별 선생님  ", purpose: undefined },
  { title: "예약 변경 문의 중 검색", query: "민지", purpose: "booking_change" },
  { title: "15분 3인 문의 중 특수문자 검색", query: "별 & 달", purpose: "booking_availability" },
];
for (const status of inquiryInboxStatuses)
  for (const filter of filters) {
    const state = readInquiryInboxSearch({
      query: filter.query,
      status,
      position: 0,
      ...(filter.purpose
        ? { counselorId, purpose: filter.purpose, bookingId: a, chat15Party: 3 }
        : {}),
    });
    const filtered = !!state.query || status !== "all";
    journey(
      "빈 문의함과 검색 초기화",
      [inquiryInboxLabels[status], filter.title].join(" · "),
      filtered ? "검색어와 상태를 지우고 문의 대상과 조건 보존" : "첫 문의 시작 안내, 초기화 숨김",
      async () => {
        const change = vi.fn();
        api.list.mockResolvedValue({
          actorId: customer,
          total: 0,
          page: 1,
          size: 20,
          counts,
          items: [],
        });
        render(<InquiryInboxList actorId={customer} state={state} onStateChange={change} />);
        await screen.findByText("조건에 맞는 대화가 없어요.");
        expect(api.list).toHaveBeenCalledWith({
          data: { query: filter.query.trim(), page: 1, status },
        });
        const clear = screen.queryByText("검색·필터 초기화");
        const query = screen.getByTestId("inquiry-inbox-query");
        if (!filtered) {
          expect(clear).toBeNull();
          return screen.getByText(/첫 문의를 시작/).textContent!;
        }
        expect(clear).not.toBeNull();
        fireEvent.change(query, { target: { value: "아직 제출하지 않은 이름" } });
        fireEvent.click(clear!);
        expect(query).toHaveValue("");
        expect(change).toHaveBeenCalledWith({
          ...state,
          query: "",
          status: "all",
          page: 1,
          position: 0,
        });
        const target = change.mock.calls[0][0];
        return (
          "검색창 비움 · " +
          inquiryInboxLabels[target.status as keyof typeof counts] +
          " " +
          target.page +
          "페이지 · " +
          (filter.purpose ? "선택한 문의 조건 보존" : "기본 목록 복귀")
        );
      },
    );
  }

for (const party of [1, 2, 3, 4, 5, 6])
  for (const context of ["선택한 선생님", "다른 선생님", "선생님이 받은 문의"])
    for (const draft of flags) {
      const eligible = context === "선택한 선생님";
      const role = roles[context === "선생님이 받은 문의" ? 1 : 0];
      journey(
        "15분 채팅 인원 문의",
        [context, party + "명", draft ? "작성 중인 글 있음" : "빈 입력창"].join(" · "),
        eligible
          ? draft
            ? "기존 글 보호"
            : "해당 인원의 문구만 입력"
          : "관련 없는 15분 문의 버튼 숨김",
        () => {
          const search = readInquiryInboxSearch({
            counselorId: context === "다른 선생님" ? stale : counselorId,
            purpose: "booking_availability",
            chat15Party: String(party),
          });
          render(
            conversation(
              role,
              {
                purpose: {
                  kind: "booking_availability",
                  bookingId: null,
                  revision: 1,
                  updatedAt: at,
                },
              },
              [],
              search,
            ),
          );
          if (draft) typeText("예약 전 문의합니다.");
          const insert = screen.queryByText(/15분 · .*명 문의 문구 넣기/);
          expect(!!insert).toBe(eligible);
          if (eligible) {
            expect(insert).toHaveTextContent("채팅 15분 · " + party + "명");
            expect(screen.queryByTestId("inquiry-example")).toBeNull();
            expect((insert as HTMLButtonElement).disabled).toBe(draft);
            fireEvent.click(insert!);
          }
          expect(input()).toHaveValue(
            draft
              ? "예약 전 문의합니다."
              : eligible
                ? "채팅 상담 15분을 " + party + "명으로 이용할 수 있을까요?"
                : "",
          );
          expect(api.send).not.toHaveBeenCalled();
          return (
            (insert ? "인원 문구 표시" : "인원 문구 숨김") +
            " · " +
            (input().value || "빈 입력창") +
            " · 발송 없음"
          );
        },
      );
    }

const phases = {
  pending_payment: "입금 대기",
  confirmed: "예약 확정",
  completed: "상담 완료",
  cancelled: "예약 취소",
};
const sample = {
  id: a,
  user_id: customer,
  tarotist_id: counselorId,
  booking_date: "2099-06-01",
  booking_time: "09:00:00",
  price: 24000,
  paid_at: null,
  status: "confirmed",
  is_instant: false,
  payment_environment: "live",
};
function renderBookings(role = roles[0]) {
  render(<InquiryLinkedBookings actorId={role.actor} room={makeRoom(role, { bookingIds: [a] })} />);
  expect(screen.getByText("연결된 예약 보기")).toHaveAttribute(
    "href",
    "/booking/" + a + "?inquiryRoom=" + roomId,
  );
}
for (const [phase, label] of Object.entries(phases))
  for (const instant of flags)
    for (const live of flags) {
      const cancellable = !instant && ["pending_payment", "confirmed"].includes(phase);
      const next = live
        ? phase === "confirmed"
          ? "상담 채팅방"
          : phase === "completed"
            ? "대화 내역 보기"
            : instant && phase === "pending_payment"
              ? "입금 안내 · 미입금 취소"
              : ""
        : "";
      journey(
        "연결 예약에서 상담 이동",
        [label, instant ? "실시간 상담" : "시간 지정 예약", live ? "운영 예약" : "모의 예약"].join(
          " · ",
        ),
        (next || "별도 이동 없음") + " · " + (cancellable ? "예약 취소 가능" : "취소 버튼 숨김"),
        async () => {
          bookings([
            {
              ...sample,
              status: phase,
              is_instant: instant,
              payment_environment: live ? "live" : "simulation",
            },
          ]);
          renderBookings();
          await screen.findByText(
            (_, node) => node?.tagName === "P" && !!node.textContent?.includes(label),
          );
          const action = screen.queryByText(
            /^(상담 채팅방|대화 내역 보기|입금 안내 · 미입금 취소)$/,
          );
          if (next) {
            expect(action).toHaveTextContent(next);
            expect(action).toHaveAttribute(
              "href",
              phase === "pending_payment" ? "/instant" : "/consult-room/" + a,
            );
          } else expect(action).toBeNull();
          const cancel = screen.queryByRole("button", { name: "예약 취소" });
          if (cancellable) expect(cancel).toBeEnabled();
          else expect(cancel).toBeNull();
          return [
            action?.textContent ?? "예약 상세만 연결",
            cancel ? "취소 가능" : "취소 버튼 없음",
          ].join(" · ");
        },
      );
    }

for (const role of roles)
  for (const n of role.amCustomer ? [50, 51, 101] : [51]) {
    const count = role.amCustomer ? Math.ceil(n / 50) : 0;
    journey(
      "장기 문의방의 예약 불러오기",
      role.name + " · 연결 예약 " + n + "건",
      "예약 링크 " + n + "개, 고객 예약 조회 " + count + "회 · 한 번에 최대 50건",
      async () => {
        const ids = Array.from(
          { length: n },
          (_, i) => "90000000-0000-4000-8000-" + String(i + 1).padStart(12, "0"),
        );
        const received: string[][] = [];
        const eq = vi.fn().mockReturnThis();
        api.from.mockReturnValue({
          select: vi.fn().mockReturnThis(),
          eq,
          in: async (_name: string, batch: string[]) => {
            received.push(batch);
            return { data: [], error: null };
          },
        });
        await act(async () => {
          render(
            <InquiryLinkedBookings
              actorId={role.actor}
              room={makeRoom(role, { bookingIds: ids })}
            />,
          );
        });
        expect(api.from).toHaveBeenCalledTimes(count);
        expect(received.flat()).toEqual(role.amCustomer ? ids : []);
        if (role.amCustomer) {
          expect(eq).toHaveBeenCalledWith("user_id", customer);
          expect(eq).toHaveBeenCalledWith("tarotist_id", counselorId);
          expect(received.every((batch) => batch.length <= 50)).toBe(true);
        }
        const links = screen.getAllByText("연결된 예약 보기");
        expect(links.map((link) => link.getAttribute("href"))).toEqual(
          ids.map((id) => "/booking/" + id + "?inquiryRoom=" + roomId),
        );
        return (
          links.length +
          "개 링크 확인 · 조회 " +
          received.length +
          "회" +
          (received.length
            ? " (" + received.map((batch) => batch.length + "건").join(", ") + ")"
            : "")
        );
      },
    );
  }

const failures = [
  { name: "통신 중단 후 같은 글 재시도", error: "전송 실패" },
  { name: "통신 중단 후 글 수정", error: "전송 실패", edit: true },
  { name: "다른 계정의 응답", wrongActor: true },
  { name: "메시지 순번 누락", invalidSeq: true },
  { name: "서버 요청 한도 초과", error: "메시지나 요청이 많습니다. 잠시 후 다시 시도해주세요." },
  { name: "응답 대기 중 보내기 두 번 누름", duplicate: true },
];
for (const role of roles)
  for (const issue of failures) {
    journey(
      "발송 오류와 중복 방지",
      role.name + " · " + issue.name,
      issue.duplicate
        ? "발송 요청 1회 후 입력 비움"
        : "초안 유지 · " +
            (issue.edit ? "수정하면 새 전송 번호 사용" : "같은 글은 기존 전송 번호로 재시도"),
      async () => {
        const draft = role.amCustomer
          ? "일요일 예약 문의입니다."
          : "일요일 예약 시간을 확인해 드릴게요.";
        const edited = draft + " 오전 10시입니다.";
        if (issue.error) api.send.mockRejectedValueOnce(new Error(issue.error));
        else if (!issue.duplicate)
          api.send.mockResolvedValueOnce({
            actorId: issue.wrongActor ? (role.amCustomer ? teacher : customer) : role.actor,
            seq: issue.invalidSeq ? undefined : 3,
          });
        render(conversation(role));
        typeText(draft);
        fireEvent.click(send());
        if (issue.duplicate) {
          fireEvent.click(send());
          await sent(role, draft);
          return "연속 두 번 선택 · 발송 " + api.send.mock.calls.length + "회 · 입력 비움";
        }
        await screen.findByText("다시 보내기");
        expect(input()).toHaveValue(draft);
        expect(api.send).toHaveBeenCalledTimes(1);
        const first = api.send.mock.calls[0][0].data;
        expect(first.requestId).toBeTruthy();
        if (issue.edit) typeText(edited);
        fireEvent.click(send());
        await waitFor(() => expect(input()).toHaveValue(""), { interval: 5 });
        expect(api.send).toHaveBeenCalledTimes(2);
        const retry = api.send.mock.calls[1][0].data;
        expect(retry.body).toBe(issue.edit ? edited : draft);
        expect(retry.requestId === first.requestId).toBe(!issue.edit);
        expect(retry.expectedActorId).toBe(role.actor);
        return (
          "초안 유지 · " +
          (retry.requestId === first.requestId ? "같은 번호로 재시도" : "수정 후 새 번호로 발송") +
          " · 성공 후 입력 비움"
        );
      },
    );
  }

const deadlines: [string, number, boolean][] = [
  ["24시간 1초 전", 86401, true],
  ["정확히 24시간 전", 86400, true],
  ["23시간 59분 59초 전", 86399, false],
  ["시작 시각", 0, false],
];
for (const status of ["pending_payment", "confirmed"] as const)
  for (const [when, remaining, enabled] of deadlines) {
    journey(
      "연결 예약 취소 마감",
      phases[status] + " · 상담 " + when,
      enabled ? "취소 가능, 제한 문구 숨김" : "취소 제한 사유와 고객센터 연결",
      async () => {
        const clock = vi
          .spyOn(Date, "now")
          .mockReturnValue(Date.parse("2099-06-01T09:00:00+09:00") - remaining * 1000);
        try {
          bookings([{ ...sample, status }]);
          renderBookings();
          const action = (await screen.findByRole("button", {
            name: "예약 취소",
          })) as HTMLButtonElement;
          expect(action.disabled).toBe(!enabled);
          const help = screen.queryByText("취소 문의");
          if (enabled) expect(help).toBeNull();
          else {
            expect(help).toHaveAttribute("href", "/support");
            expect(screen.getByText(/상담 시작 24시간 전까지/)).toBeVisible();
          }
          return action.disabled
            ? "취소 비활성 · 마감 안내와 도움 링크 표시"
            : "취소 활성 · 마감 안내 없음";
        } finally {
          clock.mockRestore();
        }
      },
    );
  }
