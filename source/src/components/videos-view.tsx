import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useHydrated, useLocation } from "@tanstack/react-router";
import { SiteHeader } from "./site-header";
import { SiteFooter } from "./site-footer";
import { Button } from "./ui/button";
import { PublicShareControls } from "./public-share-controls";
import {
  AuthConnectionRetry,
  SupportFeedback,
  SupportLoadState,
  supportInput,
  supportPanel,
} from "./support-ui";
import { useAuth } from "@/lib/auth";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { useCommunityLoad } from "@/lib/use-community-load";
import { useSupportMutation } from "@/lib/support-client";
import { useUnsavedChanges } from "@/lib/use-unsaved-changes";
import { resolveLoginRedirect } from "@/lib/login-redirect";
import { playCatalogFn } from "@/lib/play.functions";
import { videoShareUrl } from "@/lib/public-share";
import {
  resolvePublicVideoChoiceIntroduction,
  safeVideoPath,
  VIDEO_ASSET_KEY,
  videoTime,
  type VideoItem,
  type VideoManaged,
  type VideoProgress,
  type VideoChoiceIntroduction,
} from "@/lib/videos";
import * as api from "@/lib/videos.functions";

declare module "@tanstack/react-router" {
  interface HistoryState {
    videoHistoryEntryId?: string;
  }
}

