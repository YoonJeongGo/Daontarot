// TEACHER_REPORT=../../teacher.json node_modules/.bin/vitest run --maxWorkers=1 src/components/teacher-journey.test.tsx
// Render production components with in-memory account/RPC boundaries, never live accounts.
import { writeFileSync } from "node:fs";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConsultRoom } from "./consult-room";
import { TeacherDashboard } from "./teacher-dashboard";
import { InstantPage, InstantConsole } from "./instant-consult";
import type { RoomParams, RoomSnapshot } from "@/lib/consult-room";
import type { Offer, Snapshot, Ticket } from "@/lib/instant-consult";

const fake = vi.hoisted(() => ({
  actor: "",
  rpc: vi.fn(),
  miss: vi.fn(),
  profiles: vi.fn(),
  day: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({ loading: false, user: fake.actor ? { id: fake.actor } : null }),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/teacher-inbox.functions", () => ({
  teacherProfilesFn: fake.profiles,
  teacherDayFn: fake.day,
  teacherOpenBookingInquiryFn: vi.fn(),
  teacherInboxFn: async ({ data }: { data: object }) => ({
    ...data,
    recent: [],
    unread: 0,
    linked: [],
    startable: [],
  }),
}));
vi.mock("@/lib/use-inquiry-chat", () => ({ useInquiryEvents: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (name: string, p: RoomParams) =>
      name === "consult_misses" ? fake.miss(p) : { abortSignal: () => fake.rpc(p) },
    channel: () => ({
      on() {
        return this;
      },
      subscribe() {
        return this;
      },
    }),
    removeChannel: vi.fn(),
  },
}));
vi.mock("./site-header", () => ({ SiteHeader: () => null }));
vi.mock("./site-footer", () => ({ SiteFooter: () => null }));
vi.mock("@tanstack/react-router", () => ({
  useBlocker: vi.fn(),
  useNavigate: () => vi.fn(),
  Link: ({
    children,
    to,
    params,
    search,
    ...attrs
  }: {
    children: ReactNode;
    to: string;
    params?: Record<string, string>;
    search?: Record<string, string>;
  }) => (
    <a
      href={
        to.replace(/\$(\w+)/g, (_, key) => params?.[key] ?? "") +
        (search ? "?" + new URLSearchParams(search) : "")
      }
      {...attrs}
    >
      {children}
    </a>
  ),
}));

const customer = "2060820c-b95f-4f83-a367-7a1b01cd3a51";
const teacher = "1eebae5a-7299-42b1-86c9-b7fbc0d8635e";
const profile = "d72db7e4-1a8a-4a13-9496-b0cc91d0acd3";
const bookingId = "df7a080f-1e3d-4b0e-85ac-d6c879571ab5";
const ticketId = "aea517f2-5f1d-46ad-a41a-dd614cf8bb75";
const now = "2026-12-23T15:15:00.000Z"; // 00:15 in Korea
const at = (seconds: number) => new Date(Date.parse(now) + seconds * 1000).toISOString();
const success = (data: unknown) => ({ data, status: 200, error: null });
const failures = { data: null, status: 403, error: { code: "42501", message: "internal-only" } };
const commands = (action: string) =>
  fake.rpc.mock.calls.map(([params]) => params).filter((p) => p._action === action);
const has = (value: string) => !!document.body.textContent?.includes(value);
const link = (name: string) => screen.queryByText(name)?.closest("a")?.getAttribute("href") ?? "";
const button = (name: string) =>
  Array.from(document.querySelectorAll("button")).find((b) => b.textContent === name);
const editor = () => document.querySelector("textarea");
const click = async (name: string) => {
  await act(async () => {
    fireEvent.click(button(name)!);
  });
};
const show = async (element: ReactElement) => {
  await act(async () => {
    render(element);
  });
};
const update = async (event = "online") => {
  await act(async () => {
    fireEvent(window, new Event(event));
  });
};
const typeText = (text: string) => fireEvent.change(editor()!, { target: { value: text } });
const yesNo = (value: unknown) => (value ? "가능" : "불가");

type Result = {
  id: string;
  feature: string;
  scenario: string;
  expected: string;
  actual: string;
  passed: boolean;
};
const results: Result[] = [];
let sequence = 0;
function check(
  feature: string,
  scenario: string,
  expected: string,
  observe: () => Promise<string>,
) {
  const id = "T" + String(++sequence).padStart(3, "0");
  it([id, feature, scenario].join(" · "), async () => {
    const row = { id, feature, scenario, expected, actual: "", passed: false };
    results.push(row);
    try {
      row.actual = await observe();
      expect(row.actual).toEqual(expected);
      row.passed = true;
    } catch (error) {
      if (!row.actual) row.actual = String(error).slice(0, 350);
      throw error;
    }
  });
}
afterAll(() => {
  if (process.env.TEACHER_REPORT)
    writeFileSync(process.env.TEACHER_REPORT, JSON.stringify(results, null, 2));
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  fake.actor = customer;
  fake.rpc.mockReset();
  fake.miss
    .mockReset()
    .mockImplementation(async () => success({ actorId: fake.actor, items: [], hasMore: false }));
  fake.day.mockReset().mockResolvedValue([]);
  fake.profiles.mockReset().mockResolvedValue({
    actorId: teacher,
    profiles: [{ id: profile, name: "은하" }],
    hasHistoryAccess: true,
  });
});
afterEach(() => {
  vi.useRealTimers();
});

