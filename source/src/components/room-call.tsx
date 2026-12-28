import { useEffect, useRef, useState } from "react";
import { Mic, MicOff, Phone, PhoneOff, Video, VideoOff } from "lucide-react";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "./ui/button";

type Props = {
  bookingId: string;
  actorId: string;
  role: "customer" | "teacher";
  onAccessChanged?: () => void;
};
type Kind = "audio" | "video";
type Action = "read" | "invite" | "accept" | "decline" | "hangup" | "pulse" | "signal";
const signal = z.union([
  z.object({
    description: z.object({ type: z.enum(["offer", "answer"]), sdp: z.string().min(1) }),
  }),
  z.object({
    candidate: z.object({
      candidate: z.string(),
      sdpMid: z.string().nullish(),
      sdpMLineIndex: z.number().int().nullish(),
      usernameFragment: z.string().nullish(),
    }),
  }),
]);
const snapshot = z.object({
  callId: z.string().uuid().nullable(),
  kind: z.enum(["audio", "video"]).nullable(),
  stage: z.enum(["idle", "ringing", "connected"]),
  mine: z.boolean(),
  signals: z.array(z.object({ seq: z.number().int().positive(), data: signal })),
});
type Signal = z.infer<typeof signal>;
type State = Pick<z.infer<typeof snapshot>, "stage" | "callId" | "mine" | "kind"> & {
  busy: boolean;
  status: string;
  local?: MediaStream;
  remote?: MediaStream;
  mic: boolean;
  camera: boolean;
};
const idle: State = {
  callId: null,
  kind: null,
  stage: "idle",
  mine: false,
  busy: false,
  status: "",
  mic: true,
  camera: true,
};
const label = (kind: Kind | null) => (kind === "video" ? "영상 통화" : "음성 통화");
type Api = {
  rpc(
    name: "consult_call",
    params: Record<string, unknown>,
  ): {
    abortSignal(signal: AbortSignal): PromiseLike<{ data: unknown; error: unknown }>;
  };
};

// Optional, deployment-provided ICE. Credentials never come from a public build setting.
type CallScope = Pick<Props, "actorId" | "bookingId"> & { callId: string };
async function iceServers(abort: AbortSignal, scope: CallScope): Promise<RTCIceServer[]> {
  const endpoint = import.meta.env.VITE_CALL_ICE_ENDPOINT?.trim();
  const stun = import.meta.env.VITE_CALL_STUN_URL?.trim();
  if (!endpoint) return stun && /^stuns?:[^\s@/]+$/i.test(stun) ? [{ urls: stun }] : [];
  const url = new URL(endpoint, window.location.origin);
  if (url.origin !== window.location.origin || url.username || url.password) throw Error("ice");
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session?.access_token || session.user.id !== scope.actorId || abort.aborted)
    throw Error("ice");
  const response = await fetch(url, {
    mode: "same-origin",
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
    signal: abort,
    headers: {
      Authorization: "Bearer " + session.access_token,
      "X-Consult-Actor": scope.actorId,
      "X-Consult-Booking": scope.bookingId,
      "X-Consult-Call": scope.callId,
    },
  });
  if (!response.ok) throw Error("ice");
  const address = z.string().regex(/^(?:turns?|stuns?):[^\s@/]+$/i);
  return z
    .object({
      iceServers: z
        .array(
          z.object({
            urls: z.union([address, z.array(address).min(1)]),
            username: z.string().optional(),
            credential: z.string().optional(),
          }),
        )
        .max(12),
    })
    .parse(await response.json()).iceServers;
}

function release(stream?: MediaStream) {
  stream?.getTracks().forEach((track) => {
    track.onended = null;
    track.stop();
  });
}

