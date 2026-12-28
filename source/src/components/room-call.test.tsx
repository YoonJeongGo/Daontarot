import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RoomCall } from "./room-call";

const fx = vi.hoisted(() => ({ rpc: vi.fn(), media: vi.fn(), send: vi.fn(), session: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: fx.rpc, auth: { getSession: fx.session } },
}));
const bookingId = "10000000-0000-4000-8000-000000000001";
const actorId = "20000000-0000-4000-8000-000000000002";
const id = "30000000-0000-4000-8000-000000000003";
const idle = { stage: "idle", mine: false, callId: null, kind: null, signals: [] };
const incoming = { stage: "ringing", mine: false, callId: id, kind: "video", signals: [] };
const answer = { seq: 7, data: { description: { type: "answer", sdp: "peer answer" } } };
const offer = { seq: 4, data: { description: { type: "offer", sdp: "peer offer" } } };
const ice = { seq: 5, data: { candidate: { candidate: "c", sdpMid: "0" } } };
const completed = { ...incoming, stage: "connected", signals: [offer, ice] };
const track = (kind: string) => ({ kind, enabled: true, stop: vi.fn() });
class Stream {
  tracks: ReturnType<typeof track>[] = [];
  getTracks() {
    return this.tracks;
  }
  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === "video");
  }
  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === "audio");
  }
  addTrack(value: ReturnType<typeof track>) {
    this.tracks.push(value);
  }
}
const connections: Peer[] = [];
let local: Stream;
class Peer {
  constructor(public config: RTCConfiguration) {
    connections.push(this);
  }
  close = vi.fn();
  addTrack = vi.fn();
  addIceCandidate = vi.fn();
  createOffer = vi.fn(async () => ({ type: "offer", sdp: "local offer" }));
  createAnswer = vi.fn(async () => ({ type: "answer", sdp: "local answer" }));
  localDescription?: RTCSessionDescriptionInit;
  remoteDescription?: RTCSessionDescriptionInit;
  setLocalDescription = vi.fn(async (desc: RTCSessionDescriptionInit) => {
    this.localDescription = desc;
    this.onicecandidate?.({
      candidate: { toJSON: () => ({ candidate: "local candidate", sdpMid: "0" }) },
    });
  });
  setRemoteDescription = vi.fn(async (desc: RTCSessionDescriptionInit) => {
    this.remoteDescription = desc;
  });
  connectionState = "new";
  onconnectionstatechange?: () => void;
  onicecandidate?: (event: unknown) => void;
  ontrack?: (event: unknown) => void;
}
function rpc(value: unknown) {
  fx.send.mockResolvedValue({ data: value, error: null });
}
async function mount() {
  const view = render(<RoomCall actorId={actorId} bookingId={bookingId} role="customer" />);
  await act(async () => {});
  return view;
}
async function click(name: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
}
async function tick(ms = 2000) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
function requests() {
  return fx.rpc.mock.calls.map(([, params]) => params);
}
const originalDevices = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
beforeEach(() => {
  connections.length = 0;
  vi.useFakeTimers();
  vi.stubEnv("VITE_CALL_STUN_URL", "");
  vi.stubEnv("VITE_CALL_ICE_ENDPOINT", "");
  vi.stubGlobal("MediaStream", Stream);
  vi.stubGlobal("RTCPeerConnection", Peer);
  vi.stubGlobal("isSecureContext", true);
  Object.defineProperty(navigator, "mediaDevices", {
    value: { getUserMedia: fx.media },
    configurable: true,
  });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  fx.rpc.mockImplementation(() => ({ abortSignal: fx.send }));
  local = new Stream();
  local.tracks = [track("audio"), track("video")];
  fx.media.mockResolvedValue(local);
  rpc(idle);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  if (originalDevices) Object.defineProperty(navigator, "mediaDevices", originalDevices);
  else Reflect.deleteProperty(navigator, "mediaDevices");
});
describe("optional in-room audio and video", () => {
  it("rechecks access when the other party closes the room during call polling", async () => {
    const refresh = vi.fn();
    fx.send.mockResolvedValueOnce({ data: null, error: { code: "42501" } });
    render(
      <RoomCall
        actorId={actorId}
        bookingId={bookingId}
        role="customer"
        onAccessChanged={refresh}
      />,
    );
    await act(async () => {});
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.getByText("상담 진행 상태를 다시 확인하고 있어요.")).toBeVisible();
    expect(screen.getByRole("button", { name: "음성 통화 요청" })).toBeDisabled();
    expect(screen.queryByText(/채팅은 계속/)).not.toBeInTheDocument();
    expect(fx.media).not.toHaveBeenCalled();
    await tick(4000);
    expect(screen.getByRole("button", { name: "음성 통화 요청" })).toBeEnabled();
  });
  it("disables calls without a secure WebRTC environment", async () => {
    vi.stubGlobal("isSecureContext", false);
    await mount();
    expect(screen.getByText(/지원하지 않아요/)).toBeVisible();
    expect(fx.rpc).not.toHaveBeenCalled();
    expect(fx.media).not.toHaveBeenCalled();
  });
  it("declines without capturing and never auto-joins a call from another tab", async () => {
    rpc(incoming);
    await mount();
    expect(screen.getByText(/영상 통화를 요청/)).toBeVisible();
    rpc(idle);
    await click("거절");
    expect(requests().at(-1)).toMatchObject({
      _action: "decline",
      _call: id,
      _actor: actorId,
      _booking: bookingId,
    });
    rpc(completed);
    await tick();
    expect(screen.getByText(/다른 창/)).toBeVisible();
    expect(fx.media).not.toHaveBeenCalled();
  });
  it("waits for inviter and recipient consent, deduplicates answers and closes on network loss", async () => {
    vi.spyOn(crypto, "randomUUID").mockReturnValue(id);
    await mount();
    const origin = { ...incoming, mine: true, kind: "audio" };
    rpc(origin);
    await click("음성 통화 요청");
    expect(requests().at(-1)).toMatchObject({ _action: "invite", _call: id, _kind: "audio" });
    expect(fx.media).not.toHaveBeenCalled();
    const ok = { ...origin, stage: "connected" };
    rpc(ok);
    await tick();
    expect(fx.media).toHaveBeenCalledWith({ audio: true, video: false });
    expect(connections.at(-1)!.config).toEqual({ iceServers: [] });
    const signals = requests().filter((r) => r._action === "signal");
    expect(signals.map((r) => r._data)).toEqual([
      { description: { type: "offer", sdp: "local offer" } },
      { candidate: { candidate: "local candidate", sdpMid: "0" } },
    ]);
    rpc({ ...ok, signals: [answer] });
    await tick(8000);
    expect(connections.at(-1)!.setRemoteDescription).toHaveBeenCalledTimes(1);
    expect(requests().at(-1)).toMatchObject({ _action: "pulse", _after: 7 });
    act(() => {
      connections.at(-1)!.connectionState = "connected";
      connections.at(-1)!.onconnectionstatechange?.();
    });
    expect(screen.getByText("음성 통화 중")).toBeVisible();
    rpc(idle);
    await act(async () => {
      connections.at(-1)!.connectionState = "disconnected";
      connections.at(-1)!.onconnectionstatechange?.();
    });
    expect(requests().at(-1)).toMatchObject({ _action: "hangup", _call: id });
    expect(connections.at(-1)!.close).toHaveBeenCalledOnce();
    expect(local.tracks[0].stop).toHaveBeenCalledOnce();
  });
  it("answers an offer, adds ICE, toggles devices and stops local and remote tracks on hangup", async () => {
    rpc(incoming);
    await mount();
    expect(fx.media).not.toHaveBeenCalled();
    rpc(completed);
    await click("수락");
    expect(requests()[1]).toMatchObject({ _action: "accept", _call: id });
    expect(fx.media).toHaveBeenCalledWith({ audio: true, video: true });
    expect(connections.at(-1)!.setRemoteDescription).toHaveBeenCalledWith(offer.data.description);
    expect(connections.at(-1)!.addIceCandidate).toHaveBeenCalledWith(ice.data.candidate);
    expect(connections.at(-1)!.createAnswer).toHaveBeenCalledOnce();
    const remote = track("audio");
    await act(async () => {
      connections.at(-1)!.ontrack?.({ track: remote });
    });
    await click("음소거");
    await click("카메라 끄기");
    expect(local.tracks.every((t) => !t.enabled)).toBe(true);
    await click("음소거 해제");
    await click("카메라 켜기");
    expect(local.tracks.every((t) => t.enabled)).toBe(true);
    rpc(idle);
    await click("통화 종료");
    expect(connections.at(-1)!.close).toHaveBeenCalledOnce();
    expect(remote.stop).toHaveBeenCalledOnce();
    expect(local.tracks.every((t) => t.stop.mock.calls.length === 1)).toBe(true);
  });
  it("releases late permissions even after leaving the consultation", async () => {
    let resolve!: (s: Stream) => void;
    fx.media.mockReturnValueOnce(
      new Promise<Stream>((r) => {
        resolve = r;
      }),
    );
    rpc(incoming);
    const view = await mount();
    rpc(completed);
    await click("수락");
    rpc(idle);
    view.unmount();
    await act(async () => {
      resolve(local);
    });
    expect(requests().at(-1)).toMatchObject({ _action: "hangup" });
    expect(local.tracks.every((t) => t.stop.mock.calls.length === 1)).toBe(true);
    expect(requests().some((r) => r._action === "signal")).toBe(false);
  });
  it("honors remote hangup and does not capture again on a reconnected tab", async () => {
    rpc(incoming);
    await mount();
    rpc(completed);
    await click("수락");
    rpc(idle);
    await tick();
    expect(connections.at(-1)!.close).toHaveBeenCalledOnce();
    rpc(completed);
    await tick();
    expect(fx.media).toHaveBeenCalledOnce();
  });
  it("handles denied permissions and leaves the text conversation available", async () => {
    rpc(incoming);
    await mount();
    fx.media.mockRejectedValueOnce(Object.assign(new Error(), { name: "NotAllowedError" }));
    rpc(completed);
    await click("수락");
    expect(screen.getByText(/브라우저 권한/)).toBeVisible();
    expect(requests().at(-1)).toMatchObject({ _action: "hangup" });
  });

  it("never sends credentials to a cross-origin endpoint", async () => {
    vi.stubEnv("VITE_CALL_ICE_ENDPOINT", "https://external.invalid/ice");
    const get = vi.fn();
    vi.stubGlobal("fetch", get);
    rpc(incoming);
    await mount();
    rpc(completed);
    await click("수락");
    expect(get).not.toHaveBeenCalled();
    expect(fx.session).not.toHaveBeenCalled();
    expect(fx.media).not.toHaveBeenCalled();
    expect(requests().at(-1)).toMatchObject({ _action: "hangup" });
  });
  it("obtains relay credentials only after consent, uses same-origin fetch without caching", async () => {
    vi.stubEnv("VITE_CALL_ICE_ENDPOINT", "/ice");
    fx.session.mockResolvedValue({
      data: { session: { access_token: "mock", user: { id: actorId } } },
    });
    const iceServers = [
      { urls: ["turns:relay.invalid:1234"], username: "temporary", credential: "test" },
    ];
    const get = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ iceServers }) });
    vi.stubGlobal("fetch", get);
    rpc(incoming);
    await mount();
    expect(get).not.toHaveBeenCalled();
    rpc(completed);
    await click("수락");
    expect(get).toHaveBeenCalledWith(
      new URL("/ice", window.location.origin),
      expect.objectContaining({
        mode: "same-origin",
        credentials: "same-origin",
        redirect: "error",
        cache: "no-store",
        headers: {
          Authorization: "Bearer mock",
          "X-Consult-Actor": actorId,
          "X-Consult-Booking": bookingId,
          "X-Consult-Call": id,
        },
      }),
    );
    expect(connections.at(-1)!.config).toEqual({ iceServers });
  });
  it("keeps optional STUN available without a relay endpoint or session lookup", async () => {
    const urls = "stun:relay.example.invalid:3478";
    vi.stubEnv("VITE_CALL_STUN_URL", urls);
    rpc(incoming);
    await mount();
    rpc(completed);
    await click("수락");
    expect(fx.session).not.toHaveBeenCalled();
    expect(connections.at(-1)!.config).toEqual({ iceServers: [{ urls }] });
  });
  it("does not send another user's token if the active account changes", async () => {
    vi.stubEnv("VITE_CALL_ICE_ENDPOINT", "/api/public/consult/ice");
    fx.session.mockResolvedValue({
      data: { session: { access_token: "mock", user: { id: bookingId } } },
    });
    const get = vi.fn();
    vi.stubGlobal("fetch", get);
    rpc(incoming);
    await mount();
    rpc(completed);
    await click("수락");
    expect(get).not.toHaveBeenCalled();
    expect(fx.media).not.toHaveBeenCalled();
    expect(requests().at(-1)).toMatchObject({ _action: "hangup" });
  });
  it("ends a refused relay request before accessing the camera or microphone", async () => {
    vi.stubEnv("VITE_CALL_ICE_ENDPOINT", "/api/public/consult/ice");
    fx.session.mockResolvedValue({
      data: { session: { access_token: "mock", user: { id: actorId } } },
    });
    const get = vi.fn().mockResolvedValue({ ok: false, status: 403 });
    vi.stubGlobal("fetch", get);
    rpc(incoming);
    await mount();
    rpc(completed);
    await click("수락");
    expect(get).toHaveBeenCalledOnce();
    expect(fx.media).not.toHaveBeenCalled();
    expect(requests().at(-1)).toMatchObject({ _action: "hangup" });
  });
  it("releases all devices after a connection times out", async () => {
    rpc(incoming);
    await mount();
    rpc(completed);
    await click("수락");
    await tick(45000);
    expect(local.tracks.every((t) => t.stop.mock.calls.length === 1)).toBe(true);
    expect(requests().at(-1)).toMatchObject({ _action: "hangup" });
  });
});