type Role = RoomSnapshot["role"];
type Mode = RoomSnapshot["mode"];
type Room = Omit<RoomSnapshot, "received" | "messages"> & { messages: object[] };
const roles = { customer: "고객", teacher: "선생님" };
const modes = { instant: "실시간", scheduled: "예약" };
function makeRoom(role: Role, mode: Mode, overrides: Partial<Room> = {}): Room {
  fake.actor = role === "customer" ? customer : teacher;
  return {
    role,
    mode,
    bookingId,
    counselorName: "은하",
    stage: "active",
    serverTime: now,
    opensAt: now,
    endsAt: at(1800),
    joined: true,
    peerJoined: true,
    peerSeen: 0,
    messages: [],
    hasMore: false,
    ...overrides,
  };
}
const message = { seq: 1, body: "상담을 시작할게요", mine: false, nonce: ticketId, sentAt: now };
async function enter(room: Room) {
  fake.rpc.mockImplementation(async (p: RoomParams) =>
    success({ ...room, messages: p._after ? [] : room.messages }),
  );
  await show(<ConsultRoom bookingId={bookingId} />);
}
const stages: [string, Room["stage"], boolean, boolean, string][] = [
  ["입금 보고 전", "unpaid", false, false, "입금 대기"],
  ["두 사람 입장 전", "waiting", false, false, "지금 입장할 수 있어요."],
  ["내가 먼저 입장", "waiting", true, false, "상대방이 입장하면"],
  ["상대 먼저 입장", "waiting", false, true, "먼저 입장했어요."],
  ["상담 시작", "active", true, true, "첫 인사를"],
  ["종료 1분 전", "active", true, true, "1분 이내에 상담이 끝나요."],
  ["대화 종료", "ended", true, true, "상담이 종료되어"],
  ["나만 입장 후 마감", "ended", true, false, "입장할 수 있는 시간이 지났어요."],
  ["상대만 입장 후 마감", "ended", false, true, "입장할 수 있는 시간이 지났어요."],
  ["모두 미입장 후 마감", "ended", false, false, "입장할 수 있는 시간이 지났어요."],
  ["사전 취소", "cancelled", false, false, "이 예약은 취소됐어요."],
];
const keys: [string, boolean, KeyboardEventInit, boolean][] = [
  ["웹 일반 Enter", false, {}, true],
  ["웹 한글 조합 중", false, { isComposing: true }, false],
  ["웹 한글 조합 종료 키", false, { keyCode: 229 }, false],
  ["웹 Shift 줄바꿈", false, { shiftKey: true }, false],
  ["웹 길게 누른 Enter", false, { repeat: true }, false],
  ["웹 Alt 조합", false, { altKey: true }, false],
  ["웹 공백 입력", false, {}, false],
  ["터치 키보드 줄바꿈", true, {}, false],
  ["터치 Ctrl 전송", true, { ctrlKey: true }, true],
  ["터치 Command 전송", true, { metaKey: true }, true],
  ["터치 한글 조합 중 Ctrl", true, { isComposing: true, ctrlKey: true }, false],
  ["터치 Shift와 Command", true, { shiftKey: true, metaKey: true }, false],
  ["터치 전송 버튼", true, {}, true],
];
for (const role of ["customer", "teacher"] as const) {
  for (const mode of ["instant", "scheduled"] as const) {
    const actor = roles[role] + " · " + modes[mode] + " 상담";
    const back =
      role === "teacher" ? "/counselor-dashboard" : mode === "instant" ? "/instant" : "/mypage";
    for (const [description, stage, joined, peerJoined, copy] of stages) {
      const active = stage === "active";
      const visibility = (visible: boolean) => (visible ? "표시" : "숨김");
      const flags = (join: boolean, chat: boolean, finish: boolean) =>
        "입장 버튼 " +
        visibility(join) +
        " · 채팅 입력창 " +
        visibility(chat) +
        " · 종료 버튼 " +
        visibility(finish);
      check(
        "상담방 단계",
        actor + " · " + description,
        flags(stage === "waiting" && !joined, active, active && role === "teacher"),
        async () => {
          const remaining = stage === "ended" ? 0 : description === "종료 1분 전" ? 60 : 1800;
          await enter(makeRoom(role, mode, { stage, joined, peerJoined, endsAt: at(remaining) }));
          expect(has(copy)).toBe(true);
          expect(has("1분 이내에")).toBe(description === "종료 1분 전");
          expect(has("입금 안내 · 보고")).toBe(stage === "unpaid" && role === "customer");
          const target =
            role === "customer" && ["cancelled", "ended"].includes(stage) ? "/mypage" : back;
          expect(document.querySelector("header a")?.getAttribute("href")).toBe(target);
          return flags(!!button("상담방 입장"), !!editor(), !!button("상담 종료"));
        },
      );
    }
    if (mode === "scheduled")
      for (const [seconds, timer] of [
        [3660, ""],
        [3600, "60:00"],
        [60, "01:00"],
        [1, "00:01"],
      ] as const) {
        check(
          "예약 시간 안내",
          actor + " · 예약 " + seconds + "초 전",
          timer ? "입장까지 " + timer : "예약 시각만 표시",
          async () => {
            await enter(
              makeRoom(role, mode, {
                stage: "upcoming",
                joined: false,
                peerJoined: false,
                opensAt: at(seconds),
                endsAt: at(seconds + 1800),
              }),
            );
            expect(has("한국 시간")).toBe(true);
            expect(button("상담방 입장")).toBeUndefined();
            return document.body.textContent?.match(/입장까지 \d+:\d+/)?.[0] ?? "예약 시각만 표시";
          },
        );
      }
    for (const [gesture, touch, options, sends] of keys) {
      check(
        "상담 메시지 입력",
        actor + " · " + gesture,
        sends ? "1회 전송 · 입력창 비움" : "전송 없음 · 입력 유지",
        async () => {
          vi.stubGlobal("matchMedia", () => ({ matches: touch }));
          vi.stubGlobal("innerHeight", touch ? 360 : 820);
          const room = makeRoom(role, mode);
          await enter(room);
          const body =
            gesture === "웹 공백 입력"
              ? "  "
              : "  " + (role === "teacher" ? "어떤 고민이세요?" : "진로가 궁금해요") + "  ";
          typeText(body);
          if (gesture === "터치 전송 버튼") await click("보내기");
          else
            await act(async () => {
              fireEvent.keyDown(editor()!, { key: "Enter", ...options });
            });
          const writes = commands("send");
          if (writes.length) {
            expect(writes[0]).toMatchObject({
              _actor: fake.actor,
              _booking: bookingId,
              _body: body.trim(),
            });
            expect(writes[0]._nonce).toBeTruthy();
          }
          expect(document.querySelector("header a")?.getAttribute("href")).toBe(back);
          return (
            (writes.length ? writes.length + "회 전송" : "전송 없음") +
            " · " +
            (editor()?.value === body
              ? "입력 유지"
              : editor()?.value === ""
                ? "입력창 비움"
                : "입력 손실")
          );
        },
      );
    }
    const run = (scenario: string, expected: string, work: (r: Room) => Promise<string>) =>
      check("상담방 상태 전환", actor + " · " + scenario, expected, () =>
        work(makeRoom(role, mode)),
      );
    run("입장 후 상대 대기", "입장 요청 1회 · 대기 안내", async (r) => {
      Object.assign(r, { stage: "waiting", joined: false, peerJoined: false });
      await enter(r);
      r.joined = true;
      await click("상담방 입장");
      return (
        "입장 요청 " +
        commands("join").length +
        "회 · " +
        (has("상대방이 입장하면") ? "대기 안내" : "안내 없음")
      );
    });
    run("상대가 기다릴 때 입장", "입장 직후 대화 가능", async (r) => {
      Object.assign(r, { stage: "waiting", joined: false });
      await enter(r);
      Object.assign(r, { stage: "active", joined: true });
      await click("상담방 입장");
      expect(commands("join")).toHaveLength(1);
      return "입장 직후 대화 " + yesNo(editor());
    });
    run("연결 끊김과 복구", "오프라인 차단 · 복구 후 전송 가능", async (r) => {
      await enter(r);
      typeText("초안");
      await update("offline");
      expect(editor()?.value).toBe("초안");
      const blocked = button("보내기")?.disabled;
      await update();
      return (
        (blocked ? "오프라인 차단" : "차단 누락") +
        " · 복구 후 전송 " +
        yesNo(!button("보내기")?.disabled)
      );
    });
    run("응답 유실 후 재전송", "요청 2회 · 중복 방지 번호 동일", async (r) => {
      await enter(r);
      typeText("이어서 말씀드릴게요");
      fake.rpc.mockRejectedValueOnce(new Error("network"));
      await click("보내기");
      expect(editor()?.value).toBe("이어서 말씀드릴게요");
      await click("다시 보내기");
      const writes = commands("send");
      return (
        "요청 " +
        writes.length +
        "회 · 중복 방지 번호 " +
        (writes[0]._nonce === writes[1]._nonce ? "동일" : "변경")
      );
    });
    run("서버가 수신한 뒤 응답 유실", "재전송 없이 대화에 반영", async (r) => {
      await enter(r);
      typeText(message.body);
      fake.rpc.mockImplementationOnce(async (p) => {
        r.messages = [{ ...message, mine: true, nonce: p._nonce }];
        throw Error("network");
      });
      await click("보내기");
      expect(editor()?.value).toBe("");
      return commands("send").length === 1 && has(message.body)
        ? "재전송 없이 대화에 반영"
        : "수신 불명";
    });
    run("로그인 권한 만료", "대화·초안 숨김 · 재시도 표시", async (r) => {
      r.messages = [message];
      await enter(r);
      typeText("임시 메시지");
      expect(has(message.body)).toBe(true);
      fake.rpc.mockResolvedValueOnce(failures);
      await update();
      expect(has("internal-only")).toBe(false);
      return (
        (!editor() && !has(message.body) ? "대화·초안 숨김" : "대화 잔존") +
        " · " +
        (button("다시 시도") ? "재시도 표시" : "재시도 없음")
      );
    });
    run("다른 예약의 응답 수신", "다른 예약 접근 차단", async (r) => {
      await enter(r);
      r.bookingId = ticketId;
      r.messages = [message];
      await update();
      return has("이 예약에 접근할 수 없어요") && !has(message.body)
        ? "다른 예약 접근 차단"
        : "불일치";
    });
    run("대화 중 계정 역할 변경", "기존 역할 대화 숨김", async (r) => {
      r.messages = [message];
      await enter(r);
      r.role = role === "teacher" ? "customer" : "teacher";
      await update();
      return has("이 예약에 접근할 수 없어요") && !has(message.body)
        ? "기존 역할 대화 숨김"
        : "불일치";
    });
    run("메시지 도착과 읽음 확인", "상대 메시지 표시 · 읽음 1번까지", async (r) => {
      await enter(r);
      r.messages = [message];
      await update();
      return (
        (has(message.body) ? "상대 메시지 표시" : "메시지 누락") +
        " · 읽음 " +
        commands("seen")[0]?._seen +
        "번까지"
      );
    });
    run("상담 종료 후 대화 다시 보기", "기록 열람 가능 · 추가 전송 불가", async (r) => {
      r.messages = [message];
      await enter(r);
      r.stage = "ended";
      await update();
      expect(has(message.body)).toBe(true);
      return "기록 열람 " + yesNo(link("상담 기록")) + " · 추가 전송 " + yesNo(editor());
    });
  }
  for (const kind of ["both_absent", "teacher_absent"] as const) {
    for (const [status, label] of [
      ["open", "운영팀 검토 대상"],
      ["closed", "검토 종료"],
      ["refund_pending", "환불 승인 · 송금 대기"],
      ["refunded", "환불 완료"],
    ] as const) {
      const guestJoined = kind === "teacher_absent";
      check(
        "미입장 처리",
        roles[role] + " · " + (guestJoined ? "고객만 입장" : "둘 다 미입장") + " · " + label,
        label,
        async () => {
          const room = makeRoom(role, "instant", {
            stage: "ended",
            joined: role === "customer" && guestJoined,
            peerJoined: role === "teacher" && guestJoined,
            endsAt: now,
          });
          fake.miss.mockResolvedValue(
            success({
              actorId: fake.actor,
              items: [
                {
                  bookingId,
                  kind,
                  status,
                  amount: 35000,
                  occurredAt: now,
                  guestJoined,
                  teacherJoined: false,
                  reason: "비공개 내부 메모",
                },
              ],
              hasMore: false,
            }),
          );
          await enter(room);
          expect(has("비공개 내부 메모")).toBe(false);
          expect(has(guestJoined ? "손님만" : "두 분 모두")).toBe(true);
          expect(has("35,000원")).toBe(status.startsWith("refund"));
          return (
            document.querySelector('[aria-label="실시간 상담 처리 상태"] [role="status"] p')
              ?.textContent ?? "안내 누락"
          );
        },
      );
    }
  }
}