function Frame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <SiteHeader />
      <main className="container mx-auto max-w-4xl space-y-5 px-4 py-8 pb-28">
        <h1 className="text-2xl font-bold">{title}</h1>
        <nav aria-label="영상 메뉴" className="flex flex-wrap gap-4 text-sm underline">
          <a href="/play">놀이터</a>
          <a href="/videos">영상 목록</a>
          <a href="/videos/history">내 시청 기록</a>
        </nav>
        {children}
      </main>
      <SiteFooter />
    </>
  );
}
function SignIn({ path }: { path: string }) {
  return (
    <p>
      시청 위치를 보관하려면{" "}
      <a className="underline" href={`/login?redirectTo=${encodeURIComponent(path)}`}>
        로그인
      </a>
      해 주세요.
    </p>
  );
}
export function VideoListPage() {
  const list = useCommunityLoad("video:public", true, () => api.videoListFn());
  const choices = useCommunityLoad(
    "video:public-choice-titles",
    !!list.data?.items.some((video) => video.choiceContentKey),
    () => playCatalogFn(),
  );
  return (
    <Frame title="다온 영상">
      <SupportLoadState {...list} />
      {list.data?.items.some((video) => video.choiceContentKey) && (
        <section aria-label="선택 이야기 안내">
          <SupportLoadState {...choices} />
        </section>
      )}
      {list.data?.items.length === 0 && <p>아직 게시된 영상이 없어요.</p>}
      <ul className="grid gap-4 sm:grid-cols-2">
        {list.data?.items.map((video) => {
          const choice = choices.data
            ? resolvePublicVideoChoiceIntroduction(video, choices.data.items)
            : null;
          return (
            <li key={video.id} className={supportPanel}>
              {video.isTest && <p className="text-sm text-muted-foreground">합성 시험 영상</p>}
              <h2 className="text-xl font-semibold break-words">
                <a className="underline" href={`/videos/${video.id}`}>
                  {video.title}
                </a>
              </h2>
              <p className="whitespace-pre-wrap break-words">{video.introduction}</p>
              <p>{videoTime(video.durationMs)}</p>
              {video.choiceContentKey && choices.data && (
                <p className="break-words text-sm">
                  {choice
                    ? `연결된 선택 이야기: ${choice.title}`
                    : "지금은 연결된 선택 이야기를 이용할 수 없어요."}
                </p>
              )}
              <Button asChild>
                <a href={`/videos/${video.id}`}>소개 보기</a>
              </Button>
            </li>
          );
        })}
      </ul>
    </Frame>
  );
}
export function VideoDetailPage({ videoId }: { videoId: string }) {
  const { user, loading, error } = useAuth();
  const hydrated = useHydrated();
  const fromHistory = useLocation({
    select: (location) => location.state.videoHistoryEntryId === videoId,
  });
  return (
    <Frame title="영상 소개">
      <Button asChild variant="outline">
        <Link to={hydrated && fromHistory ? "/videos/history" : "/videos"} replace>
          뒤로
        </Link>
      </Button>
      {error && <AuthConnectionRetry message={error} />}
      {loading ? (
        <p role="status">로그인 확인 중이에요.</p>
      ) : (
        <VideoSession
          key={`${videoId}:${error ? "unknown" : (user?.id ?? "guest")}`}
          videoId={videoId}
          ownerId={error ? null : (user?.id ?? null)}
          authUnavailable={!!error}
        />
      )}
    </Frame>
  );
}
function VideoSession({
  videoId,
  ownerId,
  authUnavailable,
}: {
  videoId: string;
  ownerId: string | null;
  authUnavailable: boolean;
}) {
  const state = useCommunityLoad(
    `video:${videoId}:${ownerId}`,
    true,
    async () => {
      let video: VideoItem;
      try {
        video = await api.videoGetFn({ data: { id: videoId } });
      } catch (error) {
        // Only the server's fixed unavailable notice becomes a terminal state.
        // Network and unknown errors retain the shared safe retry behavior.
        if (error instanceof Error && error.message === "지금 볼 수 없는 영상이에요.")
          return { video: null, progress: null };
        throw error;
      }
      const progress = ownerId ? await api.videoProgressGetFn({ data: { id: videoId } }) : null;
      return { video, progress };
    },
    false,
  );
  return (
    <>
      <SupportLoadState {...state} />
      {state.data && !state.data.video && <p role="alert">지금 볼 수 없는 영상이에요.</p>}
      {state.data?.video && (
        <VideoPlayer
          key={`${state.data.video.publishedRevision}:${state.data.progress?.revision ?? 0}`}
          video={state.data.video}
          initialProgress={state.data.progress}
          ownerId={ownerId}
          authUnavailable={authUnavailable}
          reload={state.reload}
        />
      )}
    </>
  );
}
export function VideoPlayer({
  video,
  initialProgress,
  ownerId,
  authUnavailable = false,
  reload,
}: {
  video: VideoItem;
  initialProgress: VideoProgress | null;
  ownerId: string | null;
  authUnavailable?: boolean;
  reload: () => void;
}) {
  const media = useRef<HTMLVideoElement>(null),
    initialized = useRef(false),
    position = useRef(initialProgress?.positionMs ?? 0);
  const [progress, setProgress] = useState(initialProgress),
    [current, setCurrent] = useState(position.current),
    [mediaStatus, setMediaStatus] = useState<"ready" | "failed" | "retrying">("ready");
  const mediaError = mediaStatus !== "ready";
  const restoringPosition = useRef(false);
  const mutation = useSupportMutation(ownerId ?? "guest");
  const path = safeVideoPath(video.mediaPath);
  const updatePosition = () => {
    if (media.current && !mediaError && !restoringPosition.current) {
      const ms = Math.max(
        0,
        Math.min(video.durationMs, Math.round(media.current.currentTime * 1000)),
      );
      if (Number.isFinite(ms)) {
        position.current = ms;
        setCurrent(ms);
      }
    }
  };
  const save = (restart = false) => {
    if (!ownerId || !progress || mediaError) return;
    const ms = restart ? 0 : position.current;
    if (!restart && !progress.deleted && ms === progress.positionMs) return;
    const payload = {
      videoId: video.id,
      positionMs: ms,
      contentRevision: video.publishedRevision,
      revision: progress.revision,
    };
    void mutation.run(
      `video-progress:${video.id}`,
      payload,
      (requestId) => api.videoProgressSaveFn({ data: { ...payload, requestId } }),
      (saved) => {
        setProgress(saved);
        if (restart) {
          position.current = 0;
          setCurrent(0);
          if (media.current) media.current.currentTime = 0;
        }
      },
    );
  };
  const saveCurrent = useRef(save);
  saveCurrent.current = save;
  useEffect(() => {
    if (!ownerId) return;
    const interval = window.setInterval(() => saveCurrent.current(), 5000);
    const hide = () => {
      if (document.visibilityState === "hidden") {
        media.current?.pause();
        saveCurrent.current();
      }
    };
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [ownerId]);
  if (!path) return <p role="alert">이 영상은 재생할 수 없어요.</p>;
  return (
    <section className={`${supportPanel} min-w-0`}>
      <h2 className="text-xl font-semibold break-words">{video.title}</h2>
      {video.isTest && <p className="text-sm text-muted-foreground">합성 시험 영상</p>}
      <p className="whitespace-pre-wrap break-words">{video.introduction}</p>
      <PublicShareControls
        scopeKey={`video:${ownerId}:${video.id}:${video.publicationRevision}:${video.choiceContentKey}:${video.choiceContentVersion}`}
        copyLabel="소개 링크 복사"
        fallbackLabel="영상 소개 링크"
        prepare={async () => {
          const current = await api.videoGetFn({ data: { id: video.id } });
          if (
            current.id !== video.id ||
            !Number.isInteger(video.publicationRevision) ||
            (video.publicationRevision ?? 0) < 1 ||
            current.publicationRevision !== video.publicationRevision ||
            current.publishedRevision !== video.publishedRevision ||
            current.choiceContentKey !== video.choiceContentKey ||
            current.choiceContentVersion !== video.choiceContentVersion ||
            current.choiceAvailable !== video.choiceAvailable ||
            current.title !== video.title ||
            current.introduction !== video.introduction
          )
            throw new Error("SHARE_CHANGED");
          return { url: videoShareUrl(window.location.origin, current.id), title: current.title };
        }}
      />
      <Button variant="outline" onClick={reload}>
        소개 다시 불러오기
      </Button>
      {video.choiceContentKey && (
        <VideoChoiceEntry
          key={`${ownerId}:${video.publicationRevision}`}
          video={video}
          ownerId={ownerId}
          authUnavailable={authUnavailable}
        />
      )}
      <video
        ref={media}
        aria-label={video.title}
        controls
        playsInline
        preload="metadata"
        className="w-full rounded-lg bg-black"
        src={path}
        onLoadedMetadata={() => {
          if ((!initialized.current || restoringPosition.current) && media.current) {
            initialized.current = true;
            restoringPosition.current = false;
            setMediaStatus("ready");
            media.current.currentTime = Math.min(
              position.current / 1000,
              Number.isFinite(media.current.duration)
                ? media.current.duration
                : video.durationMs / 1000,
            );
          }
        }}
        onTimeUpdate={updatePosition}
        onSeeked={updatePosition}
        onPause={() => saveCurrent.current()}
        onEnded={() => {
          updatePosition();
          saveCurrent.current();
        }}
        onError={() => {
          restoringPosition.current = false;
          setMediaStatus("failed");
        }}
      />
      <p aria-live="off">
        {videoTime(current)} / {videoTime(video.durationMs)}
      </p>
      {mediaError && (
        <div className="space-y-2">
          {mediaStatus === "failed" ? (
            <p role="alert">영상을 불러오지 못했어요.</p>
          ) : (
            <p role="status">영상을 다시 불러오는 중이에요.</p>
          )}
          <Button
            type="button"
            variant="outline"
            disabled={mediaStatus === "retrying"}
            onClick={() => {
              if (!media.current) return;
              restoringPosition.current = true;
              setMediaStatus("retrying");
              media.current.load();
            }}
          >
            영상 다시 불러오기
          </Button>
        </div>
      )}
      {ownerId ? (
        <>
          <p className="text-sm text-muted-foreground">재생 중과 일시정지할 때 위치를 저장해요.</p>
          <p data-testid="video-saved-position">
            저장된 위치 {videoTime(progress?.positionMs ?? 0)}
          </p>
          <div className="flex flex-wrap gap-3">
            <Button disabled={mutation.pending || mediaError || !progress} onClick={() => save()}>
              위치 저장
            </Button>
            <Button
              variant="outline"
              disabled={mutation.pending || mediaError || !progress}
              onClick={() => save(true)}
            >
              처음부터
            </Button>
            <Button variant="outline" disabled={mutation.pending} onClick={reload}>
              저장된 위치 불러오기
            </Button>
          </div>
          <SupportFeedback {...mutation} />
        </>
      ) : (
        !authUnavailable && <SignIn path={`/videos/${video.id}`} />
      )}
    </section>
  );
}
function ChoiceIntroduction({
  choice,
}: {
  choice: Pick<VideoChoiceIntroduction, "title" | "introduction" | "description" | "stepCount">;
}) {
  return (
    <div className="space-y-2 break-words">
      <h4 className="font-semibold">{choice.title}</h4>
      <p className="whitespace-pre-wrap">{choice.introduction}</p>
      <p className="whitespace-pre-wrap">{choice.description}</p>
      <p className="text-sm">{choice.stepCount}단계의 선택</p>
      <p className="text-sm">로그인 후 선택을 시작하고 결과를 내 기록에 저장할 수 있어요.</p>
    </div>
  );
}
function VideoChoiceEntry({
  video,
  ownerId,
  authUnavailable,
}: {
  video: VideoItem;
  ownerId: string | null;
  authUnavailable: boolean;
}) {
  const path = resolveLoginRedirect(`/play/${video.choiceContentKey}?videoId=${video.id}`);
  // Public introduction loads independently: its failure must not interrupt playback.
  const catalog = useCommunityLoad(
    `video:choice-introduction:${video.id}:${video.publicationRevision}:${video.choiceContentKey}:${video.choiceContentVersion}`,
    !!video.choiceAvailable,
    () => playCatalogFn(),
    false,
  );
  const introduction = catalog.data
    ? resolvePublicVideoChoiceIntroduction(video, catalog.data.items)
    : null;
  const context = useCommunityLoad(
    `video:choice-entry:${ownerId}:${video.id}:${video.publicationRevision}`,
    !!ownerId && !!video.choiceAvailable,
    () =>
      api.videoChoiceContextFn({
        data: { videoId: video.id, key: video.choiceContentKey!, recordId: null },
      }),
    false,
  );
  const data = context.data?.actorId === ownerId ? context.data : null;
  const unavailable =
    !path ||
    !video.choiceAvailable ||
    (!!catalog.data && !introduction) ||
    (!!data && !data.available);
  const canStart = !authUnavailable && !!path && !!introduction && (!ownerId || !!data?.available);
  return (
    <section className="my-4 space-y-3" aria-label="영상의 선택 이야기">
      <h3 className="font-semibold">선택 이야기</h3>
      <SupportLoadState {...catalog} />
      {introduction && <ChoiceIntroduction choice={introduction} />}
      {unavailable && <p>지금은 연결된 선택 이야기를 이용할 수 없어요.</p>}
      <p className="text-sm">선택과 결과는 시청 위치와 따로 저장돼요.</p>
      <SupportLoadState {...context} />
      {context.data && !data && <p role="alert">현재 계정의 기록을 확인하지 못했어요.</p>}
      <div className="flex flex-wrap gap-3">
        {canStart ? (
          <Button asChild>
            <a href={ownerId ? path! : `/login?redirectTo=${encodeURIComponent(path!)}`}>
              선택 시작
            </a>
          </Button>
        ) : (
          <Button disabled>선택 시작</Button>
        )}
        {canStart && data?.latestRecord && (
          <Button asChild variant="outline">
            <a href={`${path}&recordId=${data.latestRecord.id}`}>선택 이어하기</a>
          </Button>
        )}
        {ownerId && (
          <a className="self-center underline" href="/play#play-records">
            내 기록
          </a>
        )}
      </div>
    </section>
  );
}
export function VideoHistoryPage() {
  const { user, loading, error } = useAuth();
  return (
    <Frame title="내 시청 기록">
      {loading ? (
        <p role="status">로그인 확인 중이에요.</p>
      ) : error ? (
        <AuthConnectionRetry message={error} />
      ) : user ? (
        <HistorySession key={user.id} ownerId={user.id} />
      ) : (
        <SignIn path="/videos/history" />
      )}
    </Frame>
  );
}
function historyVideoLink(videoId: string) {
  return {
    to: "/videos/$videoId" as const,
    params: { videoId },
    state: { videoHistoryEntryId: videoId },
  };
}

function HistorySession({ ownerId }: { ownerId: string }) {
  const list = useCommunityLoad(`video:history:${ownerId}`, true, () => api.videoHistoryFn());
  const mutation = useSupportMutation(ownerId),
    [remove, setRemove] = useState<string | null>(null);
  return (
    <>
      <SupportLoadState {...list} />
      <SupportFeedback {...mutation} />
      {list.data?.items.length === 0 && <p>저장한 시청 기록이 없어요.</p>}
      <ul className="space-y-4">
        {list.data?.items.map((item) => (
          <li
            key={item.videoId}
            data-testid={`video-history-${item.videoId}`}
            className={supportPanel}
          >
            {item.video ? (
              <>
                <h2 className="text-lg font-semibold break-words">
                  <Link className="underline" {...historyVideoLink(item.videoId)}>
                    {item.video.title}
                  </Link>
                </h2>
                <p>
                  {item.video.isTest ? "합성 시험 영상 · " : ""}
                  {item.contentRevision === item.video.publishedRevision
                    ? videoTime(item.positionMs)
                    : "새 게시본"}
                </p>
                <Button asChild>
                  <Link {...historyVideoLink(item.videoId)}>이어보기</Link>
                </Button>
              </>
            ) : (
              <p>지금 볼 수 없는 영상이에요.</p>
            )}
            {item.updatedAt && (
              <p className="text-sm">{new Date(item.updatedAt).toLocaleString("ko-KR")}</p>
            )}
            {remove === item.videoId ? (
              <div className="space-y-3">
                <p>저장한 재생 위치를 지울까요?</p>
                <Button
                  variant="destructive"
                  disabled={mutation.pending}
                  onClick={() => {
                    const payload = { videoId: item.videoId, revision: item.revision };
                    void mutation.run(
                      `video-delete:${item.videoId}`,
                      payload,
                      (requestId) => api.videoDeleteFn({ data: { ...payload, requestId } }),
                      () => {
                        setRemove(null);
                        list.reload();
                      },
                    );
                  }}
                >
                  삭제 확인
                </Button>
                <Button
                  variant="outline"
                  disabled={mutation.pending}
                  onClick={() => setRemove(null)}
                >
                  취소
                </Button>
              </div>
            ) : (
              <Button
                variant="outline"
                disabled={mutation.pending}
                onClick={() => setRemove(item.videoId)}
              >
                기록 삭제
              </Button>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}
export function VideoAdminPage() {
  const access = useAdminAccess();
  const verifiedOwner = useRef<string | null>(null);
  // A same-account permission recheck masks the editor without discarding its draft.
  // A different account or completed denial must discard the mounted editor immediately.
  if (
    !access.userId ||
    verifiedOwner.current !== access.userId ||
    (!access.loading && !access.isAdmin)
  )
    verifiedOwner.current = null;
  if (!access.loading && access.isAdmin && access.userId) verifiedOwner.current = access.userId;
  const retainEditor = !!access.userId && verifiedOwner.current === access.userId;
  return (
    <Frame title="영상 관리">
      <a className="underline" href="/admin">
        관리자로
      </a>
      {access.loading && <p role="status">권한 확인 중이에요.</p>}
      {retainEditor && access.userId && (
        <div hidden={access.loading} inert={access.loading}>
          <fieldset disabled={access.loading} className="min-w-0 space-y-5">
            <AdminSession key={access.userId} ownerId={access.userId} />
          </fieldset>
        </div>
      )}
      {!access.loading && !retainEditor && <p role="alert">관리자만 이용할 수 있어요.</p>}
    </Frame>
  );
}
function AdminSession({ ownerId }: { ownerId: string }) {
  const list = useCommunityLoad(
    `video:admin:${ownerId}`,
    true,
    () => api.videoAdminListFn(),
    false,
  );
  const [selected, setSelected] = useState<string | null>(null);
  const discardGuard = useRef<() => boolean>(() => true);
  const select = (id: string | null) => {
    if (id !== selected && discardGuard.current()) setSelected(id);
  };
  const item = list.data?.items.find((v) => v.id === selected) ?? null;
  return (
    <>
      <SupportLoadState {...list} />
      {list.data && (
        <>
          <Button variant="outline" onClick={() => select(null)}>
            새 영상
          </Button>
          <ul className="space-y-2">
            {list.data.items.map((v) => (
              <li key={v.id}>
                <Button
                  className="h-auto whitespace-normal text-left"
                  variant="outline"
                  onClick={() => select(v.id)}
                >
                  {v.title} · {v.published ? "게시 중" : "비공개"}
                </Button>
              </li>
            ))}
          </ul>
          <VideoEditor
            key={item ? `${item.id}:${item.revision}:${item.publicationRevision}` : "new"}
            ownerId={ownerId}
            item={item}
            discardGuard={discardGuard}
            onSaved={(v) => {
              setSelected(v.id);
              list.reload();
            }}
          />
          {item && <Audit videoId={item.id} ownerId={ownerId} />}
        </>
      )}
    </>
  );
}
function VideoEditor({
  ownerId,
  item,
  onSaved,
  discardGuard,
}: {
  ownerId: string;
  item: VideoManaged | null;
  onSaved: (v: VideoManaged) => void;
  discardGuard: { current: () => boolean };
}) {
  const [title, setTitle] = useState(item?.title ?? ""),
    [introduction, setIntroduction] = useState(item?.introduction ?? ""),
    [rights, setRights] = useState(item?.rightsConfirmed ?? false),
    [reason, setReason] = useState("");
  const [choiceKey, setChoiceKey] = useState(item?.choiceContentKey ?? "");
  const [reviewLatest, setReviewLatest] = useState(false);
  const options = useCommunityLoad(
    `video:choice-options:${ownerId}`,
    true,
    () => api.videoChoiceOptionsFn(),
    false,
  );
  const latest = useCommunityLoad(
    `video:admin-latest:${ownerId}:${item?.id}`,
    !!item && reviewLatest,
    () => api.videoAdminListFn(),
    false,
  );
  const latestItem = latest.data?.items.find((v) => v.id === item?.id);
  const mutation = useSupportMutation(ownerId);
  const unsaved = useUnsavedChanges(
    JSON.stringify({ title, introduction, rights, reason, choiceKey }),
  );
  discardGuard.current = () => !mutation.pending && unsaved.confirmDiscard();
  const changed =
    title !== (item?.title ?? "") ||
    introduction !== (item?.introduction ?? "") ||
    rights !== (item?.rightsConfirmed ?? false);
  const choiceChanged = choiceKey !== (item?.choiceContentKey ?? "");
  const selectedChoice = options.data?.items.find((option) => option.key === choiceKey);
  const publishedChoice = options.data?.items.find(
    (option) => option.key === item?.publishedChoiceContentKey,
  );
  const valid =
    title.trim().length > 0 && introduction.trim().length > 0 && reason.trim().length >= 5;
  const publish = (visible: boolean) => {
    if (!item) return;
    const payload = {
      id: item.id,
      publish: visible,
      revision: item.revision,
      publicationRevision: item.publicationRevision,
      reason,
    };
    void mutation.run(
      `video-publish:${item.id}`,
      payload,
      (requestId) => api.videoPublishFn({ data: { ...payload, requestId } }),
      (v) => {
        unsaved.clear();
        onSaved(v);
      },
    );
  };
  return (
    <section className={supportPanel}>
      <h2 className="text-xl font-semibold">{item ? "영상 편집" : "영상 등록"}</h2>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!valid || choiceChanged) return;
          const payload = {
            id: item?.id ?? null,
            title,
            introduction,
            assetKey: VIDEO_ASSET_KEY,
            rightsConfirmed: rights,
            revision: item?.revision ?? 0,
            reason,
          };
          void mutation.run(
            `video-save:${item?.id ?? "new"}`,
            payload,
            (requestId) => api.videoSaveFn({ data: { ...payload, requestId } }),
            (v) => {
              unsaved.clear();
              onSaved(v);
            },
          );
        }}
      >
        <label className="block">
          제목
          <input
            className={supportInput}
            value={title}
            disabled={mutation.pending || choiceChanged}
            maxLength={80}
            required
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label className="block">
          소개
          <textarea
            className={supportInput}
            value={introduction}
            disabled={mutation.pending || choiceChanged}
            maxLength={1000}
            required
            onChange={(e) => setIntroduction(e.target.value)}
          />
        </label>
        <p>영상: 다온 합성 시험 영상</p>
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            checked={rights}
            disabled={mutation.pending || choiceChanged}
            onChange={(e) => setRights(e.target.checked)}
          />
          영상의 사용 권리를 확인했어요.
        </label>
        <label className="block">
          변경 사유
          <textarea
            className={supportInput}
            value={reason}
            disabled={mutation.pending}
            minLength={5}
            maxLength={500}
            required
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        <Button type="submit" disabled={!valid || mutation.pending || choiceChanged}>
          초안 저장
        </Button>
      </form>
      {item && (
        <div className="space-y-3">
          <section className="space-y-3" aria-label="선택 연결 편집">
            <h3 className="font-semibold">선택 연결</h3>
            <SupportLoadState {...options} />
            <label className="block">
              연결할 선택 이야기
              <select
                className={supportInput}
                value={choiceKey}
                disabled={mutation.pending || changed || !options.data}
                onChange={(event) => setChoiceKey(event.target.value)}
              >
                <option value="">연결 없음</option>
                {choiceKey && !selectedChoice && (
                  <option value={choiceKey}>현재 연결 · 이용 불가</option>
                )}
                {options.data?.items.map((option) => (
                  <option key={option.key} value={option.key}>
                    {option.title}
                  </option>
                ))}
              </select>
            </label>
            <Button
              variant="outline"
              disabled={
                mutation.pending ||
                changed ||
                !choiceChanged ||
                reason.trim().length < 5 ||
                (!!choiceKey && !selectedChoice)
              }
              onClick={() => {
                const payload = {
                  videoId: item.id,
                  choiceContentKey: choiceKey || null,
                  revision: item.revision,
                  reason,
                };
                void mutation.run(
                  `video-choice-link:${item.id}`,
                  payload,
                  (requestId) => api.videoChoiceLinkSaveFn({ data: { ...payload, requestId } }),
                  (value) => {
                    unsaved.clear();
                    onSaved(value);
                  },
                );
              }}
            >
              연결 초안 저장
            </Button>
            {choiceChanged && (
              <p className="text-sm">선택 연결을 먼저 저장하거나 원래대로 돌려 주세요.</p>
            )}
            <p className="text-sm">
              현재 게시 연결:{" "}
              {item.publishedChoiceContentKey
                ? (publishedChoice?.title ?? "이용할 수 없는 선택 이야기")
                : "없음"}
            </p>
          </section>
          <section className={supportPanel} aria-label="초안 미리보기">
            <h3 className="font-semibold">초안 미리보기</h3>
            <p className="break-words font-semibold">{title}</p>
            <p className="whitespace-pre-wrap break-words">{introduction}</p>
            {selectedChoice ? (
              <>
                <ChoiceIntroduction
                  choice={{
                    title: selectedChoice.title,
                    introduction: selectedChoice.introduction,
                    description: selectedChoice.content.description,
                    stepCount: selectedChoice.content.steps.length,
                  }}
                />
                <p>{selectedChoice.content.steps[0].question}</p>
                <ul>
                  {selectedChoice.content.steps[0].options.map((option) => (
                    <li key={option}>{option}</li>
                  ))}
                </ul>
              </>
            ) : (
              <p>{choiceKey ? "이 연결은 게시할 수 없어요." : "선택 연결 없음"}</p>
            )}
          </section>
          <p>
            {item.published ? "게시 중" : "비공개"}
            {item.published && item.revision !== item.publishedRevision ? " · 수정 초안 있음" : ""}
          </p>
          <div className="flex flex-wrap gap-3">
            <Button
              disabled={
                changed ||
                choiceChanged ||
                !rights ||
                reason.trim().length < 5 ||
                mutation.pending ||
                (!!choiceKey && !selectedChoice)
              }
              onClick={() => publish(true)}
            >
              저장본 게시
            </Button>
            <Button
              variant="outline"
              disabled={
                !item.published ||
                changed ||
                choiceChanged ||
                reason.trim().length < 5 ||
                mutation.pending
              }
              onClick={() => publish(false)}
            >
              게시 중단
            </Button>
            {item.published && (
              <a className="self-center underline" href={`/videos/${item.id}`}>
                게시 영상 보기
              </a>
            )}
          </div>
          {changed && <p className="text-sm">수정 내용을 먼저 저장해 주세요.</p>}
          <Button
            variant="outline"
            disabled={mutation.pending}
            onClick={() => {
              setReviewLatest(true);
              if (reviewLatest) latest.reload();
            }}
          >
            최신 저장본 확인
          </Button>
          {reviewLatest && (
            <section className={supportPanel} aria-label="최신 저장본">
              <SupportLoadState {...latest} />
              {latestItem && (
                <>
                  <p className="break-words">{latestItem.title}</p>
                  <p className="whitespace-pre-wrap break-words">{latestItem.introduction}</p>
                  <p>
                    선택 연결:{" "}
                    {latestItem.choiceContentKey
                      ? (options.data?.items.find(
                          (option) => option.key === latestItem.choiceContentKey,
                        )?.title ?? "이용할 수 없는 선택 이야기")
                      : "없음"}
                  </p>
                  <Button
                    variant="outline"
                    disabled={mutation.pending}
                    onClick={() => {
                      if (!unsaved.confirmDiscard()) return;
                      setTitle(latestItem.title);
                      setIntroduction(latestItem.introduction);
                      setRights(latestItem.rightsConfirmed);
                      setChoiceKey(latestItem.choiceContentKey ?? "");
                      setReason("");
                      setReviewLatest(false);
                      mutation.clear();
                      unsaved.clear(
                        JSON.stringify({
                          title: latestItem.title,
                          introduction: latestItem.introduction,
                          rights: latestItem.rightsConfirmed,
                          reason: "",
                          choiceKey: latestItem.choiceContentKey ?? "",
                        }),
                      );
                      onSaved(latestItem);
                    }}
                  >
                    최신 저장본으로 바꾸기
                  </Button>
                </>
              )}
            </section>
          )}
        </div>
      )}
      <SupportFeedback {...mutation} />
    </section>
  );
}
function Audit({ videoId, ownerId }: { videoId: string; ownerId: string }) {
  const state = useCommunityLoad(
    `video:audit:${ownerId}:${videoId}`,
    true,
    () => api.videoAuditFn({ data: { id: videoId } }),
    false,
  );
  const labels = {
    create: "등록",
    edit: "초안 수정",
    publish: "게시",
    unpublish: "게시 중단",
    link: "선택 연결",
  };
  return (
    <section className={supportPanel}>
      <h2 className="font-semibold">변경 이력</h2>
      <SupportLoadState {...state} />
      <Button variant="outline" onClick={state.reload}>
        이력 새로고침
      </Button>
      <ol className="space-y-3">
        {state.data?.items.map((row) => (
          <li key={row.id}>
            <p>
              {labels[row.action]} · {new Date(row.createdAt).toLocaleString("ko-KR")}
            </p>
            <p className="whitespace-pre-wrap break-words">{row.reason}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}
