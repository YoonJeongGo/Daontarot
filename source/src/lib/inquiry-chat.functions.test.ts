import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  actorId: "10000000-0000-4000-8000-000000000001",
}));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate = (value: unknown): unknown => value;
    const builder = {
      middleware: () => builder,
      inputValidator: (fn: typeof validate) => {
        validate = fn;
        return builder;
      },
      handler: (fn: (opts: unknown) => unknown) => (options: { data: unknown }) =>
        fn({
          data: validate(options.data),
          context: { userId: mocks.actorId, supabase: { rpc: mocks.rpc } },
        }),
    };
    return builder;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
import {
  getInquiryRestrictionFn,
  inquiryPhoneTrialFn,
  getInquiryMessagesFn,
  sendInquiryMessageFn,
  listInquiryRoomsByStatusFn,
  listInquiryRoomsFn,
  restrictInquiryPeerFn,
} from "./inquiry-chat.functions";

const roomId = "30000000-0000-4000-8000-000000000001";
const counselorId = "40000000-0000-4000-8000-000000000001";
const otherActor = "10000000-0000-4000-8000-000000000002";
const room = {
  id: roomId,
  counselorId,
  peerLabel: "합성 상담사",
  amCustomer: true,
  lastSeq: 2,
  updatedAt: "2026-11-06T00:00:00Z",
  lastMessagePreview: "저장된 대화",
  readSeq: 0,
  peerReadSeq: 1,
  unreadCount: 1,
  canSend: false,
  peerRestrictedByMe: true,
  bookingIds: [],
  purpose: { kind: "usage", bookingId: null, revision: 1, updatedAt: "2026-11-06T00:00:00Z" },
  inboxStatus: "inquiry",
  representativeBooking: null,
};
const result = (overrides: Record<string, unknown> = {}) => ({
  actorId: mocks.actorId,
  items: [room],
  total: 1,
  page: 1,
  size: 20,
  counts: { all: 1, inquiry: 1, pending: 0, confirmed: 0, completed: 0, cancelled: 0 },
  ...overrides,
});
const restrict = (extra: Record<string, unknown> = {}) =>
  Promise.resolve().then(() =>
    restrictInquiryPeerFn({
      data: { roomId, restricted: false, reason: "내 수신 제한 해제", revision: 1, ...extra },
    }),
  );
beforeEach(() => {
  mocks.rpc.mockReset();
});
it("binds trial RPC calls to the authenticated account, room, synthetic provider and request", async () => {
  const data = {
    actorId: mocks.actorId,
    roomId,
    action: "request" as const,
    requestId: counselorId,
  };
  await expect(inquiryPhoneTrialFn({ data: { ...data, actorId: otherActor } })).rejects.toThrow(
    "계정이 변경",
  );
  expect(mocks.rpc).not.toHaveBeenCalled();
  const time = "2026-12-01T00:00:00+00:00";
  const row = {
    actorId: mocks.actorId,
    roomId,
    provider: "synthetic",
    request: { id: counselorId, status: "requested", requestedAt: time, withdrawnAt: null },
  };
  for (const bad of [
    { actorId: otherActor },
    { roomId: counselorId },
    { provider: "live" },
    { request: { ...row.request, id: roomId } },
  ]) {
    mocks.rpc.mockResolvedValueOnce({ data: { ...row, ...bad }, error: null });
    await expect(inquiryPhoneTrialFn({ data })).rejects.toThrow();
  }
  mocks.rpc.mockResolvedValueOnce({ data: row, error: null });
  expect(await inquiryPhoneTrialFn({ data })).toEqual(row);
  expect(mocks.rpc).toHaveBeenLastCalledWith("inquiry_phone_trial", {
    _room_id: roomId,
    _expected_actor_id: mocks.actorId,
    _action: "request",
    _request_id: counselorId,
  });
});