const standard: Offer = {
  id: profile,
  name: "은하",
  price: 35000,
  online: true,
  free: true,
  waiting: 0,
  mine: true,
};
const queue: Ticket = {
  id: ticketId,
  counselorId: profile,
  name: standard.name,
  label: "새봄",
  price: 35000,
  position: 1,
  bookingId: null,
  state: "queued",
  deadline: at(900),
  createdAt: now,
};
const warning = {
  activeUntil: null,
  latest: { action: "warn", reason: "운영 알림", createdAt: now, until: null },
} as const;
const restricted = {
  activeUntil: at(600),
  latest: { action: "suspend", reason: "접수 제한", createdAt: now, until: at(600) },
} as const;
const desk = (actorId: string, options: Partial<Snapshot> = {}): Snapshot => ({
  actorId,
  serverTime: now,
  items: [],
  offers: [{ ...standard }],
  ...options,
});
function setupDesk(value: Snapshot) {
  fake.actor = value.actorId;
  fake.rpc.mockImplementation(async () => success(value));
}
const teacherDesk = async (value: Snapshot) => {
  setupDesk(value);
  await show(<InstantConsole counselorId={profile} />);
};
const customerDesk = async (value: Snapshot, selected: boolean) => {
  setupDesk(value);
  await show(<InstantPage counselorId={selected ? profile : undefined} />);
};
const day = {
  id: bookingId,
  is_instant: false,
  payment_environment: "live",
  reschedule_status: null,
  pending_reschedule_date: null,
  pending_reschedule_time: null,
  booking_date: "2026-12-24",
  booking_time: "00:00:00",
  duration_min: 30,
  party_size: 1,
  price: 35000,
  status: "confirmed",
};
const multiple = {
  actorId: teacher,
  profiles: [
    { id: ticketId, name: "겨울" },
    { id: profile, name: "은하" },
  ],
  hasHistoryAccess: true,
};
const dashboard = async (search: { profile?: string; date?: string } = {}) =>
  show(<TeacherDashboard search={search} change={vi.fn()} />);
