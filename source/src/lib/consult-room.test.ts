import { describe, expect, it, vi } from "vitest";
import {
  appendRoomPage,
  createRoomSync,
  remainingSeconds,
  RoomAccessError,
  type RoomParams,
} from "./consult-room";

const booking = "b7ffb2d8-5de2-4361-b661-5cb573564281";
const actor = "4c9ae9df-3a22-4015-a18d-4373f30f611b";
const nonce = "541a3935-f3e8-4aaa-866e-6755bfa809e5";
const base = {
  bookingId: booking,
  role: "customer",
  mode: "scheduled",
  counselorName: "달",
  stage: "active",
  serverTime: "2026-12-25T12:10:00+09:00",
  opensAt: "2026-12-25T12:00:00+09:00",
  endsAt: "2026-12-25T12:30:00+09:00",
  joined: true,
  peerJoined: true,
  peerSeen: 0,
  messages: [],
  hasMore: false,
};
const msg = (seq: number) => ({
  body: "메시지 " + seq,
  seq,
  mine: false,
  nonce,
  sentAt: base.serverTime,
});
const listener = () => ({ update: vi.fn(), denied: vi.fn(), failed: vi.fn(), settled: vi.fn() });
const flush = () => new Promise((resolve) => window.setTimeout(resolve, 0));

describe("예약과 실시간 상담방의 동기화", () => {
  it("uses the server clock, clamps expiry, and fails closed on a wrong participant or room", () => {
    const current = appendRoomPage(booking, null, base);
    expect(remainingSeconds(current, current.received + 3210)).toBe(1197);
    expect(remainingSeconds(current, current.received + 1201000)).toBe(0);
    expect(() => appendRoomPage(booking, current, { ...base, role: "teacher" })).toThrow(
      RoomAccessError,
    );
    expect(() => appendRoomPage(actor, null, base)).toThrow(RoomAccessError);
    expect(() => appendRoomPage(booking, null, { ...base, hasMore: true })).toThrow("empty_page");
    expect(() => appendRoomPage(booking, null, { ...base, messages: [msg(2), msg(1)] })).toThrow(
      "invalid_cursor",
    );
  });
  it("drains incremental pages and sends a seen receipt only for the visible, loaded tail", async () => {
    const handlers = listener();
    const calls: RoomParams[] = [];
    const client = createRoomSync(actor, booking, handlers, async (p) => {
      calls.push(p);
      if (p._after === 0) return { ...base, messages: [msg(1), msg(2)], hasMore: true };
      if (p._after === 2) return { ...base, messages: [msg(3)] };
      return base;
    });
    client.refresh();
    await flush();
    expect(calls.map((p) => p._after)).toEqual([0, 2]);
    expect(handlers.update.mock.lastCall?.[0].messages.map((m: { seq: number }) => m.seq)).toEqual([
      1, 2, 3,
    ]);
    const visible = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    try {
      client.acknowledge(3);
      visible.mockReturnValue("visible");
      client.acknowledge(4);
      client.acknowledge(3);
      client.acknowledge(3);
      await flush();
      expect(calls.slice(2)).toEqual([
        expect.objectContaining({ _action: "seen", _seen: 3, _after: 3 }),
      ]);
    } finally {
      visible.mockRestore();
      client.close();
    }
  });
  it("coalesces signals during a write, rejects double sends and never silently resubmits on timeout", async () => {
    const handlers = listener();
    const calls: RoomParams[] = [];
    const client = createRoomSync(actor, booking, handlers, async (p) => {
      calls.push(p);
      if (p._action === "send") throw new Error("timeout");
      return base;
    });
    client.refresh();
    await flush();
    const send = { action: "send" as const, body: "안녕하세요", nonce };
    expect(client.submit({ action: "finish" })).toBe(false);
    expect(client.submit({ ...send, body: "  " })).toBe(false);
    expect(client.submit({ ...send, body: "안".repeat(2001) })).toBe(false);
    expect(client.submit(send)).toBe(true);
    expect(client.submit(send)).toBe(false);
    client.refresh();
    client.refresh();
    await flush();
    expect(calls.map((p) => p._action)).toEqual(["read", "send", "read"]);
    expect(calls[1]).toMatchObject({ _nonce: nonce, _actor: actor, _booking: booking });
    expect(handlers.settled).toHaveBeenCalledWith(send, false);
    client.close();
  });
  it("clears a revoked scope, drops the queued message and ignores all later invalidations", async () => {
    const handlers = listener();
    const request = vi
      .fn()
      .mockResolvedValueOnce(base)
      .mockRejectedValueOnce(new RoomAccessError());
    const client = createRoomSync(actor, booking, handlers, request);
    client.refresh();
    await flush();
    client.refresh();
    expect(client.submit({ action: "send", body: "안녕하세요", nonce })).toBe(true);
    await flush();
    client.refresh();
    expect(request).toHaveBeenCalledTimes(2);
    expect(handlers.denied).toHaveBeenCalledTimes(1);
    expect(handlers.update).toHaveBeenCalledTimes(1);
    client.close();
  });
  it("does not deliver a late read after the account or booking changed", async () => {
    const handlers = listener();
    let signal: AbortSignal | undefined;
    const client = createRoomSync(actor, booking, handlers, async (_, s) => {
      signal = s;
      return base;
    });
    client.refresh();
    client.close();
    await flush();
    expect(signal?.aborted).toBe(true);
    expect(handlers.update).not.toHaveBeenCalled();
  });
});