// One negotiation per explicit local choice. Neither polling nor another tab may
// grant this tab permission to open the microphone or camera.
function createMedia(
  scope: CallScope,
  mine: boolean,
  kind: Kind,
  post: (message: Signal) => Promise<void>,
  update: (patch: Partial<State>) => void,
  fail: (message: string) => void,
) {
  const abort = new AbortController();
  let pc: RTCPeerConnection | undefined;
  let local: MediaStream | undefined;
  let remote: MediaStream | undefined;
  let ready = false;
  let receiving = false;
  const waiting: Signal[] = [];
  const earlyIce: RTCIceCandidateInit[] = [];
  let outgoing = Promise.resolve();
  let announced = false;
  const candidates: (RTCIceCandidateInit & { candidate: string })[] = [];
  const lost = "통화 연결이 끊어졌어요. 채팅으로 계속하거나 다시 요청해 주세요.";
  const deadline = window.setTimeout(
    () => fail("통화를 연결하지 못했어요. 기기 권한과 네트워크를 확인해 주세요."),
    45000,
  );
  const live = () => !abort.signal.aborted;
  function send(message: Signal) {
    outgoing = outgoing
      .then(async () => {
        if (live()) await post(message);
      })
      .catch(() => {
        if (live()) fail(lost);
      });
  }
  async function announce(connection: RTCPeerConnection, description: RTCSessionDescriptionInit) {
    if (!live()) return;
    await connection.setLocalDescription(description);
    if (!live() || !connection.localDescription) return;
    const { type, sdp } = connection.localDescription;
    if (type !== "offer" && type !== "answer") throw Error("description");
    send({ description: { type, sdp } });
    announced = true;
    for (const candidate of candidates.splice(0)) send({ candidate });
  }
  async function drain() {
    if (!pc || !ready || receiving || !live()) return;
    receiving = true;
    try {
      while (waiting.length && live()) {
        const item = waiting.shift()!;
        if ("candidate" in item) {
          if (pc.remoteDescription) await pc.addIceCandidate(item.candidate);
          else earlyIce.push(item.candidate);
        } else {
          if (pc.remoteDescription || item.description.type !== (mine ? "answer" : "offer"))
            throw Error("unexpected_sdp");
          await pc.setRemoteDescription(item.description);
          for (const candidate of earlyIce.splice(0)) {
            if (!live()) return;
            await pc.addIceCandidate(candidate);
          }
          if (!mine && live()) await announce(pc, await pc.createAnswer());
        }
      }
    } catch {
      if (live()) fail(lost);
    } finally {
      receiving = false;
    }
  }
  async function start() {
    try {
      const servers = await iceServers(abort.signal, scope);
      if (!live()) return;
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: kind === "video",
      });
      if (!live()) {
        release(stream);
        return;
      }
      local = stream;
      const connection = new RTCPeerConnection({ iceServers: servers });
      pc = connection;
      remote = new MediaStream();
      connection.ontrack = ({ track }) => {
        if (!live() || (kind === "audio" && track.kind === "video")) {
          track.stop();
          return;
        }
        track.onended = () => {
          if (live()) fail(lost);
        };
        remote!.addTrack(track);
        update({ remote });
      };
      connection.onicecandidate = (event) => {
        if (!event.candidate || !live()) return;
        const serialized = event.candidate.toJSON();
        if (typeof serialized.candidate !== "string") return;
        const candidate = { ...serialized, candidate: serialized.candidate };
        if (announced) send({ candidate });
        else candidates.push(candidate);
      };
      connection.onconnectionstatechange = () => {
        if (!live()) return;
        if (connection.connectionState === "connected") {
          window.clearTimeout(deadline);
          update({ status: label(kind) + " 중" });
        } else if (["disconnected", "failed", "closed"].includes(connection.connectionState))
          fail(lost);
      };
      connection.oniceconnectionstatechange = () => {
        if (live() && ["disconnected", "failed", "closed"].includes(connection.iceConnectionState))
          fail(lost);
      };
      for (const track of stream.getTracks()) {
        track.onended = () => {
          if (live()) fail("기기 연결이 끊어져 통화를 종료했어요.");
        };
        connection.addTrack(track, stream);
      }
      update({ local: stream, status: "상대방과 연결 중…" });
      if (mine) await announce(connection, await connection.createOffer());
      ready = true;
      void drain();
    } catch (e) {
      if (!live()) return;
      if (
        e instanceof Error &&
        ["NotAllowedError", "NotFoundError", "NotReadableError"].includes(e.name)
      ) {
        fail(
          (kind === "video" ? "카메라와 마이크" : "마이크") +
            "를 사용할 수 없어요. 기기와 브라우저 권한을 확인해 주세요.",
        );
      } else fail("통화를 시작하지 못했어요. 연결 설정을 확인해 주세요.");
    }
  }
  void start();
  return {
    receive(message: Signal) {
      waiting.push(message);
      void drain();
    },
    close() {
      abort.abort();
      window.clearTimeout(deadline);
      if (pc) {
        pc.onconnectionstatechange =
          pc.oniceconnectionstatechange =
          pc.onicecandidate =
          pc.ontrack =
            null;
        pc.close();
      }
      release(local);
      release(remote);
    },
  };
}