const scheduleCases = [
  ["예약 시각 정각", "confirmed", "00:15", "상담방 열기"],
  ["상담 시작 15분 후", "confirmed", "00:00", "상담방 열기"],
  ["시작 시각 2분 전", "confirmed", "00:17", "입장 시간 확인"],
  ["전날 마감된 일정", "confirmed", "23:30", "상담 상태 확인"],
  ["입금 보고 전", "pending_payment", "00:17", ""],
  ["상담 완료", "completed", "00:00", "대화 내역 보기"],
  ["예약 취소", "cancelled", "00:10", ""],
  ["시험용 예약", "confirmed", "00:10", ""],
] as const;
for (const many of [false, true]) {
  for (const instant of [false, true]) {
    for (const [situation, status, time, label] of scheduleCases) {
      const action = instant && label === "입장 시간 확인" ? "상담방 열기" : label;
      const scenario = [
        many ? "여러 프로필 중 지정" : "단일 프로필 자동 선택",
        instant ? "실시간" : "예약",
        situation,
      ].join(" · ");
      check("선생님 일정", scenario, action || "상담방 링크 없음", async () => {
        setupDesk(desk(teacher));
        if (many) fake.profiles.mockResolvedValue(multiple);
        const date = time === "23:30" ? "2026-12-23" : day.booking_date;
        const test = situation === "시험용 예약";
        fake.day.mockResolvedValue([
          {
            ...day,
            booking_date: date,
            status,
            booking_time: time,
            is_instant: instant,
            payment_environment: test ? "test" : "live",
          },
        ]);
        await dashboard({
          profile: many ? profile : undefined,
          date: date === day.booking_date ? undefined : date,
        });
        expect(fake.day).toHaveBeenCalledWith({
          data: { actorId: teacher, counselorId: profile, date },
        });
        expect(has("은하")).toBe(true);
        const row = document.getElementById("teacher-booking-" + bookingId)!;
        expect(row).toHaveTextContent(instant ? "실시간 상담" : "예약 상담");
        // An instant slot reserves calendar capacity. It isn't a scheduled start.
        if (instant) expect(row).not.toHaveTextContent(time);
        else expect(row).toHaveTextContent(time);
        expect(has("실제 상담방 이용 불가")).toBe(test);
        expect(!!link("상담 기록")).toBe(!!action);
        return (
          row.querySelector('a[href="/consult-room/' + bookingId + '"]')?.textContent ??
          "상담방 링크 없음"
        );
      });
    }
  }
}
const agenda = (scenario: string, expected: string, work: () => Promise<string>) =>
  check("선생님 상담실 접근", scenario, expected, async () => {
    setupDesk(desk(teacher));
    return work();
  });
