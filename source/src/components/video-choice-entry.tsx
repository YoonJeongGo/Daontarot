import { Button } from "./ui/button";
import { SupportLoadState } from "./support-ui";
import { useCommunityLoad } from "@/lib/use-community-load";
import { resolveLoginRedirect } from "@/lib/login-redirect";
import { playCatalogFn } from "@/lib/play.functions";
import {
  resolvePublicVideoChoiceIntroduction,
  type VideoChoiceIntroduction,
  type VideoItem,
} from "@/lib/videos";
import { videoChoiceContextFn } from "@/lib/videos.functions";

export function ChoiceIntroduction({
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
export function VideoChoiceEntry({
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
      videoChoiceContextFn({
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