class CallAccessChanged extends Error {}
function createCall(
  { actorId, bookingId, onAccessChanged }: Props,
  render: (state: State) => void,
) {
  let active = true;
  let state = { ...idle, busy: true };
  let agreed: { id: string; mine: boolean; kind: Kind } | undefined;
  let media: ReturnType<typeof createMedia> | undefined;
  let cursor = 0,
    revision = 0,
    pulseAt = 0;
  let reading = false,
    changing = false;
  function update(patch: Partial<State>) {
    state = { ...state, ...patch };
    if (active) render(state);
  }
  async function request(
    action: Action,
    id: string | null,
    kind: Kind | null = null,
    data: Signal | null = null,
  ) {
    const abort = new AbortController();
    const timeout = window.setTimeout(() => abort.abort(), 8000);
    try {
      const result = await (supabase as unknown as Api)
        .rpc("consult_call", {
          _actor: actorId,
          _booking: bookingId,
          _action: action,
          _call: id,
          _kind: kind,
          _data: data,
          _after: id === state.callId ? cursor : 0,
        })
        .abortSignal(abort.signal);
      if (
        result.error &&
        typeof result.error === "object" &&
        "code" in result.error &&
        result.error.code === "42501"
      )
        throw new CallAccessChanged();
      if (result.error) throw Error("call");
      const value = snapshot.parse(result.data);
      if (value.stage !== "idle" && (!value.callId || !value.kind)) throw Error("call");
      return value;
    } finally {
      window.clearTimeout(timeout);
    }
  }
  function clear(status: string) {
    ++revision;
    media?.close();
    media = undefined;
    agreed = undefined;
    cursor = 0;
    pulseAt = 0;
    changing = false;
    update({ ...idle, local: undefined, remote: undefined, status });
  }
  function end(status: string, action: "decline" | "hangup" = "hangup") {
    const id = agreed?.id ?? state.callId;
    clear(status);
    if (!id) return;
    changing = true;
    update({ busy: true });
    const mark = revision;
    void request(action, id)
      .catch(() => {
        if (active && revision === mark)
          update({
            status: "기기의 통화는 종료됐어요. 상대방의 연결 상태를 다시 확인하고 있어요.",
          });
      })
      .finally(() => {
        if (revision === mark) {
          changing = false;
          update({ busy: false });
        }
      });
  }
  function apply(data: z.infer<typeof snapshot>) {
    const { stage, callId, kind, mine } = data;
    if (stage === "idle") {
      if (state.stage !== "idle" || agreed) clear("통화가 종료됐어요.");
      else update({ busy: false });
      return;
    }
    if (agreed && (agreed.id !== callId || agreed.mine !== mine || agreed.kind !== kind)) clear("");
    if (stage === "ringing") {
      if (media) {
        end("통화가 종료됐어요.");
        return;
      }
      update({
        stage,
        callId,
        kind,
        mine,
        busy: false,
        status: mine ? "상대방의 수락을 기다리고 있어요." : "",
      });
      return;
    }
    // A connected call observed in a second tab is never permission to capture.
    if (!agreed) {
      update({ stage, callId, kind, mine, busy: false, status: "다른 창에서 시작한 통화예요." });
      return;
    }
    if (!media) {
      const confirmation = agreed;
      pulseAt = Date.now() + 8000;
      update({
        stage,
        callId,
        kind,
        mine,
        busy: false,
        status:
          confirmation.kind === "video"
            ? "카메라와 마이크 권한을 확인해 주세요."
            : "마이크 권한을 확인해 주세요.",
      });
      media = createMedia(
        { actorId, bookingId, callId: confirmation.id },
        mine,
        confirmation.kind,
        async (message) => {
          const ack = await request("signal", confirmation.id, null, message);
          if (ack.stage !== "connected" || ack.callId !== confirmation.id) throw Error("ended");
        },
        (patch) => {
          if (agreed === confirmation) update(patch);
        },
        (message) => {
          if (agreed === confirmation) end(message);
        },
      );
    }
    for (const entry of data.signals) {
      if (entry.seq <= cursor) continue;
      cursor = entry.seq;
      media.receive(entry.data);
    }
  }
  const rechecking = "상담 진행 상태를 다시 확인하고 있어요.";
  const failed = "통화 상태를 확인하지 못했어요. 채팅은 계속 이용할 수 있어요.";
  async function poll() {
    if (!active || reading || changing) return;
    reading = true;
    const mark = revision;
    try {
      const pulse = !!media && Date.now() >= pulseAt;
      const data = await request(pulse ? "pulse" : "read", state.callId);
      if (!active || mark !== revision) return;
      if (pulse) pulseAt = Date.now() + 8000;
      if (state.status === rechecking) update({ status: "", busy: false });
      else if (state.status === failed) update({ status: "" });
      apply(data);
    } catch (error) {
      if (active && mark === revision) {
        // The other participant may have finished between the room and call reads.
        // End local media and ask the room for its authoritative state.
        if (error instanceof CallAccessChanged) {
          clear(rechecking);
          update({ busy: true });
          onAccessChanged?.();
        } else if (agreed) end(failed);
        else clear(failed);
      }
    } finally {
      reading = false;
    }
  }
  async function choose(kind: Kind, incoming?: string) {
    if (changing || agreed || !active) return;
    if (
      incoming
        ? state.stage !== "ringing" ||
          state.mine ||
          state.callId !== incoming ||
          kind !== state.kind
        : state.stage !== "idle"
    )
      return;
    const id = incoming ?? crypto.randomUUID();
    const mark = ++revision;
    changing = true;
    agreed = { id, mine: !incoming, kind };
    update({ busy: true, status: "통화 요청을 확인하고 있어요." });
    try {
      const data = await request(incoming ? "accept" : "invite", id, incoming ? null : kind);
      if (!active || mark !== revision) {
        if (data.callId === id) void request("hangup", id).catch(() => {});
        return;
      }
      changing = false;
      if (
        data.callId !== id ||
        data.kind !== kind ||
        data.mine !== !incoming ||
        (incoming && data.stage !== "connected")
      )
        throw Error("stale");
      apply(data);
    } catch {
      if (active && mark === revision)
        end("요청을 처리하지 못했어요. 상대방과 통화 상태를 확인해 주세요.");
    }
  }
  function leave() {
    if (agreed) end("통화 연결을 종료했어요.");
  }
  const interval = window.setInterval(poll, 2000);
  window.addEventListener("pagehide", leave);
  window.addEventListener("offline", leave);
  void poll();
  return {
    choose,
    end,
    toggle(kind: Kind) {
      if (!state.local) return;
      const tracks = kind === "audio" ? state.local.getAudioTracks() : state.local.getVideoTracks();
      const enabled = !(kind === "audio" ? state.mic : state.camera);
      tracks.forEach((track) => {
        track.enabled = enabled;
      });
      update(kind === "audio" ? { mic: enabled } : { camera: enabled });
    },
    dispose() {
      active = false;
      window.clearInterval(interval);
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("offline", leave);
      leave();
    },
  };
}