agenda("비로그인 방문", "로그인 후 상담실로 복귀", async () => {
  fake.actor = "";
  await dashboard();
  expect(fake.profiles).not.toHaveBeenCalled();
  return link("로그인").includes("redirectTo=%2Fcounselor-dashboard")
    ? "로그인 후 상담실로 복귀"
    : "복귀 경로 누락";
});
for (const history of [true, false]) {
  agenda(
    history ? "활동 중지 프로필" : "상담사 등록 전",
    history ? "이전 예약 조회" : "상담사 입점 신청",
    async () => {
      fake.profiles.mockResolvedValue({
        actorId: teacher,
        profiles: [],
        hasHistoryAccess: history,
      });
      await dashboard();
      expect(fake.day).not.toHaveBeenCalled();
      return link("담당 예약 내역")
        ? "이전 예약 조회"
        : link("상담사 입점 신청")
          ? "상담사 입점 신청"
          : "이동 경로 누락";
    },
  );
}
for (const invalid of [false, true]) {
  agenda(
    invalid ? "담당하지 않는 프로필 주소" : "여러 프로필 중 선택 전",
    "예약 조회 없이 선택 안내",
    async () => {
      fake.profiles.mockResolvedValue(multiple);
      await dashboard({ profile: invalid ? bookingId : undefined });
      expect(has(invalid ? "접근할 수 없어요" : "상담을 진행할 프로필")).toBe(true);
      return !fake.day.mock.calls.length && document.querySelector("select")
        ? "예약 조회 없이 선택 안내"
        : "조회 오류";
    },
  );
}
agenda("오늘 일정이 비어 있음", "빈 일정과 일정 관리 제공", async () => {
  await dashboard();
  return has("예약된 상담이 없어요") && link("일정 관리").includes("date=2026-12-24")
    ? "빈 일정과 일정 관리 제공"
    : "일정 확인 불가";
});
agenda("일정 변경 요청이 승인 대기 중", "원래 시간 유지 · 새 시각 표시", async () => {
  fake.day.mockResolvedValue([
    {
      ...day,
      reschedule_status: "pending",
      pending_reschedule_date: "2026-12-26",
      pending_reschedule_time: "15:30:00",
    },
  ]);
  await dashboard();
  return link("상담방 열기") && has("2026-12-26 15:30") && has("관리자 승인 대기")
    ? "원래 시간 유지 · 새 시각 표시"
    : "표시 오류";
});
agenda("취소와 미입금, 다음 예약이 섞인 일정", "현재 상담을 맨 위에 표시", async () => {
  fake.day.mockResolvedValue([
    { ...day, id: ticketId, status: "cancelled" },
    { ...day, id: customer, status: "pending_payment" },
    { ...day, id: teacher, booking_time: "10:30:00" },
    day,
  ]);
  await dashboard();
  const first = document.querySelector('[aria-label="날짜별 상담 목록"] li');
  return first?.textContent?.includes("지금 상담 시간")
    ? "현재 상담을 맨 위에 표시"
    : "첫 일정 오류";
});

