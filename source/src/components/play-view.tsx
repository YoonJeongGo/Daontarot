import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { SiteHeader } from "./site-header";
import { SiteFooter } from "./site-footer";
import { Button } from "./ui/button";
import {
  AuthConnectionRetry,
  SupportFeedback,
  SupportLoadState,
  supportInput,
  supportPanel,
} from "./support-ui";
import { useAuth } from "@/lib/auth";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { useCommunityLoad, announceCommunityChange } from "@/lib/use-community-load";
import { useSupportMutation } from "@/lib/support-client";
import { useUnsavedChanges } from "@/lib/use-unsaved-changes";
import { resolveLoginRedirect } from "@/lib/login-redirect";
import {
  choiceContent,
  choiceResult,
  type PlayCatalogItem,
  type PlaySession,
  type ChoiceContent,
} from "@/lib/play-content";
import {
  moveTiles,
  newTiles,
  newTower,
  placeTower,
  type Direction,
  type PlayState,
  type TileState,
  type TowerState,
  type ChoiceState,
} from "@/lib/play-engine";
import {
  playAdminCatalogFn,
  playCatalogFn,
  playCatalogSaveFn,
  playDeleteSessionFn,
  playGetSessionFn,
  playMySessionsFn,
  playSaveFn,
  videoChoiceSaveFn,
} from "@/lib/play.functions";
import { videoChoiceContextFn } from "@/lib/videos.functions";

function Frame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <SiteHeader />
      <main className="container mx-auto max-w-4xl space-y-6 px-4 py-8 pb-28">
        <h1 className="text-2xl font-bold">{title}</h1>
        {children}
      </main>
      <SiteFooter />
    </>
  );
}
const recordSummary = (state: PlayState) =>
  "board" in state
    ? `${state.score}점 · ${state.status === "playing" ? "진행 중" : state.status === "won" ? "2048 완성" : "종료"}`
    : "blocks" in state
      ? `${state.blocks.length - 1}층 · ${state.status === "playing" ? "진행 중" : "종료"}`
      : `${state.answers.length}/3 선택`;