function Media({
  stream,
  local = false,
  video,
}: {
  stream: MediaStream;
  local?: boolean;
  video: boolean;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    const player = ref.current;
    if (!player) return;
    player.srcObject = stream;
    let live = true;
    void player.play()?.catch(() => {
      if (live && !local) setBlocked(true);
    });
    return () => {
      live = false;
      player.srcObject = null;
    };
  }, [stream, local]);
  return (
    <>
      <video
        ref={ref}
        aria-label={local ? "내 영상" : video ? "상대 영상" : "상대 음성"}
        className={video ? cnVideo(local) : "sr-only"}
        muted={local}
        playsInline
        autoPlay
        onPlaying={() => setBlocked(false)}
      />
      {blocked && (
        <Button
          size="sm"
          variant="outline"
          onClick={() => void ref.current?.play()?.catch(() => setBlocked(true))}
        >
          상대방 소리 재생
        </Button>
      )}
    </>
  );
}

function cnVideo(local: boolean) {
  return local
    ? "absolute bottom-1 right-1 h-1/3 max-w-[35%] rounded-md bg-black object-contain -scale-x-100"
    : "mx-auto max-h-[25dvh] w-full rounded-lg bg-black object-contain";
}

export function RoomCall(props: Props) {
  return <CallPanel key={[props.bookingId, props.actorId, props.role].join(":")} {...props} />;
}
function CallPanel({ bookingId, actorId, role, onAccessChanged }: Props) {
  const supported =
    typeof RTCPeerConnection !== "undefined" &&
    typeof MediaStream !== "undefined" &&
    !!navigator.mediaDevices?.getUserMedia &&
    !!globalThis.crypto?.randomUUID &&
    window.isSecureContext !== false;
  const [state, setState] = useState<State>({ ...idle, busy: true });
  const client = useRef<ReturnType<typeof createCall> | null>(null);
  useEffect(() => {
    if (!supported) return;
    const call = createCall({ bookingId, actorId, role, onAccessChanged }, setState);
    client.current = call;
    return () => {
      client.current = null;
      call.dispose();
    };
  }, [supported, bookingId, actorId, role, onAccessChanged]);
  if (!supported)
    return (
      <p className="border-b px-4 py-2 text-xs text-muted-foreground">
        이 환경에서는 통화를 지원하지 않아요. 채팅으로 상담해 주세요.
      </p>
    );
  const incoming = state.stage === "ringing" && !state.mine;
  const video = state.kind === "video";
  return (
    <section
      aria-label="상담 통화"
      className="shrink-0 max-h-[48dvh] overflow-y-auto border-b border-gold/20 bg-card/60 px-3 py-1.5"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {state.stage === "idle" ? (
          <>
            <Button
              size="sm"
              variant="outline"
              disabled={state.busy}
              onClick={() => void client.current?.choose("audio")}
            >
              <Phone />
              음성 통화 요청
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={state.busy}
              onClick={() => void client.current?.choose("video")}
            >
              <Video />
              영상 통화 요청
            </Button>
          </>
        ) : incoming ? (
          <>
            <p role="status" className="text-sm">
              {role === "customer" ? "선생님이" : "손님이"} {label(state.kind)}를 요청했어요.
            </p>
            <Button
              size="sm"
              variant="gold"
              disabled={state.busy}
              onClick={() => void client.current?.choose(state.kind!, state.callId!)}
            >
              수락
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={state.busy}
              onClick={() => client.current?.end("통화를 거절했어요.", "decline")}
            >
              거절
            </Button>
          </>
        ) : (
          <>
            {state.local && (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  aria-pressed={!state.mic}
                  onClick={() => client.current?.toggle("audio")}
                >
                  {state.mic ? <Mic /> : <MicOff />}
                  {state.mic ? "음소거" : "음소거 해제"}
                </Button>
                {video && (
                  <Button
                    size="sm"
                    variant="outline"
                    aria-pressed={!state.camera}
                    onClick={() => client.current?.toggle("video")}
                  >
                    {state.camera ? <Video /> : <VideoOff />}
                    {state.camera ? "카메라 끄기" : "카메라 켜기"}
                  </Button>
                )}
              </>
            )}
            <Button
              size="sm"
              variant="destructive"
              onClick={() => client.current?.end("통화를 종료했어요.")}
            >
              <PhoneOff />
              {state.stage === "ringing" ? "요청 취소" : "통화 종료"}
            </Button>
          </>
        )}
        {state.status && (
          <p role="status" className="text-xs text-muted-foreground">
            {state.status}
          </p>
        )}
      </div>
      {state.stage === "connected" && (state.local || state.remote) && (
        <div className="relative">
          {state.remote && <Media stream={state.remote} video={video} />}
          {state.local && video && (
            <div className={state.remote ? "" : "relative h-20"}>
              <Media stream={state.local} video local />
            </div>
          )}
        </div>
      )}
    </section>
  );
}