for (const position of [1, 2, 20]) {
  for (const state of [
    "접수 중",
    "예약 중복",
    "접수 닫힘",
    "상담료 변경",
    "접수 정지",
    "대기 마감",
  ]) {
    const accept = position === 1 && state === "접수 중";
    const expired = state === "대기 마감";
    check(
      "선생님 대기열",
      position + "번째 요청 · " + state,
      "수락 " + yesNo(accept) + " · 거절 " + yesNo(!expired),
      async () => {
        const offer = {
          ...standard,
          waiting: position,
          price: state === "상담료 변경" ? 40000 : 35000,
          online: state !== "접수 닫힘",
          free: ["접수 중", "상담료 변경", "대기 마감"].includes(state),
        };
        const ticket = { ...queue, position, deadline: expired ? now : queue.deadline };
        await teacherDesk(
          desk(teacher, {
            offers: [offer],
            items: [ticket],
            discipline: state === "접수 정지" ? restricted : undefined,
          }),
        );
        const reason = expired
          ? "상태 확인 중"
          : state === "접수 정지"
            ? "접수 정지 중에는"
            : state === "상담료 변경"
              ? "신청 당시와 상담료"
              : state === "접수 닫힘"
                ? "접수를 열면"
                : position > 1
                  ? "먼저 신청한 손님"
                  : state === "예약 중복"
                    ? "다른 상담이나 휴무"
                    : "요청 받는 중";
        expect(has(reason)).toBe(true);
        return (
          "수락 " +
          yesNo(button("수락")?.disabled === false) +
          " · 거절 " +
          yesNo(button("거절")?.disabled === false)
        );
      },
    );
  }
}
for (const change of [
  "상담료 인상",
  "대기 만료",
  "신청 철회",
  "순서 변경",
  "접수 정지",
  "예약 중복",
]) {
  check(
    "수락 전 재확인",
    "수락 확인창이 열린 동안 " + change,
    "수락 확정 차단 · 요청 없음",
    async () => {
      const row = { ...queue };
      const value = desk(teacher, { items: [row] });
      await teacherDesk(value);
      await click("수락");
      expect(screen.getByRole("alertdialog")).toHaveTextContent("새봄 · 30분 · 35,000원");
      if (change === "상담료 인상") value.offers[0].price = 40000;
      if (change === "대기 만료") value.serverTime = row.deadline;
      if (change === "신청 철회") value.items = [];
      if (change === "순서 변경") row.position = 2;
      if (change === "접수 정지") value.discipline = restricted;
      if (change === "예약 중복") value.offers[0].free = false;
      await update();
      expect(has("신청 상태가 바뀌었어요")).toBe(true);
      return button("수락하기")?.disabled && !commands("accept").length
        ? "수락 확정 차단 · 요청 없음"
        : "수락 오류";
    },
  );
}
for (const state of ["pending_payment", "confirmed"] as const) {
  for (const calendar of ["같은 날", "다른 날", "조회 실패"]) {
    const paid = state === "confirmed";
    check(
      "상담실과 실시간 일정 연동",
      (paid ? "입장 가능" : "입금 대기") + " · " + calendar,
      (calendar === "같은 날" ? "일정으로 이동" : "접수함에 표시") +
        " · 상담방 " +
        (paid ? 1 : 0) +
        "개",
      async () => {
        const ticket = { ...queue, position: 0, state, bookingId };
        setupDesk(desk(teacher, { items: [ticket] }));
        if (calendar === "조회 실패") fake.day.mockRejectedValue(Error("연결 지연"));
        else if (calendar === "같은 날")
          fake.day.mockResolvedValue([{ ...day, status: state, is_instant: true }]);
        await dashboard({ date: calendar === "다른 날" ? "2026-12-25" : undefined });
        const jump = document.querySelector('a[href="#teacher-booking-' + bookingId + '"]');
        if (jump) expect(document.getElementById("teacher-booking-" + bookingId)).toBeTruthy();
        expect(has("새봄")).toBe(true);
        return (
          (jump ? "일정으로 이동" : "접수함에 표시") +
          " · 상담방 " +
          document.querySelectorAll('a[href="/consult-room/' + bookingId + '"]').length +
          "개"
        );
      },
    );
  }
}