describe("participant restriction RPC response boundary (mock provider, not actual Auth)", () => {
  it("projects both independent direction flags and preserves list state with one caller-bound RPC", async () => {
    mocks.rpc.mockResolvedValue({
      data: result({
        items: [
          {
            ...room,
            restrictionReason: "비공개 사유",
            adminNote: "관리 메모",
            actorId: otherActor,
          },
        ],
      }),
      error: null,
    });
    const actual = await listInquiryRoomsByStatusFn({
      data: { query: " 상담사 ", status: "all", page: 2 },
    });
    expect(actual).toEqual(result());
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("list_inquiry_rooms_by_status", {
      _query: "상담사",
      _status: "all",
      _page: 2,
    });
    expect(JSON.stringify(actual)).not.toMatch(/비공개 사유|관리 메모/);
  });
  it.each([undefined, null, "false", 0])(
    "does not turn missing or invalid own-restriction data (%s) into false",
    async (flag) => {
      mocks.rpc.mockResolvedValue({
        data: result({ items: [{ ...room, peerRestrictedByMe: flag }] }),
        error: null,
      });
      await expect(listInquiryRoomsByStatusFn({ data: {} })).rejects.toThrow(
        "상태를 확인하지 못했어요",
      );
      await expect(listInquiryRoomsFn({ data: {} })).rejects.toThrow("상태를 확인하지 못했어요");
    },
  );
  it("does not infer send permission from the own restriction flag or accept a different actor's response", async () => {
    mocks.rpc.mockResolvedValue({
      data: result({ items: [{ ...room, canSend: undefined }] }),
      error: null,
    });
    await expect(listInquiryRoomsByStatusFn({ data: {} })).rejects.toThrow(
      "상태를 확인하지 못했어요",
    );
    mocks.rpc.mockResolvedValue({ data: result({ actorId: otherActor }), error: null });
    await expect(listInquiryRoomsByStatusFn({ data: {} })).rejects.toThrow(
      "상태를 확인하지 못했어요",
    );
  });
  it("rejects caller injection before RPC for list, detail and desired-state writes", async () => {
    await expect(
      Promise.resolve().then(() =>
        listInquiryRoomsByStatusFn({ data: { actorId: otherActor } as never }),
      ),
    ).rejects.toThrow();
    await expect(
      Promise.resolve().then(() =>
        getInquiryRestrictionFn({ data: { roomId, actorId: otherActor } as never }),
      ),
    ).rejects.toThrow();
    await expect(restrict({ actorId: otherActor })).rejects.toThrow();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("returns only the authenticated actor's own detail, rejects unknown state and mismatched actors", async () => {
    const own = { actorId: mocks.actorId, restricted: true, reason: "내 사유", revision: 1 };
    mocks.rpc.mockResolvedValue({
      data: { ...own, peerReason: "상대 사유", adminNote: "관리 메모" },
      error: null,
    });
    expect(await getInquiryRestrictionFn({ data: { roomId } })).toEqual(own);
    for (const patch of [
      { restricted: null },
      { restricted: undefined },
      { actorId: otherActor },
    ]) {
      mocks.rpc.mockResolvedValue({ data: { ...own, ...patch }, error: null });
      await expect(getInquiryRestrictionFn({ data: { roomId } })).rejects.toThrow(
        "상태를 확인하지 못했어요",
      );
    }
  });
  it("forwards desired state and expected revision once, acknowledges only the matching actor and next revision", async () => {
    mocks.rpc.mockResolvedValue({ data: { actorId: mocks.actorId, revision: 2 }, error: null });
    expect(await restrict()).toEqual({ actorId: mocks.actorId, revision: 2 });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("restrict_inquiry_peer", {
      _room_id: roomId,
      _restricted: false,
      _reason: "내 수신 제한 해제",
      _revision: 1,
    });
    for (const receipt of [
      { actorId: otherActor, revision: 2 },
      { actorId: mocks.actorId, revision: 1 },
      { actorId: mocks.actorId, revision: 3 },
    ]) {
      mocks.rpc.mockResolvedValue({ data: receipt, error: null });
      await expect(restrict()).rejects.toThrow("상태를 확인하지 못했어요");
    }
  });
  it("does not retry or invert a failed or lost write, and preserves the server conflict signal", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "INQUIRY_CONFLICT" } });
    await expect(restrict()).rejects.toThrow("다른 변경이 먼저 저장");
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    mocks.rpc.mockReset().mockRejectedValue(new Error("응답 유실"));
    await expect(restrict()).rejects.toThrow("응답 유실");
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
});

describe("문의 메시지 조회와 발송", () => {
  const data = {
    roomId,
    body: "질문",
    expectedActorId: mocks.actorId,
    requestId: "40000000-0000-4000-8000-000000000001",
  };
  it("계정이 바뀐 경우 서버가 발송을 차단하고 수신 확인에 이상이 있으면 실패로 처리한다", async () => {
    await expect(
      sendInquiryMessageFn({ data: { ...data, expectedActorId: otherActor } }),
    ).rejects.toThrow("계정이 변경");
    expect(mocks.rpc).not.toHaveBeenCalled();
    for (const receipt of [
      { actorId: otherActor, seq: 1, duplicate: false },
      { actorId: mocks.actorId, seq: 0, duplicate: true },
    ]) {
      mocks.rpc.mockResolvedValueOnce({ data: receipt, error: null });
      await expect(sendInquiryMessageFn({ data })).rejects.toThrow("문의 상태");
    }
    expect(mocks.rpc).toHaveBeenCalledWith("send_inquiry_message", {
      _room_id: roomId,
      _body: data.body,
      _request_id: data.requestId,
    });
  });
  it("다른 방이나 불명확한 권한을 거부하고 필요한 메시지 필드만 반환한다", async () => {
    const page = {
      actorId: mocks.actorId,
      room,
      messages: [
        { seq: 2, mine: false, body: "답변", createdAt: room.updatedAt, internal: "비공개" },
      ],
      hasMore: false,
      hasEarlier: true,
    };
    const get = () => getInquiryMessagesFn({ data: { roomId } });
    for (const invalid of [
      { ...room, id: counselorId },
      { ...room, canSend: undefined },
    ]) {
      mocks.rpc.mockResolvedValueOnce({ data: { ...page, room: invalid }, error: null });
      await expect(get()).rejects.toThrow();
    }
    mocks.rpc.mockResolvedValueOnce({ data: page, error: null });
    const result = await get();
    expect(result.messages[0].body).toBe("답변");
    expect(result.messages[0]).not.toHaveProperty("internal");
  });
});
