import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { SiteHeader } from "./site-header";
import { SiteFooter } from "./site-footer";
import { Button } from "./ui/button";
import { AuthConnectionRetry, SupportFeedback, SupportLoadState, supportPanel } from "./support-ui";
import { useAuth } from "@/lib/auth";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { useCommunityLoad, announceCommunityChange } from "@/lib/use-community-load";
import { useSupportMutation } from "@/lib/support-client";
import { resolveLoginRedirect } from "@/lib/login-redirect";
import { useRetainCatalogEditor } from "@/hooks/use-retain-catalog-editor";
import type { PlayCatalogItem, ChoiceContent } from "@/lib/play-content";
import {
  playCatalogFn,
  playDeleteSessionFn,
  playGetSessionFn,
  playMySessionsFn,
} from "@/lib/play.functions";
import { videoChoiceContextFn } from "@/lib/videos.functions";
import { PlayRecordSummary, PlaySessionPlayer } from "./play-session-player";
import { PlayCatalogEditor } from "./play-catalog-editor";

export { Tiles, Tower } from "./play-activities";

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
            <p>
              <PlayRecordSummary state={record.state} />
            </p>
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
                  <PlaySessionPlayer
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
        <PlaySessionPlayer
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
export function PlayAdminPage() {
  const access = useAdminAccess();

  const retainEditor = useRetainCatalogEditor(
    access.userId,
    access.loading,
    access.isAdmin && access.sessionVerified,
  );
  const editorArea = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const wasMasked = useRef(false);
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
            <PlayCatalogEditor key={access.userId} owner={access.userId} suspended={masked} />
          </fieldset>
        </div>
      )}
      {!access.loading && !retainEditor && <p>관리자만 이용할 수 있습니다.</p>}
    </Frame>
  );
}