for (const selected of [false, true]) {
  const where = selected ? "특정 선생님" : "전체 목록";
  for (const [condition, waiting, free] of [
    ["바로 신청", 0, true],
    ["대기 한 명", 1, true],
    ["마지막 한 자리", 19, true],
    ["대기 마감", 20, true],
    ["일시 중지", 2, false],
  ] as const) {
    for (const restriction of ["일반", "경고", "신청 정지"]) {
      const expected = free && waiting < 20 && restriction !== "신청 정지";
      check(
        "고객 실시간 신청",
        where + " · " + condition + " · " + restriction,
        "신청 " + yesNo(expected) + " · 예약과 문의 가능",
        async () => {
          const value = desk(customer, {
            offers: [{ ...standard, free, waiting }],
            discipline:
              restriction === "경고"
                ? warning
                : restriction === "신청 정지"
                  ? restricted
                  : undefined,
          });
          await customerDesk(value, selected);
          expect(has("운영팀 경고")).toBe(restriction === "경고");
          expect(has("새 실시간 신청 정지")).toBe(restriction === "신청 정지");
          expect(has("전체 보기")).toBe(selected);
          if (waiting && restriction !== "신청 정지")
            expect(has("대기 " + waiting + "명")).toBe(true);
          const available =
            link(expected ? "예약" : "예약 시간 보기").includes(profile) &&
            link("문의").includes(profile);
          return "신청 " + yesNo(button("실시간 신청")) + " · 예약과 문의 " + yesNo(available);
        },
      );
    }
  }
  const ticketCases: [Ticket["state"], number, string][] = [
    ["queued", 1, "대기 취소"],
    ["queued", 4, "대기 취소"],
    ["pending_payment", 0, "입금 안내 · 보고"],
    ["confirmed", 0, "상담방 열기"],
    ["withdrawn", 0, "대기 취소"],
    ["expired", 0, "대기 시간 만료"],
    ["declined", 0, "이번 접수가 종료됐어요"],
    ["cancelled", 0, "예약 상세"],
    ["ended", 0, "입장·환불 확인"],
    ["completed", 0, "대화 내역 보기"],
  ];
  const stateLabel = {
    queued: "수락 대기",
    pending_payment: "입금 보고 전",
    confirmed: "입금 반영",
    withdrawn: "대기 철회",
    expired: "신청 만료",
    declined: "선생님 거절",
    cancelled: "예약 취소",
    ended: "입장 마감",
    completed: "상담 완료",
  };
  for (const [state, position, label] of ticketCases) {
    check(
      "고객 신청 내역",
      where + " · " + stateLabel[state] + (position ? " " + position + "번째" : ""),
      label,
      async () => {
        const booked = ["pending_payment", "confirmed", "cancelled", "ended", "completed"].includes(
          state,
        );
        const active = ["queued", "pending_payment", "confirmed"].includes(state);
        const ticket = {
          ...queue,
          state,
          position,
          bookingId: booked ? bookingId : null,
          label: standard.name,
        };
        await customerDesk(desk(customer, { items: [ticket] }), selected);
        expect(has("실시간 신청") && !!button("실시간 신청")).toBe(!active);
        if (active) {
          expect(link("선생님께 문의")).toContain(profile);
          expect(document.querySelector('[aria-current="step"]')?.textContent).toBe(
            position ? "수락 대기" : state === "confirmed" ? "상담방 입장" : "입금 보고",
          );
        }
        if (state === "queued") expect(has("앞에 3명이 있어요")).toBe(position === 4);
        if (booked) expect(link(label)).toContain(bookingId);
        if (state === "expired" || state === "declined")
          expect(has("상담료가 청구되지 않아요")).toBe(true);
        return has(label) ? label : "안내 누락";
      },
    );
  }
}