export function PlayHubPage() {
  const catalog = useCommunityLoad("play:catalog", true, () => playCatalogFn());
  const { user, loading, error } = useAuth();
  return (
    <Frame title="다온 놀이터">
      <p className="text-muted-foreground">게임과 선택 이야기로 잠깐 쉬어 가세요.</p>
      <nav
        aria-label="놀이터 바로가기"
        className="flex flex-wrap gap-x-4 [&_a]:inline-flex [&_a]:min-h-11 [&_a]:items-center [&_a]:underline"
      >
        <Link to="/benefits">출석·혜택</Link>
        <Link to="/videos">영상</Link>
        <Link to="/fortune">운세</Link>
        <Link to="/compatibility">궁합</Link>
        <Link to="/gifts">선물함</Link>
        <Link to="/question-requests">질문 의뢰</Link>
        <Link to="/ai-conversations" search={{ roomId: undefined }}>
          AI 대화 기록
        </Link>
        {catalog.data?.items.some((item) => item.engine === "questions") && (
          <Link to="/questions">고민 Q&amp;A</Link>
        )}
        {catalog.data?.items.some((item) => item.engine === "wishes") && (
          <Link to="/wishes">소원</Link>
        )}
        {catalog.data?.items.some((item) => item.engine === "predictions") && (
          <Link to="/predictions">전망</Link>
        )}
      </nav>
      <SupportLoadState {...catalog} />
      {catalog.data && (
        <div className="grid gap-4 sm:grid-cols-2">
          {catalog.data.items.map((item) => (
            <article key={item.key} className={`${supportPanel} min-w-0`}>
              <h2 className="text-lg font-semibold">{item.title}</h2>
              <p>{item.introduction}</p>
              <Button asChild variant="gold">
                {item.engine === "questions" ? (
                  <Link to="/questions">질문 둘러보기</Link>
                ) : item.engine === "predictions" ? (
                  <Link to="/predictions">전망 둘러보기</Link>
                ) : item.engine === "wishes" ? (
                  <Link to="/wishes">소원 둘러보기</Link>
                ) : (
                  <Link to="/play/$contentKey" params={{ contentKey: item.key }}>
                    시작하기
                  </Link>
                )}
              </Button>
            </article>
          ))}
        </div>
      )}
      {catalog.data?.items.length === 0 && (
        <p>지금 이용할 수 있는 콘텐츠가 없어요. 잠시 후 다시 찾아 주세요.</p>
      )}
      <section aria-labelledby="play-records">
        <h2 id="play-records" className="mb-4 text-xl font-bold">
          내 기록
        </h2>
        {loading ? (
          <p role="status">로그인 확인 중입니다.</p>
        ) : error ? (
          <AuthConnectionRetry message={error} />
        ) : user ? (
          <MyRecords key={user.id} owner={user.id} catalog={catalog.data?.items ?? []} />
        ) : (
          <p>
            로그인하면 진행 내용을 저장하고 다시 이어갈 수 있어요.{" "}
            <Link to="/login" search={{ redirectTo: "/play" }} className="underline">
              로그인
            </Link>
          </p>
        )}
      </section>
    </Frame>
  );
}
function MyRecords({ owner, catalog }: { owner: string; catalog: PlayCatalogItem[] }) {
  const records = useCommunityLoad(`play:records:${owner}`, true, () =>
    playMySessionsFn({ data: { expectedActorId: owner } }),
  );
  const mutation = useSupportMutation(owner);
  return (
    <div className="space-y-4">
      <SupportLoadState {...records} />
      <SupportFeedback {...mutation} />
      {records.data?.items.length === 0 && (
        <p>아직 저장한 기록이 없어요. 콘텐츠에서 ‘기록 저장’을 눌러 주세요.</p>
      )}
      {records.data?.items.map((record) => {
        const item = catalog.find((c) => c.key === record.contentKey);
        return (
          <article className={supportPanel} key={record.id}>
            <h3 className="font-semibold">{item?.title ?? "저장한 콘텐츠"}</h3>
            <p>{recordSummary(record.state)}</p>
            <p className="text-sm text-muted-foreground">
              {new Date(record.updatedAt).toLocaleString("ko-KR")}
            </p>
            <div className="flex flex-wrap gap-3">
              {(item || record.videoOrigin || record.choice) && (
                <Button asChild variant="outline">
                  <Link
                    to="/play/$contentKey"
                    params={{ contentKey: record.contentKey }}
                    search={{
                      recordId: record.id,
                      ...(record.videoOrigin ? { videoId: record.videoOrigin.videoId } : {}),
                    }}
                  >
                    {item && record.videoOrigin?.available !== false ? "이어 하기" : "기록 보기"}
                  </Link>
                </Button>
              )}
              <Button
                variant="outline"
                disabled={mutation.pending}
                onClick={() => {
                  if (!window.confirm("이 기록을 삭제할까요? 삭제한 기록은 되돌릴 수 없어요."))
                    return;
                  void mutation.run(
                    "play-delete",
                    record,
                    (requestId) =>
                      playDeleteSessionFn({
                        data: {
                          id: record.id,
                          revision: record.revision,
                          requestId,
                          expectedActorId: owner,
                        },
                      }),
                    () => {
                      records.reload();
                      announceCommunityChange();
                    },
                  );
                }}
              >
                기록 삭제
              </Button>
            </div>
            {!item && <p>현재 이용할 수 없는 콘텐츠의 기록입니다.</p>}
          </article>
        );
      })}
    </div>
  );
}
export function PlayDetailPage({
  contentKey,
  fromHome = false,
  recordId,
  videoId,
  invalidVideo,
}: {
  contentKey: string;
  fromHome?: boolean;
  recordId?: string;
  videoId?: string;
  invalidVideo?: boolean;
}) {
  if (invalidVideo)
    return (
      <Frame title="선택 이야기">
        <p role="alert">영상 연결 주소를 확인해 주세요.</p>
        <Link to="/videos">영상 목록</Link>
      </Frame>
    );
  if (videoId)
    return <LinkedPlayPage contentKey={contentKey} recordId={recordId} videoId={videoId} />;
  return (
    <DirectPlayPage
      contentKey={contentKey}
      recordId={recordId}
      fromHome={fromHome && contentKey === "relationship"}
    />
  );
}
function DirectPlayPage({
  contentKey,
  recordId,
  fromHome,
}: {
  contentKey: string;
  recordId?: string;
  fromHome: boolean;
}) {
  const { user: account, loading, error } = useAuth();
  const user = error ? null : account;
  const catalog = useCommunityLoad("play:detail:catalog", true, () => playCatalogFn(), false);
  const saved = useCommunityLoad(
    `play:saved:${user?.id ?? "guest"}:${recordId ?? "new"}`,
    !!recordId && !!user && !loading,
    () => playGetSessionFn({ data: { id: recordId!, expectedActorId: user!.id } }),
    false,
  );
  const item = catalog.data?.items.find((c) => c.key === contentKey && c.engine !== "questions");
  const needsRecord = !!recordId;
  const ownedRecord =
    user &&
    recordId &&
    saved.data &&
    saved.data.id === recordId &&
    saved.data.contentKey === contentKey
      ? saved.data
      : null;
  const frozenChoice = ownedRecord?.choice && !ownedRecord.videoOrigin ? ownedRecord.choice : null;
  const displayItem =
    item ??
    (frozenChoice
      ? {
          key: contentKey,
          title: "저장한 선택 이야기",
          introduction: "",
          category: "story",
          engine: "choice" as const,
          sortOrder: 0,
        }
      : null);
  if (ownedRecord?.videoOrigin)
    return (
      <LinkedPlayPage
        contentKey={contentKey}
        recordId={recordId}
        videoId={ownedRecord.videoOrigin.videoId}
      />
    );
  return (
    <Frame title={displayItem?.title ?? "다온 놀이터"}>
      <div className="flex flex-wrap gap-4">
        {fromHome && (
          <Link to="/" className="underline">
            홈으로
          </Link>
        )}
        <Link to="/play" className="underline">
          놀이터와 내 기록
        </Link>
      </div>
      <SupportLoadState {...catalog} />
      {error && <AuthConnectionRetry message={error} />}
      {catalog.data && !item && (
        <p>지금은 이 콘텐츠를 이용할 수 없어요. 놀이터에서 다른 콘텐츠를 골라 주세요.</p>
      )}
      {(item || needsRecord) && (
        <>
          {item && <p>{item.introduction}</p>}
          {loading ? (
            <p role="status">로그인 확인 중입니다.</p>
          ) : error && (needsRecord || fromHome) ? null : (needsRecord || fromHome) && !user ? (
            <p>
              {needsRecord ? "이 기록을 열려면" : "이 콘텐츠를 시작하려면"}{" "}
              <Link
                to="/login"
                search={{
                  redirectTo:
                    resolveLoginRedirect(
                      `/play/${contentKey}?${new URLSearchParams({
                        ...(recordId ? { recordId } : {}),
                        ...(fromHome ? { from: "home" } : {}),
                      })}`,
                    ) ?? "/play",
                }}
                className="underline"
              >
                로그인
              </Link>
              해 주세요.
            </p>
          ) : (
            <>
              <SupportLoadState {...saved} />
              {(!needsRecord || saved.data) &&
                (saved.data &&
                (saved.data.contentKey !== contentKey || saved.data.id !== recordId) ? (
                  <p role="alert">다른 콘텐츠의 기록입니다. 내 기록에서 다시 선택해 주세요.</p>
                ) : displayItem ? (
                  <Player
                    key={`${user?.id ?? "guest"}:${contentKey}:${recordId ?? "new"}`}
                    owner={user?.id ?? null}
                    item={displayItem}
                    record={needsRecord ? saved.data : null}
                    fromHome={fromHome}
                    readOnly={!item}
                  />
                ) : null)}
            </>
          )}
        </>
      )}
    </Frame>
  );
}
type LinkedChoice = {
  videoId: string;
  publicationRevision: number;
  contentVersion: number;
  content: ChoiceContent;
  available: boolean;
};
function LinkedPlayPage({
  contentKey,
  recordId,
  videoId,
}: {
  contentKey: string;
  recordId?: string;
  videoId: string;
}) {
  const { user, loading, error } = useAuth();
  const returnPath = resolveLoginRedirect(
    `/play/${contentKey}?videoId=${videoId}${recordId ? `&recordId=${recordId}` : ""}`,
  );
  return (
    <Frame title="선택 이야기">
      <Link to="/play" className="underline">
        내 기록
      </Link>
      {loading ? (
        <p role="status">로그인 확인 중입니다.</p>
      ) : error ? (
        <AuthConnectionRetry message={error} />
      ) : !user ? (
        <p>
          선택을 시작하려면 로그인해 주세요.{" "}
          <Link to="/login" search={{ redirectTo: returnPath ?? "/videos" }} className="underline">
            로그인
          </Link>
        </p>
      ) : (
        <LinkedPlaySession
          key={`${user.id}:${contentKey}:${videoId}:${recordId ?? "new"}`}
          owner={user.id}
          contentKey={contentKey}
          recordId={recordId}
          videoId={videoId}
        />
      )}
    </Frame>
  );
}
function LinkedPlaySession({
  owner,
  contentKey,
  recordId,
  videoId,
}: {
  owner: string;
  contentKey: string;
  recordId?: string;
  videoId: string;
}) {
  const context = useCommunityLoad(
    `video-choice:${owner}:${videoId}:${contentKey}:${recordId ?? "new"}`,
    true,
    () => videoChoiceContextFn({ data: { videoId, key: contentKey, recordId: recordId ?? null } }),
    false,
    true,
  );
  const retained = useRef<typeof context.data>(null);
  if (context.data?.actorId === owner) retained.current = context.data;
  // A failed refresh must not discard an in-memory choice. A changed actor never
  // inherits it because this component is keyed by its authenticated owner.
  const data = context.data
    ? context.data.actorId === owner
      ? context.data
      : null
    : retained.current;
  const started = useRef<{
    content: ChoiceContent;
    contentVersion: number;
    item: PlayCatalogItem;
  } | null>(null);
  if (!started.current && data?.content && data.contentVersion && data.item)
    started.current = {
      content: data.content,
      contentVersion: data.contentVersion,
      item: data.item,
    };
  const record = recordId ? (data?.latestRecord ?? null) : null;
  const content = data?.content ?? (!recordId ? started.current?.content : null);
  const contentVersion =
    data?.contentVersion ?? (!recordId ? started.current?.contentVersion : null);
  const usable = !!content && !!contentVersion && (!recordId || record?.id === recordId);
  const item =
    data?.item ??
    (record?.choice
      ? {
          key: contentKey,
          title: "저장한 선택 이야기",
          introduction: "",
          category: "story",
          engine: "choice" as const,
          sortOrder: 0,
        }
      : !recordId
        ? started.current?.item
        : null);
  return (
    <>
      <SupportLoadState {...context} />
      {context.data && !data && <p role="alert">현재 계정의 기록을 확인하지 못했어요.</p>}
      {data?.video && (
        <>
          <h2 className="text-xl font-semibold break-words">{data.video.title}</h2>
          <p className="break-words">{data.video.introduction}</p>
          <Link to="/videos/$videoId" params={{ videoId }} className="underline">
            영상으로
          </Link>
        </>
      )}
      {data && !data.available && (
        <p role="status">
          지금은 이 연결을 이용할 수 없어요.
          {record ? " 저장한 기록은 확인하거나 삭제할 수 있어요." : ""}
        </p>
      )}
      {data && usable && item && (
        <Player
          owner={owner}
          item={item}
          record={record}
          linked={{
            videoId,
            publicationRevision:
              record?.videoOrigin?.publicationRevision ?? data.video?.publicationRevision ?? 0,
            contentVersion: contentVersion!,
            content: content!,
            available: data.available && !context.error,
          }}
        />
      )}
      {data && !usable && data.available && (
        <p role="alert">선택 내용을 확인하지 못했어요. 다시 불러와 주세요.</p>
      )}
      {!recordId && data?.latestRecord && (
        <Link
          to="/play/$contentKey"
          params={{ contentKey }}
          search={{ videoId, recordId: data.latestRecord.id }}
          className="underline"
        >
          저장한 선택 이어하기
        </Link>
      )}
      <Button
        variant="outline"
        aria-disabled={context.loading}
        aria-busy={context.loading}
        className="aria-disabled:opacity-50"
        onClick={() => {
          // Native disabled removes keyboard focus while the existing choice stays mounted.
          if (!context.loading) context.reload();
        }}
      >
        연결 상태 확인
      </Button>
    </>
  );
}
function Player({
  owner,
  item,
  record,
  linked,
  fromHome = false,
  readOnly = false,
}: {
  owner: string | null;
  item: PlayCatalogItem;
  record: PlaySession | null;
  linked?: LinkedChoice;
  fromHome?: boolean;
  readOnly?: boolean;
}) {
  const navigate = useNavigate();
  const [state, setState] = useState<PlayState>(
    () =>
      record?.state ??
      (item.engine === "2048"
        ? newTiles()
        : item.engine === "tower"
          ? newTower()
          : { answers: [] }),
  );
  const [saved, setSaved] = useState(record);
  const [origin] = useState(linked);
  const [executionId, setExecutionId] = useState(
    () => record?.videoOrigin?.executionId ?? crypto.randomUUID(),
  );
  const [reviewLatest, setReviewLatest] = useState(false);
  const mutation = useSupportMutation(owner ?? "guest");
  const remove = useSupportMutation(owner ?? "guest");
  const latest = useCommunityLoad(
    `play:latest:${owner}:${saved?.id}`,
    !!owner && !!saved && reviewLatest,
    () => playGetSessionFn({ data: { id: saved!.id, expectedActorId: owner! } }),
    false,
  );
  const guard = useUnsavedChanges(JSON.stringify(state));
  const available =
    !readOnly &&
    (!origin ||
      (!!linked?.available &&
        linked.publicationRevision === origin.publicationRevision &&
        linked.contentVersion === origin.contentVersion));
  const save = () => {
    if (!owner || !available) return;
    const payload = { id: saved?.id ?? null, key: item.key, state, revision: saved?.revision ?? 0 };
    const linkedPayload =
      origin && "answers" in state
        ? {
            ...payload,
            state,
            videoId: origin.videoId,
            videoPublicationRevision: origin.publicationRevision,
            contentVersion: origin.contentVersion,
            executionId,
          }
        : null;
    void mutation.run(
      origin ? "video-choice-save" : "play-save",
      linkedPayload ?? payload,
      (requestId) =>
        linkedPayload
          ? videoChoiceSaveFn({ data: { ...linkedPayload, requestId } })
          : playSaveFn({ data: { ...payload, requestId, expectedActorId: owner } }),
      (next) => {
        setSaved(next);
        guard.clear(JSON.stringify(next.state));
        announceCommunityChange();
        if (record?.id !== next.id)
          void navigate({
            to: "/play/$contentKey",
            params: { contentKey: item.key },
            search: {
              recordId: next.id,
              ...(next.videoOrigin ? { videoId: next.videoOrigin.videoId } : {}),
              ...(fromHome ? { from: "home" as const } : {}),
            },
            replace: true,
          });
      },
    );
  };
  const restart = () => {
    if (!guard.confirmDiscard()) return;
    const next =
      item.engine === "2048" ? newTiles() : item.engine === "tower" ? newTower() : { answers: [] };
    setState(next);
    setSaved(null);
    setExecutionId(crypto.randomUUID());
    setReviewLatest(false);
    // A new run may choose exactly the same answers after a lost save reply.
    // Only an explicit restart discards the request used to recover that save.
    mutation.clear(origin ? "video-choice-save" : "play-save");
    guard.clear(JSON.stringify(next));
    if (record)
      void navigate({
        to: "/play/$contentKey",
        params: { contentKey: item.key },
        search: origin ? { videoId: origin.videoId } : fromHome ? { from: "home" } : {},
        replace: true,
      });
  };
  return (
    <section className="space-y-5" aria-label="콘텐츠 진행">
      <div aria-busy={mutation.pending}>
        {item.engine === "2048" && "board" in state && (
          <Tiles value={state} onChange={setState} disabled={mutation.pending} />
        )}
        {item.engine === "tower" && "blocks" in state && (
          <Tower value={state} onChange={setState} disabled={mutation.pending} />
        )}
        {item.engine === "choice" && "answers" in state && (
          <Choices
            contentKey={item.key}
            content={saved?.choice?.content ?? origin?.content}
            value={state}
            onChange={setState}
            disabled={
              mutation.pending ||
              remove.pending ||
              !available ||
              (!origin && !saved && !!mutation.error)
            }
          />
        )}
      </div>
      <SupportFeedback {...mutation} />
      <SupportFeedback {...remove} />
      {!available && (
        <p role="status">
          {origin
            ? "연결 상태가 바뀌어 새 선택과 저장을 멈췄어요. 기존 기록은 유지됩니다."
            : "지금은 새 선택과 저장을 할 수 없어요. 저장한 기록은 확인하거나 삭제할 수 있어요."}
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <Button
          variant="gold"
          disabled={!owner || mutation.pending || remove.pending || !available}
          onClick={save}
        >
          {mutation.pending ? "저장 중" : "기록 저장"}
        </Button>
        <Button
          variant="outline"
          disabled={mutation.pending || remove.pending || !available}
          onClick={restart}
        >
          새로 시작
        </Button>
        <Link to="/play" hash="play-records" className="self-center underline">
          내 기록
        </Link>
        {saved && (
          <>
            <Button
              variant="outline"
              disabled={mutation.pending || remove.pending}
              onClick={() => {
                setReviewLatest(true);
                if (reviewLatest) latest.reload();
              }}
            >
              최신 기록 확인
            </Button>
            <Button
              variant="outline"
              disabled={mutation.pending || remove.pending}
              onClick={() => {
                if (!window.confirm("이 기록을 삭제할까요? 선택 내용은 되돌릴 수 없어요.")) return;
                const payload = { id: saved.id, revision: saved.revision };
                void remove.run(
                  "play-delete",
                  payload,
                  (requestId) =>
                    playDeleteSessionFn({
                      data: { ...payload, requestId, expectedActorId: owner! },
                    }),
                  () => {
                    guard.clear();
                    announceCommunityChange();
                    void navigate({ to: "/play", hash: "play-records", replace: true });
                  },
                );
              }}
            >
              기록 삭제
            </Button>
          </>
        )}
      </div>
      {reviewLatest && (
        <section className={supportPanel} aria-label="최신 기록 확인">
          <SupportLoadState {...latest} />
          {latest.data &&
            latest.data.id === saved?.id &&
            latest.data.contentKey === item.key &&
            (!origin || latest.data.videoOrigin?.executionId === executionId) && (
              <>
                <p>저장된 기록: {recordSummary(latest.data.state)}</p>
                <Button
                  variant="outline"
                  disabled={mutation.pending || remove.pending}
                  onClick={() => {
                    const next = latest.data;
                    if (!next) return;
                    if (!guard.confirmDiscard()) return;
                    setSaved(next);
                    setState(next.state);
                    setReviewLatest(false);
                    mutation.clear();
                    guard.clear(JSON.stringify(next.state));
                  }}
                >
                  최신 기록으로 바꾸기
                </Button>
              </>
            )}
        </section>
      )}
      {!owner && (
        <p>
          로그인하면 진행 내용을 저장할 수 있어요. 이동하면 저장하지 않은 진행은 사라져요.{" "}
          <Link
            to="/login"
            search={{ redirectTo: resolveLoginRedirect(`/play/${item.key}`) ?? "/play" }}
            className="underline"
          >
            로그인
          </Link>
        </p>
      )}
      <p className="text-sm text-muted-foreground">
        기록은 저장 버튼을 눌렀을 때 보관됩니다. 점수에 따른 보상이나 순위는 없어요.
      </p>
    </section>
  );
}
export function Tiles({
  value,
  onChange,
  disabled = false,
}: {
  value: TileState;
  onChange: (value: TileState) => void;
  disabled?: boolean;
}) {
  const start = useRef<{ x: number; y: number } | null>(null);
  const move = (direction: Direction) => {
    if (!disabled) onChange(moveTiles(value, direction));
  };
  return (
    <div className="space-y-4">
      <p>같은 숫자 두 개를 합쳐 2048을 만들어 보세요. 화살표 버튼·키보드·밀기로 움직여요.</p>
      <p role="status" aria-live="polite">
        점수 {value.score} ·{" "}
        {value.status === "playing"
          ? "진행 중"
          : value.status === "won"
            ? "2048을 완성했어요!"
            : "더 움직일 수 없어요. 새로 시작해 보세요."}
      </p>
      <div
        tabIndex={0}
        role="group"
        aria-label="2048 게임판. 화살표 키로 이동"
        className="mx-auto grid w-full max-w-sm touch-none grid-cols-4 gap-2 rounded-xl bg-muted p-2 focus-visible:outline-2 focus-visible:outline-primary"
        onKeyDown={(e) => {
          const directions: Record<string, Direction> = {
            ArrowLeft: "left",
            ArrowRight: "right",
            ArrowUp: "up",
            ArrowDown: "down",
            a: "left",
            d: "right",
            w: "up",
            s: "down",
          };
          if (directions[e.key]) {
            e.preventDefault();
            move(directions[e.key]);
          }
        }}
        onTouchStart={(e) => {
          const t = e.touches[0];
          start.current = { x: t.clientX, y: t.clientY };
        }}
        onTouchEnd={(e) => {
          if (!start.current) return;
          const t = e.changedTouches[0];
          const dx = t.clientX - start.current.x;
          const dy = t.clientY - start.current.y;
          start.current = null;
          if (Math.max(Math.abs(dx), Math.abs(dy)) < 25) return;
          move(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "right" : "left") : dy > 0 ? "down" : "up");
        }}
      >
        {value.board.map((n, i) => (
          <span
            key={i}
            role="img"
            aria-label={`${Math.floor(i / 4) + 1}행 ${(i % 4) + 1}열 ${n || "빈칸"}`}
            className={`flex aspect-square min-w-0 items-center justify-center rounded-md border p-1 text-base font-bold sm:text-2xl ${n ? "bg-background" : "bg-muted"}`}
          >
            {n || ""}
          </span>
        ))}
      </div>
      <div className="flex flex-wrap justify-center gap-2" aria-label="숫자 이동">
        {(
          [
            ["left", "← 왼쪽"],
            ["up", "↑ 위"],
            ["down", "↓ 아래"],
            ["right", "→ 오른쪽"],
          ] as const
        ).map(([dir, label]) => (
          <Button
            key={dir}
            variant="outline"
            disabled={disabled || value.status !== "playing"}
            onClick={() => move(dir)}
          >
            {label}
          </Button>
        ))}
      </div>
    </div>
  );
}
export function Tower({
  value,
  onChange,
  disabled = false,
}: {
  value: TowerState;
  onChange: (value: TowerState) => void;
  disabled?: boolean;
}) {
  const [position, setPosition] = useState(0);
  const [auto, setAuto] = useState(false);
  const [reduced, setReduced] = useState(false);
  const phase = useRef(0);
  const top = value.blocks[value.blocks.length - 1];
  useEffect(() => {
    const media = matchMedia("(prefers-reduced-motion: reduce)");
    const changed = () => {
      setReduced(media.matches);
      if (media.matches) setAuto(false);
    };
    changed();
    media.addEventListener("change", changed);
    return () => media.removeEventListener("change", changed);
  }, []);
  useEffect(() => {
    if (!auto || reduced || disabled || value.status !== "playing") return;
    let frame = 0;
    let last = 0;
    const tick = (time: number) => {
      if (last) phase.current = (phase.current + Math.min(50, time - last) / 1600) % 2;
      last = time;
      setPosition((1 - Math.abs(phase.current - 1)) * (100 - top.width));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [auto, reduced, disabled, value.status, top.width]);
  const drop = () => {
    if (disabled || value.status !== "playing") return;
    onChange(placeTower(value, position));
    phase.current = 0;
    setPosition(0);
  };
  const nudge = (delta: number) => {
    setAuto(false);
    setPosition((p) => Math.max(0, Math.min(100 - top.width, p + delta)));
  };
  return (
    <div className="space-y-4">
      <p>
        블록을 움직여 아래 블록과 겹치게 놓으세요. 겹치지 않으면 끝나요. 최대 100층까지 쌓을 수
        있어요.
      </p>
      <p role="status">
        {value.blocks.length - 1}층 ·{" "}
        {value.status === "over"
          ? value.blocks.length >= 101
            ? "100층 완성!"
            : "블록이 비껴갔어요. 다시 도전해 보세요."
          : "왼쪽·오른쪽으로 움직인 뒤 놓기"}
      </p>
      <div
        tabIndex={0}
        role="group"
        aria-label="탑쌓기 게임판. 왼쪽 오른쪽 키와 스페이스로 조작"
        className="mx-auto w-full max-w-sm rounded-lg border p-3 focus-visible:outline-2 focus-visible:outline-primary"
        onKeyDown={(e) => {
          if (disabled || value.status !== "playing") return;
          if (["ArrowLeft", "ArrowRight", " "].includes(e.key)) e.preventDefault();
          if (e.key === "ArrowLeft") nudge(-2);
          if (e.key === "ArrowRight") nudge(2);
          if (e.key === " ") drop();
        }}
      >
        <div className="relative mb-4 h-7 rounded bg-muted" role="img" aria-label="놓을 블록">
          {value.status === "playing" && (
            <div
              className="absolute h-7 rounded bg-primary"
              style={{ left: `${position}%`, width: `${top.width}%` }}
            />
          )}
        </div>
        <div className="flex min-h-56 flex-col-reverse gap-1 overflow-hidden" aria-hidden="true">
          {value.blocks.slice(-12).map((block, index) => (
            <div
              className="h-4 shrink-0 rounded bg-foreground/70"
              key={index}
              style={{ marginLeft: `${block.left}%`, width: `${block.width}%` }}
            />
          ))}
        </div>
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        <Button
          variant="outline"
          disabled={disabled || value.status !== "playing"}
          onClick={() => nudge(-2)}
        >
          ← 왼쪽
        </Button>
        <Button variant="gold" disabled={disabled || value.status !== "playing"} onClick={drop}>
          놓기
        </Button>
        <Button
          variant="outline"
          disabled={disabled || value.status !== "playing"}
          onClick={() => nudge(2)}
        >
          오른쪽 →
        </Button>
        <Button
          variant="outline"
          disabled={disabled || reduced || value.status !== "playing"}
          aria-pressed={auto}
          onClick={() => setAuto(!auto)}
        >
          {auto ? "자동 이동 멈추기" : "자동 이동 켜기"}
        </Button>
      </div>
      {reduced && <p className="text-sm">동작 줄이기 설정에 따라 방향 버튼으로 움직여요.</p>}
    </div>
  );
}
function Choices({
  contentKey,
  value,
  onChange,
  disabled,
  content: frozenContent,
}: {
  contentKey: string;
  value: ChoiceState;
  onChange: (value: ChoiceState) => void;
  disabled: boolean;
  content?: ChoiceContent;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const requestedFocus = useRef<number | null>(null);
  useEffect(() => {
    if (requestedFocus.current !== value.answers.length) return;
    requestedFocus.current = null;
    const target = heading.current;
    if (!target) return;
    const headerBottom = document.querySelector("header")?.getBoundingClientRect().bottom ?? 0;
    target.style.scrollMarginTop = `max(6rem, ${Math.max(0, headerBottom) + 16}px)`;
    target.scrollIntoView?.({ block: "start" });
    target.focus({ preventScroll: true });
  }, [value.answers.length]);
  const choose = (answers: number[]) => {
    if (disabled) return;
    requestedFocus.current = answers.length;
    onChange({ answers });
  };
  const content = frozenContent ?? choiceContent[contentKey];
  if (!content) return <p>이 이야기를 불러올 수 없어요.</p>;
  const step = content.steps[value.answers.length];
  return (
    <div className={supportPanel}>
      <p>{content.description}</p>
      {step ? (
        <>
          <p className="text-sm text-muted-foreground">{value.answers.length + 1} / 3</p>
          <h2
            ref={heading}
            className="text-xl font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-gold"
            tabIndex={-1}
          >
            {step.question}
          </h2>
          <div className="grid gap-3">
            {step.options.map((option, index) => (
              <Button
                key={`${value.answers.length}:${index}`}
                variant="outline"
                disabled={disabled}
                onClick={() => choose([...value.answers, index])}
              >
                {option}
              </Button>
            ))}
          </div>
        </>
      ) : (
        <>
          <h2
            ref={heading}
            className="text-xl font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-gold"
            tabIndex={-1}
          >
            내가 고른 이야기
          </h2>
          <ol className="list-inside list-decimal space-y-3">
            {(frozenContent
              ? value.answers.map(
                  (answer, index) => content.steps[index]?.reflections[answer] ?? "",
                )
              : choiceResult(contentKey, value.answers)
            ).map((result, index) => (
              <li key={index}>{result}</li>
            ))}
          </ol>
        </>
      )}
      {value.answers.length > 0 && (
        <Button
          variant="outline"
          disabled={disabled}
          onClick={() => choose(value.answers.slice(0, -1))}
        >
          이전 선택으로
        </Button>
      )}
    </div>
  );
}
export function PlayAdminPage() {
  const access = useAdminAccess();
  const verifiedOwner = useRef<string | null>(null);
  const editorArea = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const wasMasked = useRef(false);
  // A permission recheck may retain only this same, previously verified admin's
  // in-memory drafts. A changed actor or completed denial discards the editor.
  if (
    !access.userId ||
    verifiedOwner.current !== access.userId ||
    (!access.loading && (!access.isAdmin || !access.sessionVerified))
  )
    verifiedOwner.current = null;
  if (!access.loading && access.isAdmin && access.sessionVerified && access.userId)
    verifiedOwner.current = access.userId;
  const retainEditor = !!access.userId && verifiedOwner.current === access.userId;
  const masked = retainEditor && access.loading;
  if (!retainEditor) previousFocus.current = null;
  else if (masked && !wasMasked.current)
    previousFocus.current = editorArea.current?.contains(document.activeElement)
      ? (document.activeElement as HTMLElement)
      : null;
  wasMasked.current = masked;
  useLayoutEffect(() => {
    if (!masked && retainEditor && previousFocus.current) {
      const target = previousFocus.current;
      previousFocus.current = null;
      if (
        target.isConnected &&
        editorArea.current?.contains(target) &&
        document.activeElement === document.body
      )
        target.focus();
    }
  }, [masked, retainEditor]);
  return (
    <Frame title="놀이터 관리">
      <Link to="/admin" className="text-sm underline">
        관리자로
      </Link>
      {access.loading && <p role="status">권한 확인 중입니다.</p>}
      {retainEditor && access.userId && (
        <div ref={editorArea} hidden={masked} inert={masked}>
          <fieldset disabled={masked} className="min-w-0 space-y-6">
            <CatalogEditor key={access.userId} owner={access.userId} suspended={masked} />
          </fieldset>
        </div>
      )}
      {!access.loading && !retainEditor && <p>관리자만 이용할 수 있습니다.</p>}
    </Frame>
  );
}
function CatalogEditor({ owner, suspended }: { owner: string; suspended: boolean }) {
  const catalog = useCommunityLoad(
    `play:admin:${owner}`,
    true,
    () => playAdminCatalogFn(),
    false,
    true,
  );
  return (
    <>
      <p>
        제공 여부와 목록 노출을 각각 관리할 수 있어요. 이용할 수 없는 콘텐츠는 공개할 수 없습니다.
      </p>
      <SupportLoadState {...catalog} />
      {catalog.data?.items.map((item) => (
        <CatalogRow
          key={`${item.key}:${item.revision}`}
          item={item}
          owner={owner}
          suspended={suspended}
          reload={catalog.reload}
        />
      ))}
    </>
  );
}
function CatalogRow({
  item,
  owner,
  suspended,
  reload,
}: {
  item: PlayCatalogItem;
  owner: string;
  suspended: boolean;
  reload: () => void;
}) {
  const [title, setTitle] = useState(item.title);
  const [intro, setIntro] = useState(item.introduction);
  const [enabled, setEnabled] = useState(item.enabled ?? false);
  const [visible, setVisible] = useState(item.visible ?? false);
  const [sort, setSort] = useState(item.sortOrder);
  const [reason, setReason] = useState("");
  const mutation = useSupportMutation(owner);
  const guard = useUnsavedChanges(JSON.stringify({ title, intro, enabled, visible, sort, reason }));
  const ready = item.availability === "ready";
  const availability: Record<string, string> = {
    ready: "이용 가능",
    not_implemented: "이용 경로 준비 필요",
    provider_unconfigured: "AI 연결 필요",
    rights_missing: "영상 사용 권한 확인 필요",
    policy_required: "참여 기준 확인 필요",
  };
  return (
    <form
      className={supportPanel}
      onSubmit={(e) => {
        e.preventDefault();
        if (suspended) return;
        const payload = {
          key: item.key,
          title,
          introduction: intro,
          enabled,
          visible,
          sortOrder: sort,
          revision: item.revision!,
          reason,
        };
        void mutation.run(
          "play-catalog",
          payload,
          (requestId) => playCatalogSaveFn({ data: { ...payload, requestId } }),
          () => {
            guard.clear();
            reload();
            announceCommunityChange();
          },
        );
      }}
    >
      <h2 className="font-bold">{item.title}</h2>
      <p>{availability[item.availability ?? ""] ?? "확인 필요"}</p>
      <label className="block">
        이름
        <input
          className={supportInput}
          value={title}
          maxLength={40}
          required
          disabled={mutation.pending}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <label className="block">
        소개
        <textarea
          className={supportInput}
          value={intro}
          maxLength={180}
          required
          disabled={mutation.pending}
          onChange={(e) => setIntro(e.target.value)}
        />
      </label>
      <div className="flex flex-wrap gap-4">
        <label className="flex min-h-11 items-center gap-2">
          <input
            type="checkbox"
            checked={enabled}
            disabled={!ready || mutation.pending}
            onChange={(e) => {
              setEnabled(e.target.checked);
              if (!e.target.checked) setVisible(false);
            }}
          />
          제공하기
        </label>
        <label className="flex min-h-11 items-center gap-2">
          <input
            type="checkbox"
            checked={visible}
            disabled={!ready || !enabled || mutation.pending}
            onChange={(e) => setVisible(e.target.checked)}
          />
          목록에 표시
        </label>
      </div>
      <label className="block">
        표시 순서
        <input
          type="number"
          className={supportInput}
          min={0}
          max={100}
          required
          value={sort}
          disabled={mutation.pending}
          onChange={(e) => setSort(Number(e.target.value))}
        />
      </label>
      <label className="block">
        변경 사유
        <textarea
          className={supportInput}
          minLength={5}
          maxLength={500}
          required
          value={reason}
          disabled={mutation.pending}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      <SupportFeedback {...mutation} />
      <Button variant="gold" type="submit" disabled={mutation.pending}>
        설정 저장
      </Button>
    </form>
  );
}
