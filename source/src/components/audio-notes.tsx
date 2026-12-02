import { useEffect, useId, useRef, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { useCommunityLoad } from "@/lib/use-community-load";
import { useAudioNoteEvents } from "@/lib/use-audio-note-events";
import { useSupportMutation } from "@/lib/support-client";
import {
  attachAudioNoteFn,
  deleteAudioNoteFn,
  getAudioNoteFn,
  listAudioNotesFn,
  readAudioNoteFn,
  setAudioNoteConsentFn,
} from "@/lib/audio-notes.functions";
import { audioNoteSearch, safeAudioReadError, type AudioNoteView } from "@/lib/audio-notes";
import {
  activeAudioSegment,
  audioSegmentTime,
  validateAudioSegments,
  type AudioSegment,
} from "@/lib/audio-segments";
import { Button } from "./ui/button";
import { SiteHeader } from "./site-header";
import { SiteFooter } from "./site-footer";
import { CatalogFailure, catalogFieldClass } from "./catalog-ui";

export function AudioNotes({ bookingId }: { bookingId?: string }) {
  const { user, loading, error, retryConnection } = useAuth();
  const navigate = useNavigate();
  const validBookingId = audioNoteSearch({ bookingId }).bookingId;
  const path = "/audio-notes" + (validBookingId ? "?bookingId=" + validBookingId : "");
  const redirected = useRef<string | null>(null);
  useEffect(() => {
    if (loading || error || user) {
      redirected.current = null;
      return;
    }
    if (redirected.current === path) return;
    redirected.current = path;
    void navigate({ to: "/login", search: { redirectTo: path }, replace: true });
  }, [loading, error, user, navigate, path]);
  return (
    <div className="flex min-h-screen flex-col">
      <SiteHeader />
      <main className="container mx-auto max-w-3xl flex-1 space-y-5 px-4 py-8 pb-28">
        <h1 className="text-2xl font-semibold">음성 노트</h1>
        <p className="text-sm text-muted-foreground">
          합성 음성 체험 · 양쪽 동의 후 이용 · 24시간 보관
        </p>
        {loading ? (
          <p role="status">계정 확인 중</p>
        ) : error ? (
          <CatalogFailure message={error} retry={retryConnection} />
        ) : !user ? (
          <p role="status">로그인 화면으로 이동 중</p>
        ) : validBookingId ? (
          <AudioNoteSession
            key={`${user.id}:${validBookingId}`}
            actorId={user.id}
            bookingId={validBookingId}
          />
        ) : (
          <AudioNoteList key={user.id} actorId={user.id} />
        )}
      </main>
      <SiteFooter />
    </div>
  );
}
function AudioNoteList({ actorId }: { actorId: string }) {
  const list = useServerFn(listAudioNotesFn);
  const state = useCommunityLoad(
    `audio-list:${actorId}`,
    true,
    async () => {
      const result = await list();
      if (result.actorId !== actorId) throw new Error("계정이 변경됐어요.");
      return result;
    },
    true,
    false,
    safeAudioReadError,
  );
  return (
    <>
      {state.loading ? (
        <p role="status">상담 목록을 불러오는 중</p>
      ) : state.error ? (
        <CatalogFailure message={state.error} retry={state.reload} />
      ) : state.data?.items.length ? (
        <ul className="space-y-3">
          {state.data.items.map((item) => (
            <li className="rounded-xl border p-4" key={item.bookingId}>
              <Link
                to="/audio-notes"
                search={{ bookingId: item.bookingId }}
                className="block space-y-1"
                data-testid="audio-note-booking"
              >
                <span className="block break-words font-medium">{item.peerLabel}</span>
                <span>
                  {item.date} {item.time.slice(0, 5)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p>이용 가능한 음성 노트가 없어요.</p>
      )}
    </>
  );
}
const states = {
  ready: "연결됨",
  withdrawn: "동의 철회 · 삭제됨",
  deleted: "삭제됨",
  expired: "보관 기한 종료 · 삭제됨",
};
export function AudioNoteSession({ actorId, bookingId }: { actorId: string; bookingId: string }) {
  const get = useServerFn(getAudioNoteFn),
    consent = useServerFn(setAudioNoteConsentFn),
    attach = useServerFn(attachAudioNoteFn),
    remove = useServerFn(deleteAudioNoteFn);
  const [accessRevision, setAccessRevision] = useState(0);
  const state = useCommunityLoad(
    `audio-note:${actorId}:${bookingId}:${accessRevision}`,
    true,
    async () => {
      const result = await get({ data: { bookingId } });
      if (result.actorId !== actorId) throw new Error("계정이 변경됐어요.");
      if (result.bookingId !== bookingId) throw new Error("상담 기록을 확인하지 못했어요.");
      return result;
    },
    true,
    true,
    safeAudioReadError,
  );
  // A trusted access change invalidates the read key immediately. A completion
  // from the prior key cannot expose its data or clear the current access mask.
  // Ordinary refreshes retain the same key and keep active playback mounted.
  useAudioNoteEvents(actorId, bookingId, state.reload, () =>
    setAccessRevision((value) => value + 1),
  );
  const mutation = useSupportMutation(actorId);
  const [chosen, setChosen] = useState<boolean | null>(null),
    [title, setTitle] = useState("합성 음성 안내"),
    [confirmDelete, setConfirmDelete] = useState(false);
  const noteState = state.data?.note?.state;
  useEffect(() => {
    if (noteState && noteState !== "ready") setTitle("합성 음성 안내");
  }, [noteState]);
  const data = state.data;
  const run = (
    action: string,
    payload: object,
    work: (requestId: string) => Promise<AudioNoteView>,
  ) =>
    void mutation.run(
      `audio:${bookingId}:${action}`,
      payload,
      async (requestId) => {
        const result = await work(requestId);
        if (result.actorId !== actorId) throw new Error("계정이 변경됐어요.");
        if (result.bookingId !== bookingId) throw new Error("상담 기록을 확인하지 못했어요.");
        return result;
      },
      () => {
        setChosen(null);
        setConfirmDelete(false);
        state.reload();
      },
    );
  if (!data)
    return state.error ? (
      <CatalogFailure message={state.error} retry={state.reload} />
    ) : (
      <p role="status">
        {accessRevision ? "음성 이용 상태를 확인하는 중" : "음성 노트를 불러오는 중"}
      </p>
    );
  return (
    <section className="space-y-5" data-testid="audio-note-session">
      <nav className="flex flex-wrap gap-4 text-sm underline">
        <Link to="/audio-notes">목록</Link>
        <Link to="/consultation/$bookingId" params={{ bookingId }}>
          상담 기록
        </Link>
      </nav>
      <h2 className="break-words text-lg font-semibold">{data.peerLabel}</h2>
      <div className="space-y-3 rounded-xl border p-4" data-testid="audio-consent">
        <p>
          내 동의: {data.consent.mine ? "동의함" : "동의 안 함"} · 상대 동의:{" "}
          {data.consent.peer ? "동의함" : "동의 안 함"}
        </p>
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            checked={chosen ?? data.consent.mine}
            disabled={mutation.pending}
            onChange={(event) => setChosen(event.target.checked)}
          />
          <span>합성 음성 노트 이용에 동의합니다</span>
        </label>
        {chosen === false && data.consent.mine && (
          <p className="text-sm">동의를 철회하면 연결된 음성 노트가 삭제돼요.</p>
        )}
        <Button
          disabled={mutation.pending || chosen === null || chosen === data.consent.mine}
          onClick={() => {
            const payload = {
              bookingId,
              granted: chosen ?? data.consent.mine,
              expectedRevision: data.consent.revision,
            };
            run("consent", payload, (requestId) => consent({ data: { ...payload, requestId } }));
          }}
        >
          동의 저장
        </Button>
      </div>
      {!data.note ? (
        <div className="space-y-3 rounded-xl border p-4">
          <label className="block space-y-1">
            <span>노트 제목</span>
            <input
              className={catalogFieldClass}
              value={title}
              maxLength={80}
              disabled={mutation.pending}
              onChange={(event) => setTitle(event.target.value)}
            />
          </label>
          <Button
            disabled={mutation.pending || !data.consent.mine || !data.consent.peer || !title.trim()}
            onClick={() => {
              const payload = { bookingId, title: title.trim() };
              run("attach", payload, (requestId) => attach({ data: { ...payload, requestId } }));
            }}
          >
            합성 음성 연결
          </Button>
          <p className="text-sm text-muted-foreground">
            실제 상담 내용이 없는 영어 합성 음성입니다.
          </p>
        </div>
      ) : (
        <div className="space-y-3 rounded-xl border p-4">
          <p data-testid="audio-note-state">{states[data.note.state]}</p>
          {data.note.title && (
            <h3 className="break-words font-semibold" data-testid="audio-note-title">
              {data.note.title}
            </h3>
          )}
          {data.available && (
            <>
              <p className="text-sm text-muted-foreground">
                보관 기한:{" "}
                {new Date(data.note.expiresAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })}
              </p>
              <AudioNotePlayer
                key={`${actorId}:${data.note.id}:${data.note.revision}`}
                actorId={actorId}
                bookingId={bookingId}
                note={data.note}
                onUnavailable={state.reload}
              />
            </>
          )}
          {data.note.state !== "deleted" &&
            (!confirmDelete ? (
              <Button
                variant="outline"
                disabled={mutation.pending}
                onClick={() => setConfirmDelete(true)}
              >
                음성 노트 삭제
              </Button>
            ) : (
              <div className="space-y-2">
                <p>제목과 음성 연결을 삭제하며 되돌릴 수 없어요.</p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    disabled={mutation.pending}
                    onClick={() => {
                      const payload = { bookingId, expectedRevision: data.note!.revision };
                      run("delete", payload, (requestId) =>
                        remove({ data: { ...payload, requestId } }),
                      );
                    }}
                  >
                    삭제 확인
                  </Button>
                  <Button
                    variant="outline"
                    disabled={mutation.pending}
                    onClick={() => setConfirmDelete(false)}
                  >
                    취소
                  </Button>
                </div>
              </div>
            ))}
        </div>
      )}
      {mutation.error && <CatalogFailure message={mutation.error} />}
      {state.error && <CatalogFailure message={state.error} retry={state.reload} />}
    </section>
  );
}
export function AudioNotePlayer({
  actorId,
  bookingId,
  note,
  onUnavailable,
}: {
  actorId: string;
  bookingId: string;
  note: NonNullable<AudioNoteView["note"]>;
  onUnavailable: () => void;
}) {
  const read = useServerFn(readAudioNoteFn),
    get = useServerFn(getAudioNoteFn),
    audio = useRef<HTMLAudioElement>(null),
    loadButton = useRef<HTMLButtonElement>(null),
    playButton = useRef<HTMLButtonElement>(null),
    restoreLoadFocus = useRef(false),
    active = useRef(true),
    urlRef = useRef<string | null>(null),
    busy = useRef(false),
    generation = useRef(0);
  const [url, setUrl] = useState<string | null>(null),
    [loading, setLoading] = useState(false),
    [error, setError] = useState<string | null>(null),
    [position, setPosition] = useState(0),
    [duration, setDuration] = useState(0),
    [segments, setSegments] = useState<AudioSegment[]>([]);
  const timeDescriptionId = useId();
  useEffect(() => {
    if (document.activeElement !== document.body) return;
    if (url && restoreLoadFocus.current) playButton.current?.focus();
    if (!url && error) loadButton.current?.focus();
    restoreLoadFocus.current = false;
  }, [url, error]);
  const clear = () => {
    generation.current++;
    const element = audio.current;
    if (element) {
      element.pause();
      element.removeAttribute("src");
      element.load();
    }
    audio.current = null;
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = null;
    busy.current = false;
    if (active.current) {
      setUrl(null);
      setSegments([]);
      setPosition(0);
      setDuration(0);
      setLoading(false);
    }
  };
  useEffect(() => {
    active.current = true;
    const timeout = window.setTimeout(
      () => {
        clear();
        onUnavailable();
      },
      Math.max(0, new Date(note.expiresAt).getTime() - Date.now()),
    );
    const hidden = () => {
      if (document.visibilityState === "hidden") {
        clear();
      }
    };
    document.addEventListener("visibilitychange", hidden);
    return () => {
      active.current = false;
      clear();
      clearTimeout(timeout);
      document.removeEventListener("visibilitychange", hidden);
    };
    // The component is keyed by actor/note/revision, so none of its private state survives replacement.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const load = async () => {
    if (busy.current) return;
    restoreLoadFocus.current = document.activeElement === loadButton.current;
    busy.current = true;
    const attempt = generation.current;
    setLoading(true);
    setError(null);
    try {
      const result = await read({ data: { bookingId, noteId: note.id, revision: note.revision } });
      if (!active.current || generation.current !== attempt) return;
      if (
        result.actorId !== actorId ||
        result.noteId !== note.id ||
        result.revision !== note.revision ||
        new Date(result.expiresAt).getTime() <= Date.now()
      )
        throw new Error("현재 이 음성을 재생할 수 없어요.");
      const bytes = Uint8Array.from(atob(result.base64), (character) => character.charCodeAt(0));
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (n) =>
        n.toString(16).padStart(2, "0"),
      ).join("");
      if (bytes.length !== result.bytes || hash !== result.sha256 || result.mime !== "audio/wav")
        throw new Error("음성 파일을 확인하지 못했어요.");
      const nextSegments = validateAudioSegments(result.segments, result.durationMs);
      if (!active.current || generation.current !== attempt) return;
      const current = await get({ data: { bookingId } });
      if (
        !active.current ||
        generation.current !== attempt ||
        document.visibilityState === "hidden"
      )
        return;
      if (
        current.actorId !== actorId ||
        current.bookingId !== bookingId ||
        !current.available ||
        current.note?.id !== note.id ||
        current.note.revision !== note.revision ||
        new Date(current.note.expiresAt).getTime() <= Date.now() ||
        new Date(result.expiresAt).getTime() <= Date.now() ||
        new Date(note.expiresAt).getTime() <= Date.now()
      )
        throw new Error("현재 이 음성을 재생할 수 없어요.");
      clear();
      const next = URL.createObjectURL(new Blob([bytes], { type: result.mime }));
      urlRef.current = next;
      setUrl(next);
      setSegments(nextSegments);
      setDuration(result.durationMs / 1000);
      setPosition(0);
    } catch {
      if (active.current && generation.current === attempt) {
        clear();
        setError("음성을 불러오지 못했어요. 동의와 보관 상태를 확인해 주세요.");
        onUnavailable();
      }
    } finally {
      if (generation.current === attempt) {
        busy.current = false;
        if (active.current) setLoading(false);
      }
    }
  };
  const seek = (seconds: number) => {
    if (audio.current && url && Number.isFinite(seconds) && seconds >= 0 && seconds <= duration) {
      audio.current.currentTime = seconds;
      setPosition(seconds);
    }
  };
  const currentSegment = activeAudioSegment(segments, position * 1000, duration * 1000);
  const updatePosition = () => {
    const next = audio.current?.currentTime;
    if (next !== undefined && Number.isFinite(next))
      setPosition(Math.max(0, Math.min(next, duration)));
  };
  const play = async () => {
    const element = audio.current;
    const attempt = generation.current;
    try {
      await element?.play();
      if (active.current && generation.current === attempt && element === audio.current)
        setError(null);
    } catch {
      if (active.current && generation.current === attempt && element === audio.current)
        setError("재생 버튼을 다시 눌러 주세요.");
    }
  };
  return (
    <div className="space-y-3" data-testid="audio-note-player">
      {!url ? (
        <Button ref={loadButton} disabled={loading} onClick={() => void load()}>
          {loading ? "음성 확인 중" : "음성 불러오기"}
        </Button>
      ) : (
        <>
          <audio
            ref={(element) => {
              if (element) audio.current = element;
            }}
            src={url}
            controls
            preload="metadata"
            className="w-full max-w-full"
            aria-label="합성 음성 재생"
            onTimeUpdate={updatePosition}
            onSeeking={updatePosition}
            onSeeked={updatePosition}
            onPause={updatePosition}
            onEnded={() => setPosition(duration)}
            onLoadedMetadata={() => {
              const actual = audio.current?.duration;
              if (
                !Number.isFinite(actual) ||
                actual! <= 0 ||
                Math.abs(actual! - duration) > 0.05 ||
                segments.some((segment) => segment.endMs > actual! * 1000)
              ) {
                clear();
                setError("음성과 대본의 재생 구간을 확인하지 못했어요.");
              }
            }}
            onError={() => {
              clear();
              setError("음성을 재생하지 못했어요. 다시 불러와 주세요.");
            }}
          />
          <div className="flex flex-wrap gap-2">
            <Button ref={playButton} onClick={() => void play()}>
              재생
            </Button>
            <Button variant="outline" onClick={() => audio.current?.pause()}>
              일시정지
            </Button>
            <Button variant="outline" onClick={() => seek(0)}>
              처음
            </Button>
          </div>
          <label className="block space-y-1">
            <span>재생 위치</span>
            <input
              type="range"
              min={0}
              max={duration}
              step={0.1}
              value={position}
              aria-valuetext={`${position.toFixed(1)}초, 전체 ${duration.toFixed(1)}초`}
              aria-describedby={timeDescriptionId}
              onChange={(event) => seek(Number(event.target.value))}
              className="w-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
            />
          </label>
          <p id={timeDescriptionId} className="text-sm">
            {Math.floor(position)}초 / {Math.ceil(duration)}초
          </p>
          <details className="text-sm" open>
            <summary>합성 음성 대본</summary>
            <ol className="mt-2 space-y-2" aria-label="대본 구간">
              {segments.map((segment, index) => (
                <li
                  key={`${segment.startMs}:${segment.endMs}`}
                  data-speaker={segment.speaker}
                  className={
                    segment.speaker === "customer"
                      ? "ml-8"
                      : segment.speaker === "counselor"
                        ? "mr-8"
                        : undefined
                  }
                >
                  <button
                    type="button"
                    data-testid="audio-segment"
                    data-start-ms={segment.startMs}
                    data-end-ms={segment.endMs}
                    aria-current={currentSegment === index ? "true" : undefined}
                    className={`min-h-11 w-full rounded-lg border p-3 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${currentSegment === index ? "border-primary bg-primary/10 font-medium" : "border-border"}`}
                    onClick={() => seek(segment.startMs / 1000)}
                  >
                    <span className="block text-xs text-muted-foreground">
                      {segment.speaker && (
                        <span>
                          {segment.speaker === "customer" ? "고객 역할" : "상담사 역할"} ·{" "}
                        </span>
                      )}
                      {audioSegmentTime(segment.startMs)}부터
                    </span>
                    <span className="block break-words">{segment.text}</span>
                  </button>
                  <Button
                    type="button"
                    variant="ghost"
                    aria-label={`${index + 1}번째 발화부터 재생`}
                    onClick={() => {
                      seek(segment.startMs / 1000);
                      void play();
                    }}
                  >
                    여기부터 듣기
                  </Button>
                </li>
              ))}
            </ol>
          </details>
        </>
      )}
      {error && (
        <p role="alert" className="text-sm">
          {error}
        </p>
      )}
    </div>
  );
}