for (const confirm of [false, true]) {
  for (const [start, finish, action] of [
    ["실시간 신청", "상담 신청", "request"],
    ["대기 취소", "취소하기", "withdraw"],
    ["미입금 취소", "취소하기", "withdraw"],
    ["수락", "수락하기", "accept"],
    ["거절", "거절하기", "decline"],
    ["접수 닫기", "접수 닫기", "close"],
  ] as const) {
    const owner = ["accept", "decline", "close"].includes(action);
    const change = confirm ? "확정" : "돌아가기";
    check(
      "실시간 요청 확인창",
      (owner ? "선생님" : "고객") + " · " + start + " · " + change,
      confirm ? "변경 요청 1회" : "변경 요청 없음",
      async () => {
        const initial: Ticket[] =
          action === "request"
            ? []
            : start === "미입금 취소"
              ? [{ ...queue, state: "pending_payment", bookingId }]
              : [queue];
        const value = desk(owner ? teacher : customer, { items: initial });
        if (owner) await teacherDesk(value);
        else await customerDesk(value, true);
        await click(start);
        const dialog = screen.getByRole("alertdialog");
        expect(commands(action)).toHaveLength(0);
        if (action === "decline" || action === "accept") expect(dialog).toHaveTextContent("새봄");
        if (action === "close") expect(dialog).toHaveTextContent("이미 수락한 상담은 유지");
        if (action === "request") expect(dialog).toHaveTextContent("35,000원");
        if (start === "미입금 취소") expect(dialog).toHaveTextContent("이미 이체했다면");
        const choice = Array.from(dialog.querySelectorAll("button")).find(
          (b) => b.textContent === (confirm ? finish : "돌아가기"),
        )!;
        await act(async () => {
          fireEvent.click(choice);
        });
        const sent = commands(action);
        if (sent.length) {
          expect(sent[0]._actor).toBe(owner ? teacher : customer);
          expect(sent[0]._counselor).toBe(profile);
          if (action === "request") {
            expect(sent[0]._price).toBe(35000);
            expect(sent[0]._request).toBeTruthy();
          } else if (action !== "close") expect(sent[0]._request).toBe(ticketId);
        }
        return sent.length ? "변경 요청 " + sent.length + "회" : "변경 요청 없음";
      },
    );
  }
}
for (const change of [
  "상담료 조정",
  "접수 종료",
  "잔여 자리 소진",
  "상담 시작",
  "다른 창에서 신청",
  "신청 정지",
]) {
  check("고객 신청 재확인", "신청 확인 중 " + change, "기존 신청 확정 차단", async () => {
    const value = desk(customer);
    await customerDesk(value, true);
    await click("실시간 신청");
    if (change === "상담료 조정") value.offers[0].price = 39000;
    if (change === "접수 종료") value.offers = [];
    if (change === "잔여 자리 소진") value.offers[0].waiting = 20;
    if (change === "상담 시작") value.offers[0].free = false;
    if (change === "다른 창에서 신청") value.items = [queue];
    if (change === "신청 정지") value.discipline = restricted;
    await update();
    expect(commands("request")).toHaveLength(0);
    return has("신청 상태가 바뀌었어요") && button("상담 신청")?.disabled
      ? "기존 신청 확정 차단"
      : "신청 차단 안 됨";
  });
}
for (const owned of [false, true]) {
  check(
    "실시간 접수 기기",
    "선생님 · " + (owned ? "현재 기기에서 접수" : "다른 기기에서 접수"),
    owned ? "자동 유지 안내" : "이 화면에서 이어받기",
    async () => {
      const value = desk(teacher, { offers: [{ ...standard, mine: owned }] });
      await teacherDesk(value);
      expect(!!button("접수 닫기")).toBe(true);
      if (!owned) {
        await click("이 화면에서 접수 이어받기");
        expect(commands("open")[0]._lease).toBeTruthy();
        expect(commands("open")[0]._counselor).toBe(profile);
      }
      return has("연결이 90초")
        ? "자동 유지 안내"
        : button("이 화면에서 접수 이어받기")
          ? "이 화면에서 이어받기"
          : "안내 누락";
    },
  );
}
